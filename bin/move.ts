// `octave move` : poursuivre une session sur un serveur où Octave est installé, avec son code, sa conversation et ses variables.
// Ce fichier montre ce qui part, demande l'accord et envoie. Avec `--receive`, il est l'autre moitié, sur le serveur.
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { sessionTitle } from "../gui/server/home.ts";
import { readService, serviceDirectory, serviceStatus, stopSession } from "../gui/server/service-client.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import { exited } from "../src/move/git.ts";
import { markMoved } from "../src/move/mark.ts";
import { include, packCode, readProject, secret } from "../src/move/project.ts";
import type { Project } from "../src/move/project.ts";
import { PREFIX, PROTOCOL, receive } from "../src/move/receive.ts";
import type { Aborted, AbortRequest, Hello, HelloRequest, Opened, OpenRequest, Settled } from "../src/move/receive.ts";
import { readSaved } from "../src/move/saved.ts";
import type { SavedSession } from "../src/move/saved.ts";
import { ConnectionLost, REPLY, Remote } from "../src/move/ssh.ts";
import { pack } from "../src/move/tar.ts";
import { sessionLogRoot } from "../src/session-log.ts";
import { SessionOpen } from "../src/session-resume.ts";
import { parseMoveArgs } from "./octave.ts";
import type { MoveCommand } from "./octave.ts";
import { shellQuote } from "./update.ts";

export interface MoveRuntime {
  cwd: string; environment: NodeJS.ProcessEnv; say(line: string): void;
  /** Dossier du service d'arrière-plan, qui peut garder la session ouverte. */ service: string;
  /** Absent hors d'un terminal : personne ne peut répondre. */ ask?(question: string): Promise<string>;
  /** Avancement d'un envoi, sur une ligne réécrite. */ progress?(text: string): void;
  signal?: AbortSignal;
}

const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
export const size = (bytes: number) => bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
const some = (names: readonly string[], limit = 12) => names.slice(0, limit).join(", ") + (names.length > limit ? ` and ${names.length - limit} more` : "");
/** Même chose, avec tous les noms de secrets, en tête : aucun ne se cache derrière un nombre. */
const listed = (paths: readonly string[]) => { const first = paths.filter(secret); return some([...first, ...paths.filter(path => !secret(path))], Math.max(12, first.length)); };
const under = (path: string, home: string) => path === home ? "~" : path.startsWith(home + "/") ? `~${path.slice(home.length)}` : path;
const yes = (answer: string) => /^\s*(y|yes|o|oui)\s*$/i.test(answer);

/** Session que celle-ci reprend, ou `undefined`. */
function resumedFrom(root: string, id: string): unknown {
  try { return (JSON.parse(readFileSync(join(root, id, "session.json"), "utf8")) as { resumedFrom?: unknown }).resumedFrom; } catch { return undefined; }
}

/** Sauvegarde à déplacer. Si le service garde la session ouverte, propose de la fermer, une fois sûr que le projet peut partir et que le serveur peut le recevoir. */
async function closed(command: MoveCommand, root: string, reach: () => Promise<unknown>, { cwd, service, say, ask }: MoveRuntime): Promise<SavedSession | undefined> {
  let saved: SavedSession | undefined, id: string;
  try { saved = await readSaved(root, cwd, command.session); id = saved.id; }
  catch (error) { if (!(error instanceof SessionOpen)) throw error; id = error.id; }
  // Reprise et laissée sans nouveau message, une session n'a pas encore sa sauvegarde : celle de sa source part, mais elle en tient le verrou.
  const info = readService(service), status = await serviceStatus(info).catch(error => { if (!saved) throw error; });
  const open = status?.sessions.find(item => item.id === id || saved && item.id && resumedFrom(root, item.id) === id);
  if (saved && !open) return saved;
  // Avec ses propres messages, elle a aussi sa sauvegarde : la fermer pour envoyer sa source les laisserait ici.
  if (saved && open?.id && open.id !== id && existsSync(join(root, open.id, "resume/current.json")))
    throw new AgentRunError(`Session ${id.slice(0, 8)} continues in session ${open.id.slice(0, 8)}, which is open in Octave. Move ${open.id.slice(0, 8)} instead, or close it first.`);
  const short = (open?.id ?? id).slice(0, 8);
  if (!info || !open?.id) throw new AgentRunError(`Session ${short} is still open in a terminal. Close it with /exit, then run this command again.`);
  if (open.running) throw new AgentRunError(`Session ${short} is working. Wait until it finishes, then run this command again.`);
  await reach();
  if (!command.yes && (!ask || !yes(await ask(`Session ${short} is open in Octave. Save and close it to continue? Its servers and background commands stop. [y/N] `)))) {
    say("Nothing was closed or moved.");
    return;
  }
  await stopSession(info, open.id, false);
  return readSaved(root, cwd, saved ? command.session : id);
}

