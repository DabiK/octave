import { randomUUID } from "node:crypto";
import { constants, lstatSync, readFileSync, readdirSync } from "node:fs";
import { copyFile, mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";
import { ArchiveReader } from "./compaction/archive.ts";
import type { SourceRef } from "./compaction/archive.ts";
import type { CompactMode } from "./compaction/service.ts";
import { EFFORT_LEVELS } from "./models.ts";
import type { RuntimeHistory } from "./python-runtime.ts";
import { inspectSession, SESSION_ID_PATTERN } from "./session-log.ts";
import type { SubagentPolicy } from "./subagents.ts";

export interface ResumeTranscript {
  schemaVersion: 1;
  sessionId: string;
  providerSessionId: string;
  model: string;
  effort: ModelThinkingLevel;
  subagents: SubagentPolicy;
  maxDepth: 1 | 2;
  compaction?: CompactMode;
  python: "python" | null;
  turns: number;
  savedAt: string;
  messages: AgentMessage[];
}
interface ResumeFiles {
  versionDirectory: string;
  snapshot: string | null;
}
export interface ResumeBase extends ResumeFiles {
  transcript: ResumeTranscript;
  history: RuntimeHistory;
  skipped: string[];
}
export interface ResumeSaveOptions { directory: string; sessionId: string }

export const PYTHON_RESUME_MISSING = "variables Python non restaurées (la dernière sauvegarde n'a pas pu les copier)";
export const COMPACTION_ARCHIVE_MISSING = "archive de compaction précédente indisponible";

export function resumeCompaction(saved: ResumeTranscript | undefined, requested?: CompactMode): CompactMode {
  if (!saved) return requested ?? "on";
  const mode = saved.compaction ?? "off";
  if (requested && requested !== mode) throw new AgentRunError(`Reprise refusée : la valeur sauvegardée est --compaction ${mode}.`);
  return mode;
}

export function limitResumeNames(names: string[]): string[] {
  return names.length > 64 ? [...names.slice(0, 64), `… et ${names.length - 64} autres`] : names;
}

export function resumeDelegation(saved: ResumeTranscript | undefined, subagents?: SubagentPolicy, maxDepth?: 1 | 2) {
  if (saved && subagents !== undefined && subagents !== saved.subagents) {
    throw new AgentRunError(`Reprise refusée : la valeur sauvegardée est --subagents ${saved.subagents === "enabled" ? "on" : "off"}.`);
  }
  if (saved && maxDepth !== undefined && maxDepth !== saved.maxDepth) {
    throw new AgentRunError(`Reprise refusée : la valeur sauvegardée est --max-depth ${saved.maxDepth}.`);
  }
  return { subagents: saved?.subagents ?? subagents ?? "enabled", maxDepth: saved?.maxDepth ?? maxDepth ?? 2 } as const;
}

const versionName = /^[1-9]\d*$/;
const pointerName = "current.json";
const manifestName = "manifest.json";
const stateName = "state.bin";

function privateEntry(path: string, directory: boolean, optional = false): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry && optional) return false;
  if (!entry || !(directory ? entry.isDirectory() : entry.isFile()) || entry.isSymbolicLink()
    || !process.getuid || entry.uid !== process.getuid() || (entry.mode & 0o077) !== 0) {
    throw new AgentRunError(`Reprise refusée : ${path} doit appartenir à l’utilisateur courant, être privé et sans lien symbolique.`);
  }
  return true;
}

function readJson(path: string, name: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  }
  catch { throw new AgentRunError(`Reprise impossible : ${name} est illisible.`); }
}

function readSessionIdentity(directory: string, id: string) {
  privateEntry(directory, true);
  const path = join(directory, "session.json");
  privateEntry(path, false);
  const identity = readJson(path, "session.json");
  if (identity?.schemaVersion !== 1 || identity.sessionId !== id || typeof identity.cwd !== "string"
    || typeof identity.pid !== "number" || !Number.isSafeInteger(identity.pid) || identity.pid <= 0) {
    throw new AgentRunError("Reprise impossible : session.json est invalide.");
  }
  return identity;
}

