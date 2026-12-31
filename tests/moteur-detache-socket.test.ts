import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { EngineInfo } from "../src/engine/discovery.ts";
import { UserChannel } from "../src/user-channel.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { startEngineServer } from "../src/engine/server.ts";
import { SESSION_EXCERPT_CHARS, SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 10000 };
const selector = "openai/gpt-4.1-mini";
const sinceUrl = (info: EngineInfo, since = 0) => {
  const url = new URL(info.url);
  url.searchParams.set("token", info.token);
  if (since) url.searchParams.set("since", String(since));
  return url;
};

class Client {
  readonly ws: WebSocket;
  private readonly queue: EngineMessage[] = [];
  private readonly signal = new EventEmitter();
  readonly sizes: number[] = [];
  constructor(t: TestContext, info: EngineInfo, since?: number, jsonl = false) {
    const url = sinceUrl(info, since);
    if (jsonl) url.searchParams.set("replay", "jsonl");
    this.ws = new WebSocket(url);
    this.ws.addEventListener("message", event => {
      const messages = jsonl ? String(event.data).split("\n") : [String(event.data)];
      this.sizes.push(messages.length);
      for (const message of messages) this.queue.push(JSON.parse(message) as EngineMessage);
      this.signal.emit("frame");
    });
    this.ws.addEventListener("close", () => this.signal.emit("frame"));
    t.after(() => this.ws.close());
  }
  async through(type: EngineMessage["type"], signal: AbortSignal): Promise<EngineMessage[]> {
    while (true) {
      const index = this.queue.findIndex(frame => frame.type === type);
      if (index >= 0) return this.queue.splice(0, index + 1);
      assert.notEqual(this.ws.readyState, WebSocket.CLOSED, `WebSocket fermé avant ${type}.`);
      await once(this.signal, "frame", { signal });
    }
  }
  close(): Promise<void> {
    return new Promise(resolve => {
      if (this.ws.readyState === WebSocket.CLOSED) { resolve(); return; }
      this.ws.addEventListener("close", () => resolve(), { once: true });
      this.ws.close();
    });
  }
}

