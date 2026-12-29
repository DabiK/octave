// Banc d'essai du service d'arrière-plan : vrais processus (lien de la fenêtre, service, moteur, Python), dossiers jetables,
// modèle simulé. Aucun réseau, et jamais les réglages ni les processus de la personne.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import type { EngineCommand, EngineMessage } from "../../src/engine/protocol.ts";
import { readService, serviceDirectory, serviceStatus, stopService } from "../../gui/server/service-client.ts";
import type { WindowOptions } from "../../gui/server/window.ts";

export const timeout = { timeout: 120_000, skip: process.platform === "win32" && "macOS et Linux" };
const module = (path: string) => JSON.stringify(new URL(`../../gui/server/${path}`, import.meta.url).href);
export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function until(check: () => unknown, label: string, ms = 40_000): Promise<void> {
  for (const deadline = Date.now() + ms; !await check(); await sleep(50)) assert.ok(Date.now() < deadline, `délai dépassé : ${label}`);
}

export interface Row { pid: number; ppid: number; command: string }
export function processes(): Row[] {
  return execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\n")
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(match => match !== null)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command: command! }));
}
/** Le service, ses moteurs et leurs Python. */
export function family(root: number): Row[] {
  const rows = processes(), found = rows.filter(row => row.pid === root);
  for (const parent of found) found.push(...rows.filter(row => row.ppid === parent.pid));
  return found;
}

/**
 * Modèle simulé, chargé dans le seul moteur par l'environnement de la fenêtre. « retiens » pose une variable Python, « relis » la
 * rend, « attends » bloque jusqu'au fichier `liberer`. « freine » pose une variable dont la copie crée le fichier `copie`, puis bloque
 * de même : la sauvegarde de fin de tour dure autant que l'essai le veut. Il note aussi ce que chaque moteur reçoit de sa fenêtre.
 * Il lit la seule sortie de la cellule et le seul message de la personne : une heure ou une durée ailleurs ne change pas sa réponse.
 */
const MODEL = `import { existsSync, writeFileSync } from "node:fs";
if (process.argv.includes("--serve")) writeFileSync(process.env.ESSAI_TRACES + "/" + process.pid + ".json",
  JSON.stringify({ cwd: process.cwd(), secret: process.env.ESSAI_SECRET ?? null, args: process.execArgv.concat(process.argv.slice(2)) }));
const python = (code, id) => ({ delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name: "python_repl", arguments: JSON.stringify({ code }) } }] }, finish_reason: "tool_calls" });
const SLOW = \`import os, time
class Lente(int):
    def __reduce__(self):
        open(\${JSON.stringify(process.env.ESSAI_COPIE)}, "w").close()
        while not os.path.exists(\${JSON.stringify(process.env.ESSAI_LIBERER)}): time.sleep(0.02)
        return int, (41,)
compteur = Lente(41)\`;
const say = content => ({ delta: { role: "assistant", content }, finish_reason: "stop" });
globalThis.fetch = async (_url, options) => {
  const body = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
  if (!body?.messages) return Response.json({ data: [] });
  const { role, content } = body.messages.at(-1), text = typeof content === "string" ? content : content.at(-1).text;
  // Le rang du message : unique dans la conversation, même reprise par un autre moteur.
  const call = code => python(code, "appel-" + body.messages.length);
  let choice = say("prêt");
  if (role === "tool") {
    const printed = /\\n\\[stdout\\]\\n([^]*?)\\n+Reread with /.exec(text)?.[1];
    choice = say(!/^\\S+ status=ok\\n/.test(text) ? "cellule en échec" : printed === undefined ? "variable posée" : "la variable vaut " + printed);
  }
  else if (text.includes("retiens")) choice = call("compteur = 41");
  else if (text.includes("freine")) choice = call(SLOW);
  else if (text.includes("relis")) choice = call("print(compteur + 1)");
  else if (text.includes("attends")) {
    while (!existsSync(process.env.ESSAI_LIBERER)) { options.signal?.throwIfAborted(); await new Promise(done => setTimeout(done, 30)); }
    choice = say("fini sans fenêtre");
  }
  return new Response("data: " + JSON.stringify({ id: "essai", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, ...choice }] })
    + "\\n\\ndata: [DONE]\\n\\n", { headers: { "content-type": "text/event-stream" } });
};
`;

