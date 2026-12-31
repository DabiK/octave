// Moitié source d'un transfert inverse. Chaque requête reprend le verrou et vérifie la même empreinte :
// la lecture à distance ne garde pas de processus vivant entre la revue, l'envoi et la prise de possession.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import type { Readable, Writable } from "node:stream";
import { closed, openRequest, plan, resumedFrom } from "../../bin/move.ts";
import type { MovePlan } from "../../gui/server-contract.ts";
import { serviceDirectory } from "../../gui/server/service-client.ts";
import { ExecutionStore, latestReceipt } from "../execution-store.ts";
import { SESSION_ID_PATTERN, sessionLogRoot } from "../session-log.ts";
import { exited, git } from "./git.ts";
import { markMoved, readMoved } from "./mark.ts";
import { streamFile, streamFiles } from "./parcels.ts";
import { include, packCode, readProject } from "./project.ts";
import type { Project } from "./project.ts";
import { PROTOCOL } from "./receive.ts";
import type { OpenRequest } from "./receive.ts";
import { freezeMove, reviewKey } from "./review.ts";
import { readSaved } from "./saved.ts";
import type { SavedSession } from "./saved.ts";
import { checkHost } from "./ssh.ts";

export interface ExportRequest {
  cwd: string; asked: string; host: string; include: string[];
  transfer: string; fingerprint?: string; folder?: string;
}
export interface Survey {
  plan: MovePlan; request: OpenRequest; fingerprint: string; lineage: string[]; name: string; model: string; bytes: number;
}

/** L'index a un commit de transport daté à chaque lecture. L'arbre, lui, est stable. */
export async function fingerprint(project: Project, saved: SavedSession): Promise<string> {
  const state = project.git, tree = state && (await git(state.store, ["rev-parse", `${state.index}^{tree}`])).trim();
  const hash = createHash("sha256").update(JSON.stringify([saved.id, project.inside, project.replaced, project.left, state?.head,
    state?.branch, tree, state?.added, state?.skipped, state?.assumed]));
  for (const { root, files } of [project, saved]) for (const path of files) {
    if (path.endsWith("/")) { hash.update(JSON.stringify(path)); continue; }
    const info = lstatSync(join(root, path), { bigint: true });
    hash.update(JSON.stringify([path, String(info.ino), String(info.mode), String(info.size), String(info.mtimeNs), String(info.ctimeNs)]));
  }
  return hash.digest("hex");
}

/** Une reprise sans tour n'a pas de sauvegarde : retrouver son propriétaire, sans jamais avaler un reçu interrompu. */
export function savedId(root: string, asked: string): string {
  const seen = new Set<string>();
  let id = asked;
  for (;;) {
    if (!SESSION_ID_PATTERN.test(id) || seen.has(id)) throw new Error("Invalid session lineage.");
    seen.add(id);
    const directory = join(root, id);
    if (existsSync(join(directory, "resume/current.json")) || latestReceipt(directory)) return id;
    const parent = resumedFrom(root, id);
    if (typeof parent !== "string") return id;
    id = parent;
  }
}

export async function exportStep(step: string, input: Readable, output: Writable): Promise<object> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(chunk as Buffer);
  const { cwd, asked, host, transfer, include: chosen, fingerprint: expected, folder } = JSON.parse(Buffer.concat(chunks).toString()) as ExportRequest;
  if (!isAbsolute(cwd) || !SESSION_ID_PATTERN.test(asked) || !SESSION_ID_PATTERN.test(transfer)) throw new Error("Invalid move.");
  if (host) checkHost(host);
  const root = sessionLogRoot(cwd), session = savedId(root, asked), directory = join(root, session);
  if (step === "survey") {
    await closed({ session, host, with: [] }, root, async () => {}, { cwd, here: true, service: serviceDirectory(), environment: process.env,
      close: async () => true, say: () => {}, review: async () => false });
  }
  const store = await ExecutionStore.open(directory), temporary = mkdtempSync(join(tmpdir(), "octave-source-"));
  try {
    const marked = readMoved(directory, true);
    if (step === "revoke") {
      if (marked?.transfer === transfer) rmSync(join(store.root, "moved.json"));
      return {};
    }
    if (marked) {
      if (step === "depart" && marked.transfer === transfer) return {};
      throw new Error("This session already moved. Open it at its destination.");
    }
    const saved = await readSaved(root, cwd, session, true);
    let project = await readProject(cwd, temporary);
    for (const path of chosen) {
      if (!project.left.includes(path)) throw new Error("The file selection changed. Review the move again.");
      project = include(project, project.root, path);
    }
    const current = await fingerprint(project, saved);
    if (step === "survey") {
      if (project.git?.shallow) throw new Error("Fetch the full repository on the source before moving this session.");
      if (project.git?.origin) project.git.origin.clonable = false;
      const request = openRequest(saved, project, "");
      const preview = plan(host, saved, project, { protocol: PROTOCOL, platform: "", free: 0, folder: "", home: "", command: "", model: true });
      return { plan: preview, name: basename(project.root), request, lineage: saved.lineage, model: saved.base.transcript.model,
        fingerprint: current, bytes: saved.bytes + project.bytes + (project.git?.size ?? 0) } satisfies Survey;
    }
    if (expected !== current) throw new Error("The source changed during the move. Review it again.");
    if (step === "depart") {
      if (!folder) throw new Error("Missing destination.");
      markMoved(store.root, { host, folder, transfer, at: new Date().toISOString() });
      return {};
    }
    if (step !== "export") throw new Error("Unknown move step.");
    const frozen = await freezeMove(project, saved, temporary);
    if (reviewKey(project, saved) !== frozen.key || await fingerprint(project, saved) !== current) throw new Error("The source changed during the move. Review it again.");
    if (project.git) {
      const child = packCode(project.git, []);
      await Promise.all([exited("git bundle", child), streamFile(output, child.stdout, { section: "code", path: "bundle", mode: 0o600, kind: "file" })]);
    }
    await streamFiles(output, frozen.root, project.files, "project");
    await streamFiles(output, frozen.sessions, saved.files, "sessions");
    if (await fingerprint(project, saved) !== current) throw new Error("The source changed during the move. Review it again.");
    return {};
  } finally {
    await store.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}