/** Tout ce que la personne doit savoir avant d'accepter : ce qui part, ce qui s'arrête, ce qui reste. */
function plan(host: string, saved: SavedSession, project: Project, target: Hello): string[] {
  const { base } = saved, { git } = project, title = [...saved.lineage].reverse().map(id => sessionTitle(saved.root, id)).find(Boolean);
  const variables = base.snapshot ? (JSON.parse(readFileSync(join(base.snapshot, "manifest.json"), "utf8")) as { savedNames: unknown[] }).savedNames.length : 0;
  const files = project.files.filter(path => !path.endsWith("/")), sent = new Set(files), deleted = project.replaced.filter(path => !sent.has(path));
  const lines = ["", `Session  ${saved.id.slice(0, 8)}${title ? `  ${title}` : ""}`, `To       ${host}, ${under(target.folder, target.home)} (${target.platform}, ${size(target.free)} free)`, "", "Goes there",
    `  Conversation  ${count(base.transcript.turns, "turn")}, with its history and attachments (${size(saved.bytes)})`,
    `  Python        ${base.snapshot ? count(variables, "variable") : "no saved variables"}${base.skipped.length ? `. Cannot be saved: ${some(base.skipped)}` : ""}`];
  if (saved.schedules) lines.push(`  Schedules     ${saved.schedules}. They run on the server while the session is open there`);
  if (git) {
    const at = git.head ? `${git.branch ?? "detached commit"} at ${git.head.slice(0, 8)}` : "no commit yet";
    lines.push(`  Code          ${at}, ${git.origin?.clonable ? `cloned from ${git.origin.shown}${git.unpushed ? `, plus ${count(git.unpushed, "commit")} not pushed yet` : ""}` : "sent over SSH"}`);
    if (files.length) lines.push(`  Changes       ${count(files.length, "modified or new file")} (${size(project.bytes)}): ${listed(files)}`);
    if (git.staged.length) lines.push(`  Staged        ${count(git.staged.length, "file")}: ${listed(git.staged)}`);
    if (deleted.length) lines.push(`  Deletions     ${count(deleted.length, "file")}: ${listed(deleted)}`);
  } else lines.push(`  Folder        without Git, ${files.length ? `${count(files.length, "file")} (${size(project.bytes)}): ${listed(files)}` : "empty"}`);
  lines.push("", "Starts again there", "  Python restarts with its saved variables.",
    ...(!base.running ? ["  Servers and background commands stopped with the session. This save does not list them."] : base.running.length ? [`  Stopped with the session: ${base.running.join(", ")}`, "  The agent will know about them. Ask it to start the ones you need."]
      : ["  No server or background command was running at the last save."]));
  const stays = [...(project.left.length ? [`  Not sent unless you add them: ${listed(project.left)}`] : []),
    ...(git && (git.branches || git.stashes || git.tags && !git.origin?.clonable) ? [`  ${[git.tags && !git.origin?.clonable ? count(git.tags, "tag") : "", git.branches ? count(git.branches, "other local branch").replace(/branchs$/, "branches") : "", git.stashes ? count(git.stashes, "stash").replace(/stashs$/, "stashes") : ""].filter(Boolean).join(", ")}`] : []),
    ...project.notes.map(note => `  ${note}`)];
  lines.push("", "Stays on this computer", ...stays, "  Installed packages, browser tabs and logins, model connections");
  if (!target.model) lines.push("", `${base.transcript.model} is not connected on ${host} yet. After the move, connect it there with /login.`);
  if (base.warning) lines.push("", base.warning);
  return [...lines, ""];
}