export type Extra = Omit<Partial<WindowOptions>, "entry" | "environment" | "cwd"> & { cwd?: string; env?: NodeJS.ProcessEnv };
export interface Box { root: string; project: string; directory: string; environment: NodeJS.ProcessEnv; free: string; copying: string; traces: string; opened: ChildProcess[]; open(extra?: Extra): Window; engines(): { cwd: string; secret: string | null; args: string[] }[] }

/** Une fenêtre sans Electron : le vrai processus de lien, avec son canal IPC. */
export class Window {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  readonly messages: unknown[] = [];
  output = "";
  constructor(child: ChildProcess) {
    this.child = child;
    this.exited = new Promise(done => child.once("exit", code => done(code)));
    child.on("message", message => this.messages.push(message));
    child.stderr!.setEncoding("utf8").on("data", chunk => { this.output += chunk; });
  }
  async link(): Promise<string> {
    await until(() => this.messages.some(item => typeof item === "string") || this.child.exitCode !== null, `lien : ${this.output}`);
    const link = this.messages.find(item => typeof item === "string") as string | undefined;
    assert.ok(link, this.output);
    return link;
  }
  async message(type: string): Promise<Record<string, unknown>> {
    const find = () => this.messages.find(item => (item as { type?: string } | null)?.type === type);
    await until(() => find() || this.child.exitCode !== null, `${type} : ${this.output}`);
    assert.ok(find(), this.output);
    return find() as Record<string, unknown>;
  }
  /** Comme Electron à la fermeture de la fenêtre. */
  async close(): Promise<void> { this.child.kill("SIGTERM"); assert.equal(await this.exited, 0, this.output); }
}