export function readPreviousArchives(base: ResumeBase) {
  const root = resolve(base.versionDirectory, "../../..");
  const archives: ArchiveReader[] = [], seen = new Set<string>();
  let unavailable = false;
  let next: unknown = base.transcript.sessionId;
  let cwd: unknown;
  while (next !== undefined) {
    if (typeof next !== "string" || !SESSION_ID_PATTERN.test(next) || seen.has(next)) { unavailable = true; break; }
    const id = next, directory = join(root, id);
    seen.add(id);
    try {
      privateEntry(root, true);
      const identity = readSessionIdentity(directory, id);
      cwd ??= identity.cwd;
      if (identity.cwd !== cwd) throw new Error(COMPACTION_ARCHIVE_MISSING);
      next = identity.resumedFrom;
    } catch { unavailable = true; break; }
    try {
      const archive = join(directory, "compaction"), owner = join(archive, "owner.json");
      privateEntry(archive, true);
      privateEntry(join(archive, "records"), true);
      privateEntry(owner, false);
      const row = readJson(owner, "owner.json");
      if (row?.schemaVersion !== 1 || typeof row.sessionId !== "string" || !SESSION_ID_PATTERN.test(row.sessionId)) {
        throw new Error(COMPACTION_ARCHIVE_MISSING);
      }
      const source = new ArchiveReader(archive, row.sessionId, (path, isDirectory) => {
        privateEntry(root, true);
        privateEntry(directory, true);
        if (!privateEntry(path, isDirectory, true)) throw new Error(COMPACTION_ARCHIVE_MISSING);
      });
      const active = join(archive, "active.json");
      if (privateEntry(active, false, true)) {
        const pointer = readJson(active, "active.json");
        if (pointer?.schemaVersion !== 1 || pointer.mode !== "standard" || source.read(pointer.ref as SourceRef).kind !== "summary") {
          throw new Error(COMPACTION_ARCHIVE_MISSING);
        }
      }
      archives.push(source);
    } catch { unavailable = true; }
  }
  return { archives, unavailable };
}

function currentVersion(directory: string): string | undefined {
  const path = join(directory, pointerName);
  if (!privateEntry(path, false, true)) return;
  const pointer = readJson(path, pointerName);
  if (typeof pointer?.version !== "string" || !versionName.test(pointer.version) || !Number.isSafeInteger(Number(pointer.version))) {
    throw new AgentRunError("Reprise impossible : le pointeur current.json est invalide.");
  }
  return pointer.version;
}

function readTranscript(row: Record<string, unknown> | null, id: string, subagents: unknown): ResumeTranscript {
  if (row?.schemaVersion !== 1) throw new AgentRunError("Reprise impossible : version de transcript.json inconnue.");
  if (row.sessionId !== id || typeof row.providerSessionId !== "string" || !row.providerSessionId
    || typeof row.model !== "string" || !/^[^/]+\/.+$/.test(row.model) || !EFFORT_LEVELS.includes(row.effort as ModelThinkingLevel)
    || (row.subagents !== undefined && row.subagents !== "enabled" && row.subagents !== "disabled")
    || (row.maxDepth !== undefined && row.maxDepth !== 1 && row.maxDepth !== 2)
    || (row.compaction !== undefined && row.compaction !== "on" && row.compaction !== "off")
    || (row.python !== undefined && row.python !== null && row.python !== "python")
    || typeof row.turns !== "number" || !Number.isSafeInteger(row.turns) || row.turns < 1
    || typeof row.savedAt !== "string" || !Number.isFinite(Date.parse(row.savedAt))
    || !Array.isArray(row.messages) || !row.messages.every((message: AgentMessage | null) => message
      && ["system", "user", "assistant", "toolResult"].includes(message.role)
      && (typeof message.content === "string" || Array.isArray(message.content)))) {
    throw new AgentRunError("Reprise impossible : transcript.json est invalide.");
  }
  return { subagents: subagents === "disabled" ? "disabled" : "enabled", maxDepth: 2, python: "python", compaction: "off", ...row } as ResumeTranscript;
}

function manifest(directory: string): { saved: number; skipped: string[] } {
  const path = join(directory, manifestName);
  privateEntry(path, false);
  const row = readJson(path, manifestName);
  if (row?.version !== 1 || !Array.isArray(row.savedNames) || !Array.isArray(row.skipped)
    || !row.skipped.every((entry: { name?: unknown } | null) => typeof entry?.name === "string")) {
    throw new AgentRunError("Reprise impossible : le manifeste Python est invalide.");
  }
  return { saved: row.savedNames.length, skipped: row.skipped.map((entry: { name: string }) => entry.name) };
}

