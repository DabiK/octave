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
import type { MovePlan } from "../gui/server-contract.ts";
import { sessionTitle } from "../gui/server/home.ts";
import { readService, serviceDirectory, serviceStatus, stopSession } from "../gui/server/service-client.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import { exited } from "../src/move/git.ts";
import { markMoved, readMoved, resumeThere } from "../src/move/mark.ts";
import { include, packCode, readProject, secret } from "../src/move/project.ts";
import type { Project } from "../src/move/project.ts";
import { departure } from "../src/move/origin.ts";
import { changed, freezeMove, reviewKey } from "../src/move/review.ts";
import { exportStep } from "../src/move/export.ts";
import { PREFIX, PROTOCOL, receive } from "../src/move/receive.ts";
import type { Aborted, AbortRequest, Hello, HelloRequest, Opened, OpenRequest, Settled } from "../src/move/receive.ts";
import { readSaved } from "../src/move/saved.ts";
import type { SavedSession } from "../src/move/saved.ts";
import { REPLY, Remote, requireMoveSupport } from "../src/move/ssh.ts";
import type { RemoteOptions } from "../src/move/ssh.ts";
import { pack } from "../src/move/tar.ts";
import { sessionLogRoot } from "../src/session-log.ts";
import { SessionOpen } from "../src/session-resume.ts";
import { parseMoveArgs } from "./octave.ts";
import type { MoveCommand } from "./octave.ts";

interface MoveContext {
  cwd: string; environment: NodeJS.ProcessEnv; say(line: string): void;
  /** Dossier du service d'arrière-plan, qui peut garder la session ouverte. */ service: string;
  signal?: AbortSignal;
}
export interface MoveRuntime extends MoveContext {
  /** Absent hors d'un terminal : personne ne peut répondre. */ ask?(question: string): Promise<string>;
  /** Avancement d'un envoi, sur une ligne réécrite. */ progress?(text: string): void;
}

/** Ce que l'interface décide pendant un déplacement. */
export interface MoveSteps extends MoveContext {
  /** Via la GUI, mémoriser le dossier de départ et interdire un second envoi. */
  managed?: boolean;
  /** Sauvegarde reçue d'un autre ordinateur, qui porte encore son dossier précédent. */
  here?: boolean;
  /** Sans terminal, ssh ne peut rien demander : voir `Remote`. */ ssh?: RemoteOptions;
  /** Avancement d'un envoi. `total` absent : taille inconnue d'avance. */ sending?(label: string, sent: number, total?: number): void;
  /** Un envoi est fini. */ sent?(): void;
  /** Accord pour sauvegarder et fermer la session gardée ouverte par le service. */ close(session: string): Promise<boolean>;
  /** Accord pour déplacer. `include` ajoute des fichiers laissés ici et rend le nouveau plan, ou lève la raison. */
  review(plan: MovePlan, include: (paths: readonly string[]) => MovePlan, choice?: ReturnChoice): Promise<boolean>;
}
export interface ReturnChoice { worktree?: boolean; overwriteConflicts?: boolean; to?: string }
export interface MoveResult { host: string; folder: string; resume: string; /** Dossier là-bas, depuis le dossier personnel du serveur. */ shown: string; /** Commande locale qui ouvre la session là-bas. */ command: string }