export function sandbox(t: TestContext): Box {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-service-")));
  const project = join(root, "projet"), page = join(root, "page"), auth = join(root, "auth"), traces = join(root, "traces"), free = join(root, "liberer"), copying = join(root, "copie");
  for (const path of [project, page, traces]) mkdirSync(path);
  mkdirSync(auth, { mode: 0o700 });
  writeFileSync(join(page, "index.html"), "<!doctype html><html><head></head><body>Octave</body></html>");
  writeFileSync(join(root, "modele.mjs"), MODEL);
  const entry = join(root, "service.mjs"), window = join(root, "fenetre.mjs"), directory = serviceDirectory(auth);
  // Les vrais points d'entrée, sur une page jetable et avec une version que l'essai choisit.
  writeFileSync(entry, `import { runService } from ${module("service.ts")};
import { readFileSync } from "node:fs";
const installed = () => JSON.parse(readFileSync(${JSON.stringify(join(root, "version.json"))}, "utf8"));
process.exitCode = await runService({ page: ${JSON.stringify(page)}, release: installed(), installed });`);
  writeFileSync(window, `import { runWindow } from ${module("window.ts")};
process.exitCode = await runWindow(JSON.parse(process.argv[2]));`);
  writeFileSync(join(root, "version.json"), JSON.stringify({ home: root, fingerprint: "v1" }));
  const base: NodeJS.ProcessEnv = { ...process.env, HOME: root, HARNESS_AUTH_DIR: auth, PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "essai-sans-reseau",
    OPENAI_API_KEY: "", OPENCODE_API_KEY: "", OCTAVE_ENV_FILE: join(root, "absent.env"), NODE_OPTIONS: `--import=${join(root, "modele.mjs")}`,
    ESSAI_TRACES: traces, ESSAI_LIBERER: free, ESSAI_COPIE: copying };
  delete base.HARNESS_SESSION_LOG_DIR;
  const opened: ChildProcess[] = [];
  t.after(async () => {
    for (const child of opened) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    // Le PID du fichier ne prouve rien (un essai y met le sien) : seul un service qui répond est arrêté, puis tué s'il résiste.
    const info = readService(directory), answered = await serviceStatus(info).catch(() => undefined), rows = answered ? family(answered.pid) : [];
    if (info && answered) {
      await stopService(directory, info, { force: true, timeoutMs: 10_000 }).catch(() => {});
      for (const row of rows) if (alive(row.pid)) process.kill(row.pid, "SIGKILL");
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { root, project, directory, environment: base, free, copying, traces, opened,
    open({ cwd = project, env = {}, ...extra } = {}) {
      const child = fork(window, [JSON.stringify({ engine: [], entry, release: { home: root, fingerprint: "v1" }, ...extra })],
        { cwd, env: { ...base, ...env }, stdio: ["ignore", "ignore", "pipe", "ipc"], execArgv: [] });
      opened.push(child);
      return new Window(child);
    },
    engines: () => readdirSync(traces).map(file => JSON.parse(readFileSync(join(traces, file), "utf8"))) };
}

export function http(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string; policy: string }> {
  return new Promise((done, fail) => {
    const call = request(url, { method: options.method ?? "GET", headers: options.headers, agent: false }, response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () => done({ status: response.statusCode ?? 0, body, policy: String(response.headers["content-security-policy"] ?? "") }));
    });
    call.once("error", fail);
    call.end(options.body);
  });
}
export const post = (origin: string, path: string, body: unknown) => http(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Ce que fait la page : lire le moteur que le serveur lui annonce, échanger sa clé pour lui, puis suivre le moteur depuis le début de son journal. */
export async function openPage(link: string) {
  const { origin, pathname, search, hash } = new URL(link), page = await http(origin + pathname + search);
  const engine = /name="octave-moteur" content="([^"]*)"/.exec(page.body)?.[1];
  const reply = await post(origin, "/api/session", { engine, key: hash.slice("#cle=".length) });
  assert.equal(reply.status, 200, `accès de la page au moteur ${engine} : ${reply.body}`);
  const access = JSON.parse(reply.body) as { url: string; token: string; launcher: string; window: string };
  assert.ok(page.policy.includes(` ws://${new URL(access.url).host};`), "la politique de la page permet de joindre ce moteur");
  const frames: EngineMessage[] = [], socket = new WebSocket(`${access.url}?token=${access.token}`, { origin });
  // Comme les clients d'Octave : le moteur dit lui-même quand il est libre. Son journal se dit au repos dès la fin du tour, avant sa
  // sauvegarde. Les `result` rejoués avant `live` viennent de tours passés.
  let live = false, busy = false;
  socket.on("message", data => {
    const frame = JSON.parse(String(data)) as EngineMessage;
    frames.push(frame);
    if (frame.type === "hello") busy = frame.activity === "turn";
    else if (frame.type === "live") live = true;
    else if (frame.type === "result" && live) busy = false;
  });
  socket.on("error", () => { /* Moteur arrêté par l'essai. */ });
  await until(() => live, "direct");
  const texts = () => frames.flatMap(frame => frame.type === "event" ? [JSON.stringify(frame.event)] : []);
  const free = (text: string) => until(() => !busy, `moteur libre pour « ${text} »`);
  /** Attend que le moteur soit libre, envoie un message, et attend qu'il l'accepte. */
  const send = async (text: string) => {
    await free(text);
    busy = true;
    const id = crypto.randomUUID(), ack = () => frames.find(frame => frame.type === "ack" && frame.id === id);
    socket.send(JSON.stringify({ type: "send", id, text } satisfies EngineCommand));
    await until(ack, `accusé de « ${text} »`);
    assert.deepEqual(ack(), { type: "ack", id, ok: true });
  };
  return { origin, access, session: pathname.split("/")[2]!, texts, socket, send, busy: () => busy,
    /** Envoie un message et rend la réponse complète du tour. */
    async turn(text: string): Promise<string> {
      await free(text);
      const known = new Set(frames.flatMap(frame => frame.type === "result" ? [frame.turnId] : []));
      await send(text);
      const result = () => frames.find(frame => frame.type === "result" && !known.has(frame.turnId));
      await until(result, `réponse à « ${text} »`);
      return (result() as { text?: string; reason?: string }).text ?? "";
    } };
}
export const running = async (box: Box) => (await serviceStatus(readService(box.directory)))!.sessions.some(item => item.running);

/** Attend la fin d'un service, de ses moteurs et de leurs Python. */
export const gone = (rows: Row[]) => until(() => rows.every(row => !alive(row.pid)), `processus restants : ${rows.filter(row => alive(row.pid)).map(row => row.command).join("\n")}`);
export const services = (box: Box) => processes().filter(row => row.command.includes(` ${join(box.root, "service.mjs")}`));
export const release = (box: Box, fingerprint: string) => ({ home: box.root, fingerprint });