async function checkInactive(root: string, directory: string, id: string): Promise<void> {
  privateEntry(join(directory, "events.jsonl"), false);
  privateEntry(join(directory, "presence.json"), false, true);
  let status: Awaited<ReturnType<typeof inspectSession>>["status"];
  try { ({ status } = await inspectSession(root, id, { tail: 0, protectLiveProcess: true })); }
  catch { throw new AgentRunError("Reprise impossible : le journal de la session est illisible."); }
  if (status === "active") throw new AgentRunError(`La session ${id} est encore active. Fermez-la avant de la reprendre.`);
}

function readHistory(path: string): RuntimeHistory {
  privateEntry(path, false);
  const history = readJson(path, "history.json");
  if (typeof history?.sequence !== "number" || !Number.isSafeInteger(history.sequence) || history.sequence < 0 || !Array.isArray(history.outputs)
    || !history.outputs.every((row: unknown) => Array.isArray(row) && typeof row[0] === "string" && row[1] && typeof row[1] === "object")) {
    throw new AgentRunError("Reprise impossible : history.json est invalide.");
  }
  return { sequence: history.sequence, outputs: history.outputs };
}

function checkPython(snapshot: string): void {
  privateEntry(snapshot, true);
  privateEntry(join(snapshot, stateName), false);
  privateEntry(join(snapshot, manifestName), false);
}

export function checkResumeFiles({ versionDirectory, snapshot }: ResumeFiles): void {
  const resume = dirname(versionDirectory), directory = dirname(resume);
  for (const path of [dirname(directory), directory, resume, versionDirectory]) privateEntry(path, true);
  privateEntry(join(directory, "session.json"), false);
  privateEntry(join(directory, "events.jsonl"), false);
  privateEntry(join(directory, "presence.json"), false, true);
  privateEntry(join(resume, pointerName), false);
  privateEntry(join(versionDirectory, "transcript.json"), false);
  privateEntry(join(versionDirectory, "history.json"), false);
  if (snapshot) checkPython(snapshot);
}

export async function loadResume(root: string, cwd: string, prefix?: string, onSkipped?: (id: string, reason: string) => void): Promise<ResumeBase> {
  cwd = resolve(cwd);
  const id = prefix?.toLowerCase();
  const ids = privateEntry(root, true, true) ? readdirSync(root).filter(name => SESSION_ID_PATTERN.test(name)) : [];
  const matches = id === undefined ? ids : ids.filter(name => name.startsWith(id));
  if (id !== undefined && (!id || matches.length === 0)) throw new AgentRunError("Identifiant de session inconnu.");
  if (id !== undefined && matches.length > 1) throw new AgentRunError("Identifiant de session ambigu. Précisez le préfixe.");
  let selected: ResumeBase | undefined;
  const invalid: { id: string; time: number; error: unknown }[] = [];
  for (const match of matches.sort()) {
    const directory = join(root, match);
    let time = -Infinity;
    const resume = join(directory, "resume");
    let entry: ReturnType<typeof lstatSync>;
    try {
      // Daté avant tout contrôle : une sauvegarde plus récente refusée pour ses droits doit être signalée.
      entry = lstatSync(resume, { throwIfNoEntry: false });
      if (entry) {
        time = entry.mtimeMs;
        // Si le transcript est illisible, la date du pointeur date la publication.
        if (entry.isDirectory()) time = lstatSync(join(resume, pointerName), { throwIfNoEntry: false })?.mtimeMs ?? time;
      }
    } catch { entry = undefined; }
    try {
      const identity = readSessionIdentity(directory, match);
      if (identity.cwd !== cwd) {
        if (id !== undefined) throw new AgentRunError(`Reprise refusée : relancez la commande dans le dossier ${identity.cwd}.`);
        continue;
      }
      if (id !== undefined) await checkInactive(root, directory, match);
      if (!entry) continue;
      privateEntry(resume, true);
      const version = currentVersion(resume);
      if (!version) continue;
      const versionDirectory = join(resume, version);
      privateEntry(versionDirectory, true);
      const path = join(versionDirectory, "transcript.json");
      privateEntry(path, false);
      const row = readJson(path, "transcript.json");
      if (typeof row?.savedAt === "string" && Number.isFinite(Date.parse(row.savedAt))) time = Date.parse(row.savedAt);
      const transcript = readTranscript(row, match, identity.subagents);
      const history = readHistory(join(versionDirectory, "history.json"));
      const snapshot = transcript.python === null ? null : join(versionDirectory, "python");
      privateEntry(join(directory, "events.jsonl"), false);
      privateEntry(join(directory, "presence.json"), false, true);
      let skipped: string[] = [];
      if (snapshot) {
        checkPython(snapshot);
        ({ skipped } = manifest(snapshot));
      }
      if (!selected || time > Date.parse(selected.transcript.savedAt)) {
        selected = { transcript, history, versionDirectory, snapshot, skipped };
      }
    } catch (error) {
      if (id !== undefined) throw error;
      invalid.push({ id: match, time, error });
    }
  }
  invalid.sort((a, b) => b.time - a.time);
  if (!selected) {
    if (invalid.length) throw invalid[0]!.error;
    throw new AgentRunError("Aucune sauvegarde de reprise trouvée.");
  }
  if (id === undefined) {
    const { sessionId, savedAt } = selected.transcript;
    await checkInactive(root, join(root, sessionId), sessionId);
    for (const { id, time, error } of invalid) {
      if (time >= Date.parse(savedAt)) onSkipped?.(id.slice(0, 8), error instanceof Error ? error.message : "Sauvegarde illisible.");
    }
  }
  return selected;
}