/** Envoie ce qu'un programme local produit. Les deux bouts doivent réussir. */
async function send(remote: Remote, step: string, label: string, child: ChildProcessByStdio<Writable, Readable, Readable>, staging: string, progress?: MoveRuntime["progress"], total?: number): Promise<void> {
  let shown = 0;
  // Dix fois par seconde au plus. L'archive pèse un peu plus que ses fichiers : l'avancement ne dépasse pas le total annoncé.
  const show = (bytes: number) => {
    if (!progress || Date.now() - shown < 100) return;
    shown = Date.now();
    progress(`  ${label}  ${total ? `${size(Math.min(bytes, total))} of ${size(total)}` : size(bytes)}`);
  };
  const [sent, received] = await Promise.allSettled([exited(label, child), remote.run(step, child.stdout, { staging, progress: show })]);
  progress?.("");
  // Un programme coupé avant d'avoir tout écrit n'est pas en cause : le serveur, ou la connexion, a cessé de lire.
  if (received.status === "rejected" && !child.stdout.readableEnded) throw received.reason;
  if (sent.status === "rejected") throw sent.reason;
  if (received.status === "rejected") throw received.reason;
}

/** La dernière étape a pu réussir même si sa réponse s'est perdue, ou continuer seule : le serveur l'annule ou dit où elle en est. */
async function settle(remote: Remote, staging: string, request: OpenRequest, abort: () => Promise<Aborted>): Promise<Settled> {
  try { return await remote.run<Settled>("finish", {}, { staging, always: true }); }
  catch (error) {
    if (!(error instanceof ConnectionLost)) throw error;
    for (let failures = 0, until = Date.now() + 120_000; failures < 3 && Date.now() < until;) {
      const reply = await abort().catch(() => { failures++; return undefined; });
      if (reply?.state === "moved") return { folder: join(request.folder, request.inside), ...(reply.remains ? { remains: true } : {}) };
      if (reply?.state === "gone") throw error;
      await new Promise(done => setTimeout(done, 1000));
    }
    throw new Uncertain(`${error.message} It broke during the last step: the session may already be in ${request.folder} on ${remote.host}. Look there before moving it again.`);
  }
}
class Uncertain extends AgentRunError {}