function temporary(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "harness-moteur-socket-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function readInfo(path: string): EngineInfo { return JSON.parse(readFileSync(path, "utf8")) as EngineInfo; }

async function serverFixture(t: TestContext, answer?: (prompt: string) => string) {
  const root = mkdtempSync(join(tmpdir(), "harness-moteur-socket-"));
  const log = new SessionLog({ root, model: selector, mode: "chat", environment: {} });
  let server: Awaited<ReturnType<typeof startEngineServer>> | undefined;
  t.after(async () => {
    try { log.finish("finished"); }
    finally {
      try { await server?.close("Fin de l’essai."); } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
  const text = "réponse " + "x".repeat(SESSION_EXCERPT_CHARS + 10);
  const hub = new EngineHub({ closed: false, async runTurn(prompt) { log.error(prompt); return answer ? answer(prompt) : text; }, interrupt() {} }, log);
  server = await startEngineServer(hub, log);
  return { server, log, text, info: readInfo(server.path) };
}

function rejectedUpgrade(info: EngineInfo, signal: AbortSignal, options: { token?: string; origin?: string; host?: string; since?: string }) {
  const url = new URL(info.url.replace(/^ws:/, "http:"));
  if (options.token !== undefined) url.searchParams.set("token", options.token);
  if (options.since !== undefined) url.searchParams.set("since", options.since);
  return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const req = request(url, { signal, headers: { Host: options.host ?? url.host, Connection: "Upgrade", Upgrade: "websocket",
      "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...(options.origin ? { Origin: options.origin } : {}) } });
    req.on("response", response => {
      let body = "";
      response.setEncoding("utf8").on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, body }));
      response.on("error", reject);
    });
    req.on("upgrade", (_response, socket) => { socket.destroy(); reject(new Error("Une connexion interdite a été acceptée.")); });
    req.on("error", reject);
    req.end();
  });
}

test("le WebSocket rejoue le journal, passe au direct et reprend au curseur", timeout, async t => {
  const { log, server, info, text } = await serverFixture(t);
  assert.equal(server.address.address, "127.0.0.1");
  assert.equal(server.address.family, "IPv4");
  assert.equal(statSync(server.path).mode & 0o777, 0o600);
  assert.match(info.token, /^[0-9a-f]{64}$/);
  assert.equal(info.url, server.url);
  assert.equal(new URL(info.url).search, "");
  assert.equal(info.url.includes(info.token), false);
  assert.equal(info.pid, process.pid);
  log.error(`note protégée ${info.token}`);

  const first = new Client(t, info);
  const replay = await first.through("live", t.signal);
  assert.deepEqual(replay[0], { type: "hello", protocol: 1, schemaVersion: 1, sessionId: log.identity.sessionId, model: selector, activity: "idle" });
  assert.deepEqual(replay.slice(1, -1), readFileSync(log.path, "utf8").trimEnd().split("\n").map(line => ({ type: "event", event: JSON.parse(line) })));
  assert.deepEqual(replay.at(-1), { type: "live", seq: 2 });
  assert.ok(!JSON.stringify(replay).includes(info.token));
  first.ws.send(JSON.stringify({ type: "send", id: "a", text: "note directe" }));
  const direct = await first.through("result", t.signal);
  assert.deepEqual(direct[0], { type: "ack", id: "a", ok: true });
  assert.equal(direct[1]?.type === "event" && direct[1].event.seq, 3);
  assert.equal(direct[2]?.type === "result" && direct[2].ok && direct[2].text, text);
  await first.close();

  const second = new Client(t, info, 2);
  assert.deepEqual((await second.through("live", t.signal)).slice(1), [...direct.slice(1), { type: "live", seq: 3 }]);
  assert.ok(!readFileSync(log.path, "utf8").includes(info.token));
  const closure = server.close("Arrêt du moteur.");
  assert.deepEqual(await second.through("closing", t.signal), [{ type: "closing", reason: "Arrêt du moteur." }]);
  await closure;
  assert.equal(existsSync(server.path), false);
});

test("le rejeu JSONL groupe les événements après le curseur sans déplacer le résultat ni le direct", timeout, async t => {
  const { log, info } = await serverFixture(t);
  const first = new Client(t, info);
  await first.through("live", t.signal);
  const since = log.lastSeq;
  for (let i = 0; i < 130; i++) log.error(`message ${i}\nété`);
  first.ws.send(JSON.stringify({ type: "send", id: "a", text: "suite" }));
  const direct = await first.through("result", t.signal);
  await first.close();
  log.error("après le résultat");
  const grouped = new Client(t, info, since, true);
  const replay = await grouped.through("live", t.signal);
  assert.deepEqual(grouped.sizes, [1, 64, 64, 3, 1, 1, 1]);
  assert.equal(replay[0]?.type, "hello");
  const events = readFileSync(log.path, "utf8").trimEnd().split("\n").slice(since)
    .map(line => ({ type: "event", event: JSON.parse(line) }));
  assert.deepEqual(replay.slice(1), [...events.slice(0, -1), direct.at(-1), events.at(-1), { type: "live", seq: log.lastSeq }]);
  log.error("direct 1");
  log.error("direct 2");
  const live = [...await grouped.through("event", t.signal), ...await grouped.through("event", t.signal)];
  assert.deepEqual(live, readFileSync(log.path, "utf8").trimEnd().split("\n").slice(-2)
    .map(line => ({ type: "event", event: JSON.parse(line) })));
  assert.deepEqual(grouped.sizes.slice(-2), [1, 1]);
});

test("le serveur HTTP refuse les requêtes ordinaires et les upgrades non autorisés", timeout, async t => {
  const { info } = await serverFixture(t);
  const response = await fetch(info.url.replace(/^ws:/, "http:"), { signal: t.signal });
  assert.equal(response.status, 404);
  await response.text();
  for (const [options, status] of [
    [{}, 401], [{ token: "faux" }, 401], [{ token: info.token, origin: "https://ailleurs.test" }, 403],
    [{ token: info.token, host: "ailleurs.test" }, 403], [{ token: info.token, since: "-1" }, 400],
  ] as const) {
    const result = await rejectedUpgrade(info, t.signal, options);
    assert.equal(result.status, status);
    assert.ok(!result.body.includes(info.token));
    assert.ok(!result.body.includes(info.sessionId));
  }
});

test("un journal impossible à relire ferme la connexion avec sa raison", timeout, async t => {
  const { log, info } = await serverFixture(t);
  rmSync(log.path);
  const client = new Client(t, info);
  // Le serveur attend ses clients pour se fermer : en cas d'échec, celui-ci doit partir avant.
  t.signal.addEventListener("abort", () => client.ws.close());
  const [event] = await once(client.ws, "close", { signal: t.signal }) as [CloseEvent];
  assert.deepEqual([event.code, event.reason], [1011, "Could not replay the log."]);
});

async function attachLines(t: TestContext, directory: string, lines: string) {
  const home = temporary(t);
  const child = spawn(process.execPath, ["src/cli.ts", "--attach", directory], { signal: t.signal,
    env: { ...process.env, HOME: home, USERPROFILE: home, HARNESS_AUTH_DIR: join(home, "auth"), HARNESS_SESSION_LOG_DIR: dirname(directory) } });
  const exited = once(child, "close", { signal: t.signal });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdin.end(lines);
  return { exit: await exited, stdout, stderr };
}

test("--attach en flux attend le refus de la dernière réponse avant de quitter", timeout, async t => {
  const { log } = await serverFixture(t);
  const { exit, stdout, stderr } = await attachLines(t, log.directory, "/answer q1 personne\n");
  assert.deepEqual(exit, [1, null], stderr);
  assert.match(stderr, /No pending question/);
  assert.equal(stdout, "");
});

test("--attach en flux signale un tour en échec même si la ligne suivante réussit, sans pénaliser la relecture", timeout, async t => {
  const { log } = await serverFixture(t, prompt => {
    if (prompt === "erreur") throw new Error("détail privé");
    return "réponse " + prompt;
  });
  const { exit, stdout, stderr } = await attachLines(t, log.directory, "erreur\nsuite\n");
  assert.deepEqual(exit, [1, null], stderr);
  assert.match(stderr, /Request failed/);
  assert.doesNotMatch(stderr, /détail privé/);
  assert.equal(stdout, "réponse suite\n");
  const replay = await attachLines(t, log.directory, "");
  assert.deepEqual(replay.exit, [0, null], replay.stderr);
  assert.equal(replay.stdout, stdout);
});

test("--attach en flux distingue les commandes refusées des messages à envoyer", timeout, async t => {
  const { log } = await serverFixture(t);
  const { exit, stdout, stderr } = await attachLines(t, log.directory, "/answer\n/steer suite\n");
  assert.deepEqual(exit, [1, null], stderr);
  assert.match(stderr, /Usage: \/answer/);
  assert.match(stderr, /Redirected input runs sequentially/);
  assert.equal(stdout, "");
});

test("--attach affiche la réponse complète après la fin de l’entrée", timeout, async t => {
  const { log, text } = await serverFixture(t);
  const child = spawn(process.execPath, ["src/cli.ts", "--attach", log.directory], { signal: t.signal });
  const exited = once(child, "close", { signal: t.signal });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdin.end("demande\n");
  assert.deepEqual(await exited, [0, null], stderr);
  assert.equal(stdout, text + "\n");
});

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  test(`--serve sans identifiants se ferme proprement sur ${signal}`, timeout, async t => {
    const root = temporary(t);
    const child = spawn(process.execPath, ["src/cli.ts", "--serve"], {
      env: { ...process.env, PI_MODEL: selector, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
        HARNESS_AUTH_DIR: join(root, "auth"), HARNESS_SESSION_LOG_DIR: join(root, "sessions") },
    });
    const exited = once(child, "exit", { signal: t.signal });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
    let stdout = "", stderr = "";
    const ready = new Promise<string>(resolve => child.stdout.setEncoding("utf8").on("data", chunk => {
      stdout += chunk;
      const match = /Connection file: ([^\r\n]+)\n/.exec(stdout);
      if (match) resolve(match[1]!);
    }));
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    const path = await Promise.race([ready, exited.then(([exitCode]) => { throw new Error(`Démarrage du moteur échoué (${exitCode}) : ${stderr.trim()}`); })]);
    const info = readInfo(path);
    assert.match(stderr, /Access not configured/);
    assert.ok(stdout.includes(info.url));
    assert.ok(!stdout.includes(info.token) && !stderr.includes(info.token));
    const client = new Client(t, info);
    await client.through("live", t.signal);
    client.ws.send(JSON.stringify({ type: "send", id: "sans-clé", text: "essai" }));
    // Les réglages publiés après `live` peuvent précéder l'accusé.
    const ack = (await client.through("ack", t.signal)).find(frame => frame.type === "ack");
    assert.ok(ack?.type === "ack" && !ack.ok);
    assert.match(ack.reason, /\/login or in the web settings/);
    assert.equal(child.kill(signal), true);
    const frames = await client.through("closing", t.signal);
    assert.ok(frames.some(frame => frame.type === "event" && frame.event.type === "session_finished" && frame.event.data.status === "cancelled"));
    assert.deepEqual(await exited, [code, null]);
    assert.equal(existsSync(path), false);
    assert.equal(readFileSync(join(dirname(path), "events.jsonl"), "utf8").includes(info.token), false);
  });
}

test("Le client ligne transmet une réponse saisie avant la connexion", timeout, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-reponse-"));
  const log = new SessionLog({ root, model: selector, mode: "chat", environment: {} });
  const user = new UserChannel();
  const hub = new EngineHub({ closed: false, user, interrupt() { user.clear(); }, async runTurn() {
    const id = user.handle({ type: "user.ask", text: "Choix ?", options: [] }, t.signal);
    const value = await user.handle({ type: "user.wait", id }, t.signal);
    user.clear();
    return value === "réponse libre" ? "reçu" : "erreur";
  } }, log);
  const server = await startEngineServer(hub, log);
  t.after(async () => {
    try { user.clear(); await server.close("fin"); log.finish("finished"); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  const first = new Client(t, readInfo(server.path));
  await first.through("live", t.signal);
  first.ws.send(JSON.stringify({ type: "send", id: "1", text: "démarrer" }));
  await first.through("user", t.signal);
  // La mauvaise réponse rend la main même si le tour attend toujours la bonne. Il ne doit pas être interrompu.
  const steering = await attachLines(t, log.directory, "/steer suite\n");
  assert.deepEqual(steering.exit, [1, null], steering.stderr);
  assert.match(steering.stderr, /Redirected input runs sequentially/);
  const refused = await attachLines(t, log.directory, "/answer q2 erreur\n");
  assert.deepEqual(refused.exit, [1, null], refused.stderr);
  assert.match(refused.stderr, /Unknown or expired question/);
  assert.equal(refused.stdout, "");
  const accepted = await attachLines(t, log.directory, "/answer q1 réponse libre\n");
  assert.deepEqual(accepted.exit, [0, null], accepted.stderr);
  assert.equal(accepted.stdout, "reçu\n");
});