async function cleanVersions(directory: string, keep?: string): Promise<void> {
  const entries = await readdir(directory);
  await Promise.all(entries.filter(name => name !== keep && (versionName.test(name) || /^current-[a-f0-9-]+\.tmp$/.test(name)))
    .map(name => rm(join(directory, name), { recursive: true, force: true })));
}

async function syncEntry(path: string): Promise<void> {
  const file = await open(path, "r");
  try { await file.sync(); }
  finally { await file.close(); }
}

async function writeJson(path: string, data: unknown): Promise<number> {
  const json = JSON.stringify(data) + "\n";
  await writeFile(path, json, { mode: 0o600, flag: "wx", flush: true });
  return Buffer.byteLength(json);
}

type ResumeContent = { history: RuntimeHistory; snapshot: (dir: string) => Promise<void> } | { reuse: ResumeFiles };

export async function writeResume(directory: string, metadata: Omit<ResumeTranscript, "savedAt" | "python">, content: ResumeContent) {
  privateEntry(directory, true);
  const resume = join(directory, "resume");
  try { await mkdir(resume, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  privateEntry(resume, true);
  await syncEntry(directory);
  const previous = currentVersion(resume);
  await syncEntry(resume);
  const version = String(Number(previous ?? 0) + 1);
  const next = join(resume, version);
  const python = join(next, "python"), history = join(next, "history.json");
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { mode: 0o700 });
  const reuse = "reuse" in content ? content.reuse : undefined;
  const sourceSnapshot = reuse?.snapshot;
  let snapshot: string | null = null, saved = 0, skipped: string[] = [], pythonFailure: string | undefined;
  let bytes = 0;
  if (reuse) checkResumeFiles(reuse);
  if (!reuse || sourceSnapshot) {
    try {
      await mkdir(python, { mode: 0o700 });
      if ("snapshot" in content) await content.snapshot(python);
      else if (sourceSnapshot) {
        for (const name of [stateName, manifestName]) await copyFile(join(sourceSnapshot, name), join(python, name), constants.COPYFILE_EXCL);
      }
      checkPython(python);
      const statePath = join(python, stateName), manifestPath = join(python, manifestName);
      const counts = manifest(python);
      await syncEntry(statePath);
      await syncEntry(manifestPath);
      await syncEntry(python);
      bytes += (await stat(statePath)).size + (await stat(manifestPath)).size;
      ({ saved, skipped } = counts);
      snapshot = python;
    } catch (error) {
      if (reuse) throw error;
      pythonFailure = error instanceof Error ? error.message : "Échec de la copie Python.";
      await rm(python, { recursive: true, force: true });
    }
  }
  if ("history" in content) bytes += await writeJson(history, content.history);
  else {
    await copyFile(join(content.reuse.versionDirectory, "history.json"), history, constants.COPYFILE_EXCL);
    await syncEntry(history);
    bytes += (await stat(history)).size;
  }
  const transcript: ResumeTranscript = { ...metadata, python: snapshot ? "python" : null, savedAt: new Date().toISOString() };
  bytes += await writeJson(join(next, "transcript.json"), transcript);
  await syncEntry(next);
  const pointer = join(resume, `current-${randomUUID()}.tmp`);
  const pointerBytes = await writeJson(pointer, { version });
  await rename(pointer, join(resume, pointerName));
  await syncEntry(resume);
  await cleanVersions(resume, version).catch(() => { /* Retenter à la prochaine sauvegarde. */ });
  return { versionDirectory: next, snapshot, transcript, saved, skipped, pythonFailure, bytes: bytes + pointerBytes };
}