export async function runMove(command: MoveCommand, runtime: MoveRuntime): Promise<number> {
  const { cwd, environment, say, ask, progress, signal } = runtime, { host } = command, root = sessionLogRoot(cwd, environment);
  const remote = new Remote(host, signal), temporary = mkdtempSync(join(tmpdir(), "octave-move-"));
  let store: ExecutionStore | undefined;
  try {
    const greet = async (request: Omit<HelloRequest, "to">) => {
      const to = command.to === undefined ? undefined : under(command.to, homedir());
      const target = await remote.run<Hello>("hello", { ...request, ...(to === undefined ? {} : { to }) } satisfies HelloRequest);
      if (target.protocol !== PROTOCOL) throw new AgentRunError(`This computer and ${host} run versions of Octave that cannot move sessions to each other. Run octave update on both.`);
      return target;
    };
    let connected = false;
    const connect = async () => { if (connected) return; say(`Connecting to ${host}…`); await remote.connect(); connected = true; };
    const inventory = async () => {
      let project = await readProject(cwd, mkdtempSync(join(temporary, "projet-")));
      for (const path of command.with) project = include(project, cwd, path);
      return project;
    };
    const found = await closed(command, root, async () => { await inventory(); await connect(); await greet({ name: basename(cwd), model: "" }); }, runtime);
    if (!found) return 1;
    // Verrou de la lignée : personne ne reprend la session ici pendant qu'elle part.
    store = await ExecutionStore.open(found.directory);
    const saved = await readSaved(root, cwd, found.id);
    let project = await inventory();
    await connect();
    const target = await greet({ name: basename(project.root), model: saved.base.transcript.model });
    for (const line of plan(host, saved, project, target)) say(line);
    if (!command.yes) {
      if (!ask) { say("Nothing was moved. Add --yes to move without a question."); return 1; }
      while (project.left.length) {
        const names = (await ask("Also send files that stay here? Type their paths separated by commas, or press Enter for none: ")).split(",").map(name => name.trim()).filter(Boolean);
        if (!names.length) break;
        try {
          project = names.reduce((current, name) => include(current, project.root, name), project);
          say(`Added ${some(names)}. ${size(project.bytes)} of files in total.`);
          break;
        } catch (error) { if (!(error instanceof AgentRunError)) throw error; say(error.message); }
      }
      if (!yes(await ask("Move this session? [y/N] "))) { say("Nothing was moved."); return 1; }
    }
    const need = saved.bytes + project.bytes + (project.git?.size ?? 0);
    if (need * 1.1 > target.free) throw new AgentRunError(`${host} has ${size(target.free)} free and the move needs about ${size(need)}. Free some space there, then try again.`);
    const { git } = project;
    const request: OpenRequest = { folder: target.folder, inside: project.inside, session: saved.id, version: basename(saved.base.versionDirectory), python: saved.base.snapshot !== null, replaced: project.replaced, ...(git ? { git: { index: git.index, format: git.format, known: git.known, added: git.added, skipped: git.skipped, assumed: git.assumed, clonable: git.origin?.clonable ?? false,
      ...(git.origin?.url ? { url: git.origin.url } : {}), ...(git.head ? { head: git.head } : {}), ...(git.branch ? { branch: git.branch } : {}), ...(git.upstream ? { upstream: git.upstream } : {}), ...(git.user ? { user: git.user } : {}) } } : {}) };
    say(git?.origin?.clonable ? `Cloning ${git.origin.shown} on ${host}…` : `Preparing ${under(target.folder, target.home)} on ${host}…`);
    const staging = join(dirname(target.folder), PREFIX + randomUUID());
    let settled: Settled, gone = false;
    const abort = async () => {
      const reply = await remote.run<Aborted>("abort", { folder: request.folder, inside: request.inside, session: request.session } satisfies AbortRequest, { staging, always: true });
      gone = reply.state === "gone";
      return reply;
    };
    try {
      const { cloned, have } = await remote.run<Opened>("open", request, { staging, hold: true });
      if (git) {
        if (!cloned && git.shallow) throw new AgentRunError(`This repository is a shallow clone and ${host} could not clone ${git.origin?.shown ?? "it"}. Run git fetch --unshallow, then try again.`);
        if (!cloned && git.origin?.clonable) say(`${host} could not clone it, for example because it has no access. Sending the repository over SSH instead${git.tags ? ", without its tags" : ""}.`);
        say("Sending the code…");
        await send(remote, "code", "Code", packCode(git, have, signal), staging, progress);
      }
      if (project.files.length) {
        say("Sending the files…");
        await send(remote, "files", "Files", pack(project.root, project.files, signal), staging, progress, project.bytes);
      }
      say("Sending the session…");
      await send(remote, "session", "Session", pack(saved.root, saved.files, signal), staging, progress, saved.bytes);
      say("Checking the session on the server…");
      signal?.throwIfAborted();
      settled = await settle(remote, staging, request, abort);
    } catch (error) {
      if (!gone && !(error instanceof Uncertain)) await abort().catch(() => say(`A temporary folder may remain on ${host}: ${staging}`));
      throw error;
    }
    if (settled.remains) say(`A temporary folder remains on ${host}: ${staging}`);
    markMoved(saved.directory, { host, folder: settled.folder, at: new Date().toISOString() });
    const resume = `cd ${shellQuote(settled.folder)} && ${shellQuote(target.command)} --resume ${saved.id.slice(0, 8)} --here`;
    for (const line of ["", `The session is now on ${host}, in ${under(settled.folder, target.home)}. Continue it there with:`, `  ssh -t ${host} ${shellQuote(resume)}`,
      "The copy on this computer is unchanged. Continue only one of them, or they will differ."]) say(line);
    return 0;
  } finally {
    remote.close();
    await store?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--receive") {
    // Une seule ligne marquée : ce qu'un .bashrc imprime avant elle ne gêne pas.
    const reply = (value: object) => { process.stdout.write(`${REPLY}${JSON.stringify(value)}\n`); };
    try { reply({ ok: await receive(args.slice(1), process.stdin) }); }
    catch (error) { reply({ error: error instanceof Error ? error.message : "The server could not receive the session." }); process.exitCode = 1; }
    process.stdin.destroy();
  } else {
    const controller = new AbortController(), terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => controller.abort());
    // Un terminal fermé ne reçoit plus rien : le nettoyage du serveur continue quand même.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
    try {
      process.exitCode = await runMove(parseMoveArgs(args), { cwd: process.cwd(), environment: process.env, service: serviceDirectory(), signal: controller.signal,
        say: line => { process.stdout.write(`${line}\n`); },
        ...(terminal ? { progress: (text: string) => { process.stdout.write(`\r\x1b[K${text}`); },
          async ask(question: string) {
            const lines = createInterface({ input: process.stdin, output: process.stdout });
            try { return await lines.question(question, { signal: controller.signal }); } finally { lines.close(); }
          } } : {}) });
    } catch (error) {
      process.stderr.write(controller.signal.aborted && !(error instanceof Uncertain) ? "\nCancelled. The session on this computer is unchanged.\n" : `[error] ${error instanceof Error ? error.message : "The move failed."}\n`);
      process.exitCode = controller.signal.aborted ? 130 : 1;
    }
  }
}