const count = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`;
export const size = (bytes: number) => bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
const some = (names: readonly string[], limit = 12) => names.slice(0, limit).join(", ") + (names.length > limit ? ` and ${names.length - limit} more` : "");
/** Même chose, avec tous les noms de secrets, en tête : aucun ne se cache derrière un nombre. */
const listed = (paths: readonly string[]) => { const first = paths.filter(secret); return some([...first, ...paths.filter(path => !secret(path))], Math.max(12, first.length)); };
const under = (path: string, home: string) => path === home ? "~" : path.startsWith(home + "/") ? `~${path.slice(home.length)}` : path;
const yes = (answer: string) => /^\s*(y|yes|o|oui)\s*$/i.test(answer);

/** Session que celle-ci reprend, ou `undefined`. */
export function resumedFrom(root: string, id: string): unknown {
  try { return (JSON.parse(readFileSync(join(root, id, "session.json"), "utf8")) as { resumedFrom?: unknown }).resumedFrom; } catch { return undefined; }
}

/** Sauvegarde à déplacer. Si le service garde la session ouverte, propose de la fermer, une fois sûr que le projet peut partir et que le serveur peut le recevoir. */
export async function closed(command: Target, root: string, reach: () => Promise<unknown>, { cwd, service, say, close, here }: MoveSteps): Promise<SavedSession | undefined> {
  let saved: SavedSession | undefined, id: string;
  try { saved = await readSaved(root, cwd, command.session, here); id = saved.id; }
  catch (error) { if (!(error instanceof SessionOpen)) throw error; id = error.id; }
  // Reprise et laissée sans nouveau message, une session n'a pas encore sa sauvegarde : celle de sa source part, mais elle en tient le verrou.
  const info = readService(service), status = await serviceStatus(info).catch(error => { if (!saved) throw error; });
  const open = status?.sessions.find(item => item.id === id || saved && item.id && resumedFrom(root, item.id) === id);
  if (saved && !open) return saved;
  // Avec ses propres messages, elle a aussi sa sauvegarde : la fermer pour envoyer sa source les laisserait ici.
  if (saved && open?.id && open.id !== id && existsSync(join(root, open.id, "resume/current.json")))
    throw new AgentRunError(`Session ${id.slice(0, 8)} continues in session ${open.id.slice(0, 8)}, which is open in Octave. Move ${open.id.slice(0, 8)} instead, or close it first.`);
  const short = (open?.id ?? id).slice(0, 8);
  if (!info || !open?.id) throw new AgentRunError(`Session ${short} is still open in a terminal. Close it with /exit, then move it again.`);
  if (open.running) throw new AgentRunError(`Session ${short} is working. Wait until it finishes, then move it again.`);
  await reach();
  if (!await close(short)) {
    say("Nothing was closed or moved.");
    return;
  }
  await stopSession(info, open.id, false);
  return readSaved(root, cwd, saved ? command.session : id, here);
}

export function plan(host: string, saved: SavedSession, project: Project, target: Hello): MovePlan {
  const { base } = saved, { git } = project, title = [...saved.lineage].reverse().map(id => sessionTitle(saved.root, id)).find(Boolean);
  const variables = base.snapshot ? (JSON.parse(readFileSync(join(base.snapshot, "manifest.json"), "utf8")) as { savedNames: unknown[] }).savedNames.length : 0;
  const files = project.files.filter(path => !path.endsWith("/")), sent = new Set(files), deleted = project.replaced.filter(path => !sent.has(path));
  const goes = [
    { name: "Conversation", text: `${count(base.transcript.turns, "turn")}, with its history and attachments (${size(saved.bytes)})` },
    { name: "Python", text: `${base.snapshot ? count(variables, "variable") : "no saved variables"}${base.skipped.length ? `. Cannot be saved: ${some(base.skipped)}` : ""}` }];
  if (saved.schedules) goes.push({ name: "Schedules", text: `${saved.schedules}. They run on the server while the session is open there` });
  if (git) {
    const at = git.head ? `${git.branch ?? "detached commit"} at ${git.head.slice(0, 8)}` : "no commit yet";
    goes.push({ name: "Code", text: `${at}, ${git.origin?.clonable ? `cloned from ${git.origin.shown}${git.unpushed ? `, plus ${count(git.unpushed, "commit")} not pushed yet` : ""}` : "sent over SSH"}` });
    if (files.length) goes.push({ name: "Changes", text: `${count(files.length, "modified or new file")} (${size(project.bytes)}): ${listed(files)}` });
    if (git.staged.length) goes.push({ name: "Staged", text: `${count(git.staged.length, "file")}: ${listed(git.staged)}` });
    if (deleted.length) goes.push({ name: "Deletions", text: `${count(deleted.length, "file")}: ${listed(deleted)}` });
  } else goes.push({ name: "Folder", text: `without Git, ${files.length ? `${count(files.length, "file")} (${size(project.bytes)}): ${listed(files)}` : "empty"}` });
  const restarts = ["Python restarts with its saved variables.",
    ...(!base.running ? ["Servers and background commands stopped with the session. This save does not list them."] : base.running.length ? [`Stopped with the session: ${base.running.join(", ")}`, "The agent will know about them. Ask it to start the ones you need."]
      : ["No server or background command was running at the last save."])];
  const stays = [...(git && (git.branches || git.stashes || git.tags && !git.origin?.clonable) ? [[git.tags && !git.origin?.clonable ? count(git.tags, "tag") : "", git.branches ? count(git.branches, "other local branch").replace(/branchs$/, "branches") : "", git.stashes ? count(git.stashes, "stash").replace(/stashs$/, "stashes") : ""].filter(Boolean).join(", ")] : []),
    ...project.notes, "Installed packages, browser tabs and logins, model connections"];
  const notices = [...(target.model ? [] : [`${base.transcript.model} is not connected on ${host} yet. After the move, connect it there with /login.`]), ...(base.warning ? [base.warning] : [])];
  if (git?.sensitive.length) notices.push(`Git includes potentially sensitive files in its history or index: ${git.sensitive.join(", ")}. They travel even when not listed as changes.`);
  const left = project.left.map(path => ({ path, secret: secret(path) }));
  return { session: saved.id, ...(title ? { title } : {}), host, folder: under(target.folder, target.home), platform: target.platform, free: target.free,
    goes, restarts, left: [...left.filter(item => item.secret), ...left.filter(item => !item.secret)], stays, notices, bytes: project.bytes };
}

/** Le plan, tel que le terminal l'écrit. */
function planLines({ session, title, host, folder, platform, free, goes, restarts, left, stays, notices }: MovePlan): string[] {
  return ["", `Session  ${session.slice(0, 8)}${title ? `  ${title}` : ""}`, `To       ${host}, ${folder} (${platform}, ${size(free)} free)`,
    "", "Goes there", ...goes.map(({ name, text }) => `  ${name.padEnd(14)}${text}`), "", "Starts again there", ...restarts.map(line => `  ${line}`),
    "", "Stays on this computer", ...(left.length ? [`  Not sent unless you add them: ${listed(left.map(item => item.path))}`] : []), ...stays.map(line => `  ${line}`),
    ...notices.flatMap(line => ["", line]), ""];
}

/** Envoie ce qu'un programme local produit. Les deux bouts doivent réussir. */
export async function send(remote: Remote, step: string, label: string, child: ChildProcessByStdio<Writable, Readable, Readable>, staging: string, { sending, sent: over }: MoveSteps, total?: number): Promise<void> {
  let shown = 0;
  // Dix fois par seconde au plus. L'archive pèse un peu plus que ses fichiers : l'avancement ne dépasse pas le total annoncé.
  const show = (bytes: number) => {
    if (!sending || Date.now() - shown < 100) return;
    shown = Date.now();
    sending(label, total ? Math.min(bytes, total) : bytes, total);
  };
  const [sent, received] = await Promise.allSettled([exited(label, child), remote.run(step, child.stdout, { staging, progress: show })]);
  over?.();
  // Un programme coupé avant d'avoir tout écrit n'est pas en cause : le serveur, ou la connexion, a cessé de lire.
  if (received.status === "rejected" && !child.stdout.readableEnded) throw received.reason;
  if (sent.status === "rejected") throw sent.reason;
  if (received.status === "rejected") throw received.reason;
}

/** La dernière étape a pu réussir même si sa réponse s'est perdue, ou continuer seule : le serveur l'annule ou dit où elle en est. */
export async function settle(remote: Remote, staging: string, request: OpenRequest, abort: () => Promise<Aborted>): Promise<Settled> {
  try { return await remote.run<Settled>("finish", {}, { staging, always: true }); }
  catch (error) {
    if (!(error instanceof Error)) throw error;
    for (let failures = 0, until = Date.now() + 120_000; failures < 3 && Date.now() < until;) {
      const reply = await abort().catch(() => { failures++; return undefined; });
      if (reply?.state === "moved") return { folder: join(request.folder, request.inside), ...(reply.remains ? { remains: true } : {}) };
      if (reply?.state === "gone") throw error;
      await new Promise(done => setTimeout(done, 1000));
    }
    throw new Uncertain(`${error.message} It broke during the last step: the session may already be in ${request.folder} on ${remote.host}. Look there before moving it again.`);
  }
}
/** On ignore si la session est arrivée : à vérifier sur le serveur avant de recommencer. */
export class Uncertain extends AgentRunError {}

/** Ce qui part, et où. */
type Target = Pick<MoveCommand, "host" | "session" | "to" | "with">;

export function openRequest(saved: SavedSession, project: Project, folder: string): OpenRequest {
  const { git } = project;
  return { folder: folder, inside: project.inside, session: saved.id, version: basename(saved.base.versionDirectory), python: saved.base.snapshot !== null, replaced: project.replaced, ...(git ? { git: { index: git.index, format: git.format, known: git.known, added: git.added, skipped: git.skipped, assumed: git.assumed, clonable: git.origin?.clonable ?? false,
      ...(git.origin?.url ? { url: git.origin.url } : {}), ...(git.head ? { head: git.head } : {}), ...(git.branch ? { branch: git.branch } : {}), ...(git.upstream ? { upstream: git.upstream } : {}), ...(git.user ? { user: git.user } : {}) } } : {}) };
}

/** Déplace une session. Rend `undefined` si la personne a refusé. */
export async function moveSession(command: Target, steps: MoveSteps): Promise<MoveResult | undefined> {
  requireMoveSupport();
  const { cwd, environment, say, review, signal } = steps, { host } = command, root = sessionLogRoot(cwd, environment);
  const remote = new Remote(host, signal, steps.ssh), temporary = mkdtempSync(join(tmpdir(), "octave-move-"));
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
      let project = await readProject(cwd, mkdtempSync(join(temporary, "projet-")), { environment, service: steps.service, temporary });
      for (const path of command.with) project = include(project, cwd, path);
      return project;
    };
    const found = await closed(command, root, async () => { await inventory(); await connect(); await greet({ name: basename(cwd), model: "" }); }, steps);
    if (!found) return undefined;
    // Verrou de la lignée : personne ne reprend la session ici pendant qu'elle part.
    store = await ExecutionStore.open(found.directory);
    const prior = readMoved(found.directory, true);
    if (prior && (steps.managed || prior.transfer)) throw new AgentRunError("This session already moved. Open it at its destination.");
    const saved = await readSaved(root, cwd, found.id, steps.here);
    let project = await inventory(), reviewed = reviewKey(project, saved);
    const chosen: string[] = [];
    await connect();
    const target = await greet({ name: basename(project.root), model: saved.base.transcript.model });
    const add = (paths: readonly string[]) => {
      if (reviewed !== reviewKey(project, saved)) throw changed();
      project = paths.reduce((current, path) => include(current, project.root, path), project);
      chosen.push(...paths);
      reviewed = reviewKey(project, saved);
      return plan(host, saved, project, target);
    };
    if (!await review(plan(host, saved, project, target), add)) return undefined;
    const need = saved.bytes + project.bytes + (project.git?.size ?? 0);
    if (need * 1.1 > target.free) throw new AgentRunError(`${host} has ${size(target.free)} free and the move needs about ${size(need)}. Free some space there, then try again.`);
    // Relire aussi les listes : les seuls fichiers connus ne montrent pas une création, un
    // changement d’index ou un fichier jusque-là propre devenu une modification à envoyer.
    const verify = async () => {
      signal?.throwIfAborted();
      let current = await inventory();
      for (const path of chosen) current = include(current, current.root, path);
      const next = await readSaved(root, cwd, found.id, steps.here);
      if (reviewed !== reviewKey(current, next)) throw changed();
      signal?.throwIfAborted();
    };
    if (reviewed !== reviewKey(project, saved)) throw changed();
    const frozen = await freezeMove(project, saved, temporary, steps.managed, signal);
    if (reviewed !== frozen.key) throw changed();
    const { git } = project;
    const request = openRequest(saved, project, target.folder);
    if (steps.managed) request.managed = true;
    say(git?.origin?.clonable ? `Cloning ${git.origin.shown} on ${host}…` : `Preparing ${under(target.folder, target.home)} on ${host}…`);
    const staging = join(dirname(target.folder), PREFIX + randomUUID());
    let settled: Settled, gone = false, reserved = false;
    const at = new Date().toISOString(), folder = join(request.folder, request.inside);
    if (steps.managed) await departure(steps.service, host, folder, at, { ...project, frozen }, saved);
    await verify();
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
        await send(remote, "code", "Code", packCode(git, have, signal), staging, steps);
      }
      if (project.files.length) {
        say("Sending the files…");
        await send(remote, "files", "Files", pack(frozen.root, project.files, signal), staging, steps, project.bytes);
      }
      say("Sending the session…");
      await send(remote, "session", "Session", pack(frozen.sessions, saved.files, signal), staging, steps, saved.bytes);
      say("Checking the session on the server…");
      await verify();
      // Réserver le départ avant la dernière étape : une réponse perdue ne doit jamais réactiver le moteur d'origine.
      if (steps.managed) {
        markMoved(store.root, { host, folder, at, transfer: saved.id, command: target.command });
        reserved = true;
      }
      settled = await settle(remote, staging, request, abort);
    } catch (error) {
      if (!gone && !(error instanceof Uncertain)) await abort().catch(() => say(`A temporary folder may remain on ${host}: ${staging}`));
      if (reserved && !(error instanceof Uncertain)) rmSync(join(store.root, "moved.json"), { force: true });
      throw error;
    }
    if (settled.remains) say(`A temporary folder remains on ${host}: ${staging}`);
    if (!reserved) markMoved(saved.directory, { host, folder: settled.folder, at, command: target.command });
    return { host, folder: settled.folder, resume: saved.id, shown: under(settled.folder, target.home), command: resumeThere({ host, folder: settled.folder, command: target.command }, saved.id) };
  } finally {
    await remote.close();
    await store?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

/** Le déplacement au terminal : des lignes, et des questions s'il y a quelqu'un pour répondre. */
export async function runMove(command: MoveCommand, runtime: MoveRuntime): Promise<number> {
  const { say, ask, progress, ...context } = runtime;
  const moved = await moveSession(command, { ...context, say,
    ...(progress ? { sending: (label, sent, total) => progress(`  ${label}  ${total ? `${size(sent)} of ${size(total)}` : size(sent)}`), sent: () => progress("") } : {}),
    close: async session => command.yes || !!ask && yes(await ask(`Session ${session} is open in Octave. Save and close it to continue? Its servers and background commands stop. [y/N] `)),
    async review(plan, include) {
      for (const line of planLines(plan)) say(line);
      if (command.yes) return true;
      if (!ask) { say("Nothing was moved. Add --yes to move without a question."); return false; }
      while (plan.left.length) {
        const names = (await ask("Also send files that stay here? Type their paths separated by commas, or press Enter for none: ")).split(",").map(name => name.trim()).filter(Boolean);
        if (!names.length) break;
        try {
          const { bytes } = include(names);
          say(`Added ${some(names)}. ${size(bytes)} of files in total.`);
          break;
        } catch (error) { if (!(error instanceof AgentRunError)) throw error; say(error.message); }
      }
      if (yes(await ask("Move this session? [y/N] "))) return true;
      say("Nothing was moved.");
      return false;
    } });
  if (!moved) return 1;
  for (const line of ["", `The session is now on ${moved.host}, in ${moved.shown}. Continue it there with:`, `  ${moved.command}`,
    "The copy on this computer is unchanged. Continue only one of them, or they will differ."]) say(line);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "--receive" && args[1] === "bridge" && args.length === 2) await (await import("../gui/server/remote-bridge.ts")).bridge();
  else if (args[0] === "--receive") {
    // Une seule ligne marquée : ce qu'un .bashrc imprime avant elle ne gêne pas.
    const reply = (value: object) => { process.stdout.write(`${REPLY}${JSON.stringify(value)}\n`); };
    try {
      requireMoveSupport();
      const remoteSource = args.length === 2 && ["survey", "export", "depart", "revoke"].includes(args[1]!);
      reply({ ok: remoteSource ? await exportStep(args[1]!, process.stdin, process.stdout) : await receive(args.slice(1), process.stdin) });
    }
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
