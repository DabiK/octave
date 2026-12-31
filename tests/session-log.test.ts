import assert from "node:assert/strict";
import childProcess, { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SESSION_EXCERPT_CHARS, SESSION_STALE_MS, SessionLog, inspectSession, listSessions } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";
import { environmentSecrets } from "../src/secrets.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-only-not-a-credential" });
const modelName = "openai/gpt-4.1-mini";
function reply(model: Model<Api>, content: AssistantMessage["content"], stopReason: "toolUse" | "stop" | "error" = "stop") {
  const message: AssistantMessage = { role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    ...(stopReason === "error" ? { errorMessage: "provider-private-raw" } : {}) };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    if (stopReason === "error") stream.push({ type: "error", reason: "error", error: message });
    else stream.push({ type: "done", reason: stopReason, message });
    stream.end();
  });
  return stream;
}
function cell(model: Model<Api>, code: string, id: string) {
  return reply(model, [{ type: "toolCall", id, name: "python_repl", arguments: { code } }], "toolUse");
}
function directory() { return mkdtempSync(join(tmpdir(), "harness-session-log-")); }

test("journal : configuration modèle/effort actualisée, identité initiale conservée", async t => {
  const root = directory(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = new SessionLog({ root, mode: "chat", model: modelName });
  log.onTrace({ type: "agent_created", agentId: "main", sessionId: "fixture", model: modelName });
  log.onTrace({ type: "agent_configured", agentId: "main", model: "openai/o3", requestedThinkingLevel: "low",
    effectiveThinkingLevel: "low", supportedThinkingLevels: ["low", "medium", "high"], thinkingLimitation: null });
  log.finish("finished");
  const inspection = await inspectSession(root, log.identity.sessionId);
  assert.equal(inspection.identity.model, modelName);
  const current = inspection.workers.main;
  assert.equal(current?.model, "openai/o3"); assert.equal(current?.requestedThinkingLevel, "low");
});

test("la fenêtre du modèle est journalisée avec sa configuration", { timeout: 20000 }, async t => {
  const root = directory();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const model = "openai/gpt-6.2-sol";
  const log = new SessionLog({ root, mode: "one-shot", model });
  const stream: StreamFn = current => reply(current, [{ type: "text", text: "Terminé." }]);
  try {
    const session = await AgentSession.start({ ...catalog, stream }, model, undefined, { onAgent: log.onAgent, onTrace: log.onTrace });
    try {
      session.configure({ effort: "low" });
      assert.equal(await session.run("demande"), "Terminé.");
    } finally { await session.close(); }
  } finally { log.finish("finished"); }
  const { events } = await inspectSession(root, log.identity.sessionId, { tail: 100 });
  const configured = events.find(e => e.type === "agent_configured" && e.agentId === "main");
  assert.equal(configured?.data.contextWindow, 272000);
});

function cli(args: string[], root: string) {
  return spawnSync(process.execPath, ["src/cli.ts", ...args], { encoding: "utf8", timeout: 5000,
    env: { ...process.env, HARNESS_AUTH_DIR: root, HARNESS_SESSION_LOG_DIR: root, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "" } });
}

test("journal Pi/Python réel : lecture concurrente depuis un autre processus, workers et deux tours reliés", { timeout: 15000 }, async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "chat", model: modelName });
  let mainId: string | undefined, turn = 0;
  const subscriptions = new Map<string, number>();
  let release!: () => void, ready!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { ready = resolve; });
  const stream: StreamFn = (model, context, options) => {
    if (options?.sessionId !== mainId) {
      const answer = createAssistantMessageEventStream();
      void gate.then(async () => {
        for await (const event of cell(model, "await task.finish(dict(status='done', artifact='livré', checks=['relu'], remaining=[]))", "child-result")) answer.push(event);
        answer.end();
      });
      ready();
      return answer;
    }
    if (context.messages.filter(m => m.role === "user").length === 2) {
      return reply(model, [{ type: "thinking", thinking: "private-thought", thinkingSignature: "private-signature" }, { type: "text", text: "réponse publique suivante" }]);
    }
    if (++turn === 1) return cell(model, "a = await task.spawn('objectif alpha exact', name='alpha')\nb = await task.spawn('objectif beta exact', name='beta')\nrows = await task.wait([a,b], timeout=10)\nprint('collecte visible')", "main-children");
    return reply(model, [{ type: "text", text: "première réponse publique" }]);
  };
  const session = await AgentSession.start({ ...catalog, stream }, modelName, undefined, { onTrace: log.onTrace,
    onAgent(agent, id) {
      const subscribe = agent.subscribe.bind(agent);
      agent.subscribe = listener => {
        subscriptions.set(id, (subscriptions.get(id) ?? 0) + 1);
        const unsubscribe = subscribe(listener);
        return () => { subscriptions.set(id, subscriptions.get(id)! - 1); unsubscribe(); };
      };
      log.onAgent(agent, id);
      if (id === "main") mainId = agent.sessionId;
    } });
  try {
    const running = session.runTurn("premier message exact");
    await started;
    const inspected = cli(["--session", log.identity.sessionId, "--worker", "alpha", "--tail", "100"], root);
    assert.ifError(inspected.error);
    assert.equal(inspected.status, 0, inspected.stderr);
    const snapshot = JSON.parse(inspected.stdout);
    assert.equal(snapshot.status, "active");
    assert.equal(snapshot.workers["child:1"].name, "alpha");
    assert.equal(snapshot.workers["child:1"].objective.text, "objectif alpha exact");
    assert.equal(snapshot.workers["child:1"].model, modelName);
    assert.match(snapshot.workers["child:1"].status, /calling_model|starting|ready/);
    assert.ok(!snapshot.events.some((event: { type: string }) => event.type === "agent_settled"));
    release();
    assert.equal(await running, "première réponse publique");
    assert.equal(subscriptions.get("child:1"), 0);
    assert.equal(subscriptions.get("child:2"), 0);
    assert.equal(subscriptions.get("main"), 1);
    assert.equal(await session.runTurn("second message exact"), "réponse publique suivante");
    const idle = await inspectSession(root, log.identity.sessionId, { tail: 1000 });
    assert.equal(idle.status, "active");
    assert.equal(idle.activity, "idle");
    const users = idle.events.filter(e => e.type === "user_message" && e.agentId === "main");
    assert.deepEqual(users.map(e => (e.data.excerpt as { text: string }).text), ["premier message exact", "second message exact"]);
    assert.equal(new Set(users.map(e => e.turnId)).size, 2);
    for (const id of ["child:1", "child:2"]) { assert.equal(idle.workers[id]!.status, "done"); assert.equal(idle.workers[id]!.resultStatus, "done"); }
    const childEvents = idle.events.filter(e => e.agentId === "child:1");
    assert.ok(childEvents.length > 3 && childEvents.every(e => e.turnId === users[0]!.turnId));
    assert.ok(idle.events.some(e => e.type === "task_finished"));
    assert.ok(idle.events.some(e => e.type === "python_activity" && e.data.channel === "stdout" && Number(e.data.receivedChars) > 0));
    assert.deepEqual(idle.events.map(e => e.seq), idle.events.map((_, i) => i + 1));
    await session.close();
    log.finish("finished");
    assert.equal(subscriptions.get("main"), 0);
    const done = await inspectSession(root, log.identity.sessionId, { tail: 1 });
    assert.equal(done.status, "finished");
    assert.equal(done.events[0]!.type, "session_finished");
    const raw = readFileSync(log.path, "utf8");
    assert.doesNotMatch(raw, /private-thought|private-signature|model_payload|systemPrompt|host_request/);
    assert.equal(statSync(log.path).mode & 0o777, 0o600);
    assert.equal(statSync(log.directory).mode & 0o777, 0o700);
  } finally { release(); await session.close(); log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("échec d’un worker : étape, cause masquée et bornée, durées de démarrage du kernel", () => {
  const root = directory();
  const secret = "jeton-privé-42";
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: { CUSTOM_KEY: secret } });
  try {
    log.onTrace({ type: "kernel_started", agentId: "child:2", sandbox: "gondolin", launchMs: 41, readyMs: 1890, extra: secret });
    log.onTrace({ type: "agent_settled", agentId: "child:1", durationMs: 5140, status: "error", resultStatus: null,
      error: "Python de l’enfant indisponible.", phase: "kernel",
      cause: { name: "PythonStartError", code: "ENOENT", stage: "ready", elapsedMs: 5000, stderrChars: 12,
        message: `pas prêt ${secret}`, stack: `Error: pas prêt\n    at start (python-runtime.ts:151)\n${"x".repeat(SESSION_EXCERPT_CHARS)}` } });
    log.onTrace({ type: "agent_settled", agentId: "child:3", durationMs: 5, status: "error", phase: "inconnue", cause: "texte libre" });
    log.finish("finished");
    const raw = readFileSync(log.path, "utf8");
    const events = raw.trim().split("\n").map(line => JSON.parse(line));
    const data = (type: string, agentId: string) => events.find(e => e.type === type && e.agentId === agentId)?.data;
    assert.deepEqual(data("kernel_started", "child:2"), { sandbox: "gondolin", launchMs: 41, readyMs: 1890 });
    const failed = data("agent_settled", "child:1");
    assert.equal(failed.phase, "kernel");
    assert.deepEqual({ ...failed.cause, message: undefined, stack: undefined },
      { name: "PythonStartError", code: "ENOENT", stage: "ready", elapsedMs: 5000, stderrChars: 12, message: undefined, stack: undefined });
    assert.match(failed.cause.message.text, /^pas prêt /);
    assert.equal(failed.cause.stack.truncated, true);
    assert.equal(failed.cause.stack.text.length, SESSION_EXCERPT_CHARS);
    const unknown = data("agent_settled", "child:3");
    assert.equal(unknown.phase, undefined, "une étape hors liste n’est pas recopiée");
    assert.equal(unknown.cause, undefined, "une cause qui n’est pas un objet est ignorée");
    assert.doesNotMatch(raw, /jeton-privé-42/);
  } finally { log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("extraits bornés, redaction avant découpe et sérialisation, protocole et signatures omis", () => {
  const root = directory();
  const secret = 'secret-avec-"quote\\et\nnewline';
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: { CUSTOM_KEY: secret } });
  try {
    log.onTrace({ type: "child_admitted", agentId: "child:1", parentAgentId: "main", name: "safe", model: modelName,
      objective: "x".repeat(SESSION_EXCERPT_CHARS - 3) + secret + "tail" });
    log.onTrace({ type: "task_finished", agentId: "child:1", result: { status: "done", artifact: { text: secret,
      thinking: "hidden-thought", signature: "hidden-signature", api_key: "unknown-key-value" }, checks: [], remaining: [] } });
    for (const fragment of [secret.slice(0, 7), secret.slice(7)]) {
      log.onTrace({ type: "runtime_event", agentId: "child:1", event: { event: "stdout", id: "cell-1", text: fragment } });
    }
    log.onTrace({ type: "model_payload", payload: { secret: "RAW-PROTOCOL-MUST-NOT-BE-PRESENT" } });
    log.onTrace({ type: "runtime_event", agentId: "child:1", event: { event: "host_request", data: { private: "RAW-HOST-REQUEST" } } });
    log.finish("finished");
    const raw = readFileSync(log.path, "utf8");
    const events = raw.trim().split("\n").map(line => JSON.parse(line));
    const objective = events.find(e => e.type === "worker_created").data.objective;
    assert.equal(objective.text.length, SESSION_EXCERPT_CHARS);
    assert.equal(objective.truncated, true);
    assert.doesNotMatch(raw, /secret-avec|quote|hidden-thought|hidden-signature|unknown-key-value|RAW-PROTOCOL|RAW-HOST/);
    assert.match(raw, /REDACTED/);
    assert.ok(!raw.includes(secret.slice(0, 7)) && !raw.includes(secret.slice(7)));
    assert.equal(events.filter(e => e.type === "python_activity").length, 2);
    assert.ok(events.every(e => e.sessionId === log.identity.sessionId));
  } finally { log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("un réglage vrai ou faux n'est pas un secret, même sous un nom qui y ressemble", () => {
  assert.deepEqual(environmentSecrets({ TOKENIZERS_PARALLELISM: "false", USE_TOKEN_CACHE: " True ", OPENAI_KEY: "abcd", NUMERIC_PASSWORD: "1234", OTHER_SECRET: "falsehood" }),
    ["abcd", "abcd", "1234", "1234", "falsehood", "falsehood"]);
});

test("présence honnête : heartbeat périmé, PID réutilisé/disparu, footer absent et ligne partielle", async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "chat", model: modelName });
  try {
    assert.equal((await inspectSession(root, log.identity.sessionId, { now: Date.now() + SESSION_STALE_MS + 1000 })).status, "stale");
    const metadata = join(log.directory, "session.json");
    writeFileSync(metadata, JSON.stringify({ ...log.identity, processStarted: "another-process-start", processStartedUtc: "another-process-start" }));
    assert.equal((await inspectSession(root, log.identity.sessionId)).status, "crashed");
    writeFileSync(metadata, JSON.stringify({ ...log.identity, pid: 2147483647 }));
    assert.equal((await inspectSession(root, log.identity.sessionId)).status, "crashed");
    writeFileSync(metadata, JSON.stringify(log.identity));
    appendFileSync(log.path, '{"partial":');
    const partial = await inspectSession(root, log.identity.sessionId);
    assert.equal(partial.incompleteTail, true);
    assert.equal(partial.status, "stale");
  } finally { log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("lister les sessions ne lance ps que pour une session ouverte au PID vivant", async t => {
  const root = directory();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [finished, gone, open] = [1, 2, 3].map(() => new SessionLog({ root, mode: "chat", model: modelName, environment: {} }));
  finished!.finish("finished");
  writeFileSync(join(gone!.directory, "session.json"), JSON.stringify({ ...gone!.identity, pid: 2147483647 }));
  const probe = t.mock.method(childProcess, "execFileSync");
  syncBuiltinESMExports();
  try {
    const status = Object.fromEntries((await listSessions(root)).map(session => [session.identity.sessionId, session.status]));
    assert.deepEqual([finished, gone, open].map(log => status[log!.identity.sessionId]), ["finished", "crashed", "active"]);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); gone!.finish("finished"); open!.finish("finished"); }
  assert.equal(probe.mock.callCount(), 1);
});

test("erreur fournisseur réelle Pi : pas de diagnostic brut, fin erreur après nettoyage", async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "one-shot", model: modelName });
  const session = await AgentSession.start({ ...catalog, stream: model => reply(model, [], "error") }, modelName, undefined,
    { onTrace: log.onTrace, onAgent: log.onAgent });
  try {
    await assert.rejects(session.run("échec contrôlé"), /Provider error/);
    log.error("Échec du fournisseur.");
    log.finish("error");
    const snapshot = await inspectSession(root, log.identity.sessionId, { tail: 100 });
    assert.equal(snapshot.status, "error");
    assert.equal(snapshot.workers.main!.status, "error");
    assert.ok(snapshot.events.some(e => e.type === "session_error"));
    assert.doesNotMatch(readFileSync(log.path, "utf8"), /provider-private-raw/);
    assert.throws(() => process.kill(session.runtime.process.pid!, 0), { code: "ESRCH" });
  } finally { await session.close(); log.finish("error"); rmSync(root, { recursive: true, force: true }); }
});

test("inspection CLI sans clé : découverte, tail, worker inconnu, identifiant invalide, racine privée", async () => {
  const root = directory();
  try {
    assert.match(cli(["--sessions"], root).stdout, /No sessions/);
    const log = new SessionLog({ root, mode: "chat", model: modelName });
    log.finish("finished");
    const listing = cli(["--sessions"], root);
    assert.equal(listing.status, 0, listing.stderr);
    assert.match(listing.stdout, new RegExp(log.identity.sessionId));
    assert.match(listing.stdout, /finished/);
    for (const args of [["--session", "../escape"], ["--session", log.identity.sessionId, "--worker", "unknown"], ["--session", log.identity.sessionId, "--tail", "1001"]]) {
      const result = cli(args, root);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
    }
    assert.equal((await listSessions(root)).length, 1);
    assert.equal(cli(["--session", log.identity.sessionId, "--tail", "0"], root).status, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("CLI --chat ferme les journaux au repos et /new crée deux identités sans fournisseur", () => {
  const root = directory(), auth = directory();
  try {
    const result = spawnSync(process.execPath, ["src/cli.ts", "--chat"], { encoding: "utf8", input: "/new\n/exit\n", timeout: 8000,
      env: { ...process.env, HARNESS_AUTH_DIR: auth, HARNESS_SESSION_LOG_DIR: root, PI_MODEL: modelName, OPENAI_API_KEY: "test-no-network" } });
    assert.equal(result.status, 0, result.stderr);
    const ids = readdirSync(root);
    assert.equal(ids.length, 2, result.stdout);
    for (const id of ids) {
      const events = readFileSync(join(root, id, "events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
      assert.equal(events.at(-1).type, "session_finished");
      assert.equal(events.at(-1).data.status, "finished");
      assert.ok(!events.some(e => e.type === "model_started"));
    }
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(auth, { recursive: true, force: true }); }
});

// Native transport is intercepted before SDK initialization; provider cannot be reached.
test("one-shot CLI garde stdout exact et persiste le message et sa réponse", () => {
  const root = directory();
  const fixture = join(root, "fetch.mjs");
  writeFileSync(fixture, `globalThis.fetch = async () => new Response('data: '+JSON.stringify({id:'offline',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content:'réponse exacte'},finish_reason:null}]})+'\\n\\ndata: '+JSON.stringify({id:'offline',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\\n\\ndata: [DONE]\\n\\n', {headers:{'content-type':'text/event-stream'}});`);
  const logs = join(root, "logs");
  try {
    const result = spawnSync(process.execPath, ["--import", fixture, resolve("src/cli.ts"), "message exact"], { encoding: "utf8", timeout: 5000,
      env: { ...process.env, HARNESS_AUTH_DIR: root, HARNESS_SESSION_LOG_DIR: logs, PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "test-no-network" } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "réponse exacte\n");
    const [id] = readdirSync(logs);
    const events = readFileSync(join(logs, id!, "events.jsonl"), "utf8");
    assert.match(events, /message exact/);
    assert.match(events, /réponse exacte/);
    assert.match(events, /session_finished/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("annulation CLI pendant un appel intercepté : footer cancelled après fermeture Python", { timeout: 10000 }, async () => {
  const root = directory();
  const fixture = join(root, "fetch.mjs"), logs = join(root, "logs");
  writeFileSync(fixture, `globalThis.fetch = async (_url, options) => {
    process.stderr.write('OFFLINE-READY\\n');
    return new Promise((_resolve,reject) => options.signal.addEventListener('abort', () => reject(new Error('offline abort')), {once:true}));
  };`);
  const child = spawn(process.execPath, ["--import", fixture, "src/cli.ts", "--chat"], { stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, HARNESS_AUTH_DIR: root, HARNESS_SESSION_LOG_DIR: logs, PI_MODEL: "opencode-go/deepseek-v4.1-flash", OPENCODE_GO_API_KEY: "test-no-network" } });
  const exit = once(child, "close");
  const watchdog = setTimeout(() => child.kill("SIGKILL"), 6000);
  try {
    let stderr = "";
    const ready = new Promise<void>(resolve => child.stderr.on("data", chunk => { stderr += String(chunk); if (stderr.includes("OFFLINE-READY")) resolve(); }));
    child.stdout.resume();
    child.stdin.write("travail annulable\n");
    await Promise.race([ready, exit.then(() => { throw new Error(`premature exit: ${stderr}`); })]);
    const [id] = readdirSync(logs);
    assert.equal((await inspectSession(logs, id!)).status, "active");
    child.kill("SIGTERM");
    assert.deepEqual(await exit, [143, null]);
    const snapshot = await inspectSession(logs, id!, { tail: 100 });
    assert.equal(snapshot.status, "cancelled");
    assert.ok(snapshot.events.some(e => e.type === "session_cancelled"));
    assert.equal(snapshot.events.at(-1)!.type, "session_finished");
    assert.equal(snapshot.workers.main!.status, "cancelled");
  } finally { clearTimeout(watchdog); child.kill("SIGKILL"); rmSync(root, { recursive: true, force: true }); }
});

test("panne d'écriture : observateur ne lance pas, fermeture échoue et inspecteur signale log_error", async () => {
  const root = directory();
  const moduleUrl = new URL("../src/session-log.ts", import.meta.url).href;
  const script = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const {SessionLog} = await import(${JSON.stringify(moduleUrl)});
    const log = new SessionLog({root:process.argv[1],mode:'chat',model:'test/model'});
    const original = fs.writeSync; fs.writeSync = () => { throw new Error('injected disk failure'); }; syncBuiltinESMExports();
    log.onTrace({type:'child_admitted',agentId:'child:1',name:'test',model:'test/model',objective:'exact'});
    fs.writeSync = original; syncBuiltinESMExports();
    let failed = false; try {log.finish('finished');} catch { failed = true; }
    if (!failed) process.exitCode = 7;`;
  try {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, root], { encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const [id] = readdirSync(root);
    const snapshot = await inspectSession(root, id!);
    assert.equal(snapshot.status, "log_error");
    assert.equal(snapshot.loggingError, true);
    assert.ok(!snapshot.events.some(e => e.type === "session_finished"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/** Journal dont les écritures de `presence.json` échouent sur commande, fichier déjà créé comme sur un disque plein. */
function fullDisk(t: TestContext) {
  const root = directory(), write = fs.writeFileSync;
  let full = false;
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: Date.now() });
  t.mock.method(fs, "writeFileSync", (path: fs.PathOrFileDescriptor, data: string, options: fs.WriteFileOptions) => {
    write(path, full && String(path).includes("presence-") ? "" : data, options);
    if (full && String(path).includes("presence-")) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }); });
  return { root, fill: (value: boolean) => { full = value; }, beat: () => t.mock.timers.tick(2000) };
}

test("la présence au repos espace les écritures sans retarder une activité ni la reprise après erreur", async t => {
  const { root, fill, beat } = fullDisk(t);
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: {} });
  const presence = () => JSON.parse(readFileSync(join(log.directory, "presence.json"), "utf8"));
  const age = () => Date.now() - Date.parse(presence().at);
  try {
    log.onTrace({ type: "turn_settled", agentId: "main", reusable: true, durationMs: 1 });
    assert.equal(presence().activity, "idle");
    beat(); assert.equal(age(), 2000);
    beat(); assert.equal(age(), 0);
    fill(true);
    beat(); beat();
    assert.equal(age(), 4000);
    assert.equal((await inspectSession(root, log.identity.sessionId)).status, "active");
    fill(false);
    beat(); assert.equal(age(), 0, "réessai après deux secondes");
    beat(); log.setSideBusy(true);
    assert.equal(presence().activity, "running");
    assert.equal(age(), 0);
    beat(); assert.equal(age(), 0, "rythme normal pendant le travail");
    log.setSideBusy(false);
    assert.equal(presence().activity, "idle");
    beat(); assert.equal(age(), 2000);
  } finally { fill(false); log.finish("finished"); }
  beat(); beat();
  assert.equal(presence().status, "finished");
  assert.equal(age(), 4000);
});

test("un battement de présence raté ne coupe ni le journal ni ses abonnés", async t => {
  const { root, fill, beat } = fullDisk(t);
  let failures = 0;
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: {}, onFailure: () => failures++ });
  const seen: string[] = [];
  log.subscribe(event => seen.push(event.type));
  const presence = () => readFileSync(join(log.directory, "presence.json"), "utf8");
  const before = presence();
  fill(true);
  beat(); beat();
  assert.equal(presence(), before);
  fill(false);
  log.onTrace({ type: "turn_settled", agentId: "main", reusable: true, durationMs: 1 });
  assert.equal(JSON.parse(presence()).activity, "idle");
  log.finish("finished");
  assert.equal(failures, 0);
  assert.deepEqual(seen, ["turn_settled", "session_finished"]);
  assert.deepEqual(readdirSync(log.directory).sort(), ["events.jsonl", "presence.json", "session.json"]);
  const inspected = await inspectSession(root, log.identity.sessionId);
  assert.equal(inspected.status, "finished");
  assert.deepEqual(inspected.events.map(event => event.type), ["session_started", "turn_settled", "session_finished"]);
});

test("la première et la dernière présence restent obligatoires", t => {
  const { root, fill } = fullDisk(t);
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: {} });
  fill(true);
  assert.throws(() => log.finish("finished"), /Incomplete session log/);
  assert.throws(() => new SessionLog({ root, mode: "chat", model: modelName, environment: {} }), /Could not initialize the session log/);
});

test("écriture courte du journal : la suite de la ligne est écrite, sans événement perdu ni coupé", t => {
  const root = directory(), write = fs.writeSync;
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: {} });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  t.mock.method(fs, "writeSync", (fd: number, buffer: Buffer, offset: number, length: number) => write(fd, buffer, offset, Math.min(length, 50)));
  syncBuiltinESMExports();
  try { for (const text of ["première panne", "é".repeat(100)]) log.error(text); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  const events = readFileSync(log.path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as SessionEvent);
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3]);
  assert.deepEqual(events.slice(1).map(event => (event.data.error as { text: string }).text), ["première panne", "é".repeat(100)]);
});

test("sortie Python détachée : le tour d'origine reste exact après le message suivant", { timeout: 10000 }, async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "chat", model: modelName });
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream: model => {
    calls++;
    if (calls === 1) return cell(model, "import asyncio\nrelease = asyncio.Event()\nasync def later():\n    await release.wait()\n    print('from-old-cell')\nbackground = asyncio.create_task(later())", "old-tool");
    if (calls === 3) return cell(model, "release.set()\nawait background", "new-tool");
    return reply(model, [{ type: "text", text: "terminé" }]);
  } }, modelName, undefined, { onTrace: log.onTrace, onAgent: log.onAgent });
  try {
    await session.runTurn("tour un");
    await session.runTurn("tour deux");
    await session.close();
    log.finish("finished");
    const snapshot = await inspectSession(root, log.identity.sessionId, { tail: 1000 });
    const users = snapshot.events.filter(e => e.type === "user_message");
    const oldCell = snapshot.events.find(e => e.type === "cell_started" && e.data.toolCallId === "old-tool")!;
    const delayed = snapshot.events.find(e => e.type === "python_activity" && e.seq > users[1]!.seq && e.data.cellId === oldCell.data.cellId)!;
    assert.ok(delayed);
    assert.equal(delayed.turnId, users[0]!.turnId);
    assert.notEqual(delayed.turnId, users[1]!.turnId);
    assert.equal(delayed.data.toolCallId, "old-tool");
    assert.ok(!readFileSync(log.path, "utf8").includes('"channel":"stdout","excerpt"'));
  } finally { await session.close(); log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("journal : usage relié à son appel, fork/spawn, droits, repères et commits partagés sans valeurs", async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: { CUSTOM_KEY: "EspaceSecret42" } });
  const listeners = new Map<string, (event: unknown) => void>();
  const attach = (id: string) => log.onAgent({ subscribe: (listener: (event: unknown) => void) => { listeners.set(id, listener); return () => listeners.delete(id); } } as unknown as Parameters<SessionLog["onAgent"]>[0], id);
  const respond = (id: string, usage?: unknown) => listeners.get(id)!({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "réponse" }], stopReason: "stop", ...(usage ? { usage } : {}) } });
  const usage = (input: number, totalFromProvider?: boolean, reasoning?: number) => ({ input, output: 300, cacheRead: 800, cacheWrite: 40, ...(reasoning === undefined ? {} : { reasoning }),
    totalTokens: input + 1140, cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 0.5, ...(totalFromProvider === undefined ? {} : { totalFromProvider }) } });
  try {
    attach("main"); attach("child:1");
    log.onTrace({ type: "model_input", agentId: "main", callId: "s:1", purpose: "agent", context: { messages: ["CONTEXTE-PRIVE"] } });
    respond("main", usage(1200, true, 120));
    log.onTrace({ type: "model_input", agentId: "main", callId: "s:2", purpose: "compaction" });
    respond("main", usage(500));
    respond("main", { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
    respond("main");
    log.onTrace({ type: "child_admitted", agentId: "child:1", parentAgentId: "main", depth: 2, name: "ajout", model: modelName, objective: "ajouter",
      access: { notes: "append", rogue: { value: "VALEUR-HORS-DROIT" } } });
    log.onTrace({ type: "child_admitted", agentId: "child:2", parentAgentId: "main", depth: 1, name: "branche", kind: "fork", base: "base", model: modelName, objective: "explorer", access: { EspaceSecret42: "read" } });
    log.onTrace({ type: "checkpoint_created", agentId: "main", name: "base", messages: 7, skipped: ["lock"] });
    log.onTrace({ type: "shared_commit", agentId: "child:1", transaction: "tx-1", sequence: 1, spaces: ["notes"], versions: { notes: 2 }, values: { notes: ["VALEUR-PARTAGEE"] } });
    log.onTrace({ type: "shared_commit", agentId: "main", transaction: "tx-2", sequence: 2, spaces: ["EspaceSecret42"], versions: { EspaceSecret42: 1 } });
    log.onTrace({ type: "model_input", agentId: "child:1", callId: "c:1", purpose: "agent" });
    respond("child:1", usage(10, false));
    log.onTrace({ type: "agent_settled", agentId: "child:1", durationMs: 5, status: "done", resultStatus: "done" });
    log.finish("finished");
    const raw = readFileSync(log.path, "utf8");
    const events = raw.trim().split("\n").map(line => JSON.parse(line));
    const of = (type: string, agentId?: string) => events.filter(e => e.type === type && (!agentId || e.agentId === agentId)).map(e => e.data);
    assert.deepEqual(of("model_started", "main"), [{ callId: "s:1", purpose: "agent" }, { callId: "s:2", purpose: "compaction" }]);
    const answers = of("assistant_message", "main");
    assert.deepEqual(answers.map(a => a.callId), ["s:1", undefined, undefined, undefined]);
    assert.deepEqual(answers[0].usage, { input: 1200, output: 300, cacheRead: 800, cacheWrite: 40, reasoning: 120, totalTokens: 2340, cost: { total: 0.5, totalFromProvider: true } });
    assert.deepEqual(answers[1].usage, { input: 500, output: 300, cacheRead: 800, cacheWrite: 40, totalTokens: 1640, cost: { total: 0.5, totalFromProvider: false } });
    assert.equal(answers[2].usage.totalTokens, 0);
    assert.ok(!("usage" in answers[3]));
    assert.deepEqual(of("assistant_message", "child:1").map(a => [a.callId, a.usage.input]), [["c:1", 10]]);
    const [spawned, forked] = of("worker_created");
    assert.deepEqual([spawned.kind, spawned.depth, spawned.access, "base" in spawned], ["spawn", 2, { notes: "append" }, false]);
    assert.deepEqual([forked.kind, forked.depth, forked.base, forked.access], ["fork", 1, "base", { "[REDACTED]": "read" }]);
    assert.deepEqual(of("checkpoint_created", "main"), [{ name: "base", messages: 7, skipped: ["lock"] }]);
    assert.deepEqual(of("shared_commit", "child:1"), [{ transaction: "tx-1", sequence: 1, spaces: ["notes"], versions: { notes: 2 } }]);
    assert.deepEqual(of("shared_commit", "main"), [{ transaction: "tx-2", sequence: 2, spaces: ["[REDACTED]"], versions: { "[REDACTED]": 1 } }]);
    assert.doesNotMatch(raw, /VALEUR-PARTAGEE|VALEUR-HORS-DROIT|CONTEXTE-PRIVE|EspaceSecret42/);
    const inspection = await inspectSession(root, log.identity.sessionId);
    assert.deepEqual(inspection.workers.main!.usage, { responses: 3, input: 1700, output: 600, cacheRead: 1600, cacheWrite: 80, reasoning: 120, totalTokens: 3980, cost: { total: 1, totalFromProvider: false } });
    assert.deepEqual([inspection.workers["child:1"]!.kind, inspection.workers["child:1"]!.access, (inspection.workers["child:1"]!.usage as { responses: number }).responses], ["spawn", { notes: "append" }, 1]);
    assert.deepEqual([inspection.workers["child:2"]!.kind, inspection.workers["child:2"]!.base, inspection.workers["child:2"]!.depth], ["fork", "base", 1]);
  } finally { log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("journal moteur réel : repère, fork et spawn avec droits, commits partagés et usage de chaque appel", { timeout: 30000 }, async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "chat", model: modelName });
  const usage = { input: 100, output: 20, cacheRead: 300, cacheWrite: 7, reasoning: 5, totalTokens: 427, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 } };
  const finish = (artifact: string) => `await task.finish(dict(status='done', artifact='${artifact}', checks=[], remaining=[]))`;
  const code: Record<string, string> = {
    demande: `async with shared('notes') as env:
    env.notes = [''.join(['valeur', '-', 'cachee'])]
cp = await task.checkpoint('base')
branche = await task.wait(await task.fork('branche', at=cp, name='branche', access={'notes': 'read'}))
assert branche.status == 'done', branche
ajout = await task.run('ajout', name='ajout', access={'notes': 'append'})
assert ajout.status == 'done', ajout
${finish("ok")}`,
    branche: `async with shared('notes') as env:
    assert len(env.notes) == 1
${finish("lu")}`,
    ajout: `async with shared('notes') as env:
    env.notes.append('deux')
${finish("ajouté")}`,
  };
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const user = context.messages.findLast(m => m.role === "user");
    const objective = typeof user?.content === "string" ? user.content : (user?.content ?? []).map(block => block.type === "text" ? block.text : "").join("");
    const message: AssistantMessage = { role: "assistant", content: [{ type: "toolCall", id: `cell-${objective}`, name: "python_repl", arguments: { code: code[objective] ?? "raise AssertionError('objectif inattendu')" } }],
      stopReason: "toolUse", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), usage: structuredClone(usage) };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => { stream.push({ type: "done", reason: "toolUse", message }); stream.end(); });
    return stream;
  } }, modelName, undefined, { onTrace: log.onTrace, onAgent: log.onAgent });
  try {
    assert.equal(JSON.parse(await session.runTurn("demande")).artifact, "ok");
    await session.close();
    log.finish("finished");
    const raw = readFileSync(log.path, "utf8");
    const events = raw.trim().split("\n").map(line => JSON.parse(line));
    const created = events.filter(e => e.type === "worker_created");
    assert.deepEqual(created.map(e => [e.agentId, e.data.name, e.data.kind, e.data.base, e.data.depth, e.data.access]),
      [["child:1", "branche", "fork", "base", 1, { notes: "read" }], ["child:2", "ajout", "spawn", undefined, 1, { notes: "append" }]]);
    const [checkpoint] = events.filter(e => e.type === "checkpoint_created");
    assert.equal(checkpoint.agentId, "main");
    assert.equal(checkpoint.data.name, "base");
    assert.ok(Number.isSafeInteger(checkpoint.data.messages) && checkpoint.data.messages > 0);
    assert.ok(checkpoint.data.skipped.every((name: unknown) => typeof name === "string"));
    assert.deepEqual(events.filter(e => e.type === "shared_commit").map(e => [e.agentId, e.data.sequence, e.data.spaces, e.data.versions]),
      [["main", 1, ["notes"], { notes: 1 }], ["child:2", 2, ["notes"], { notes: 2 }]]);
    assert.ok(events.filter(e => e.type === "shared_commit").every(e => typeof e.data.transaction === "string"));
    const answers = events.filter(e => e.type === "assistant_message");
    assert.deepEqual(answers.map(e => e.agentId).sort(), ["child:1", "child:2", "main"]);
    for (const answer of answers) {
      assert.deepEqual(answer.data.usage, { input: 100, output: 20, cacheRead: 300, cacheWrite: 7, reasoning: 5, totalTokens: 427, cost: { total: 0.25, totalFromProvider: false } });
      assert.ok(events.some(e => e.type === "model_started" && e.agentId === answer.agentId && e.data.callId === answer.data.callId && e.data.purpose === "agent" && e.seq < answer.seq), JSON.stringify(answer));
    }
    assert.doesNotMatch(raw, /valeur-cachee/);
    const inspection = await inspectSession(root, log.identity.sessionId);
    assert.deepEqual([inspection.workers["child:1"]!.kind, inspection.workers["child:1"]!.base, inspection.workers["child:1"]!.access], ["fork", "base", { notes: "read" }]);
    assert.equal((inspection.workers.main!.usage as { input: number }).input, 100);
  } finally { await session.close(); log.finish("finished"); rmSync(root, { recursive: true, force: true }); }
});

test("journal : un échec levé avant l'appel (budget) ne reprend pas le callId de l'appel précédent", { timeout: 10000 }, async () => {
  const root = directory();
  const log = new SessionLog({ root, mode: "one-shot", model: modelName });
  const session = await AgentSession.start({ ...catalog, stream: model => cell(model, "print('un seul appel')", "seul") }, modelName, undefined,
    { onTrace: log.onTrace, onAgent: log.onAgent, maxModelCalls: 1 });
  try {
    await assert.rejects(session.runTurn("budget d'un appel"));
    await session.close();
    log.finish("error");
    const events = readFileSync(log.path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const started = events.filter(e => e.type === "model_started");
    const answers = events.filter(e => e.type === "assistant_message").map(e => e.data);
    assert.equal(started.length, 1);
    assert.deepEqual(answers.map(a => [a.callId, a.stopReason]), [[started[0].data.callId, "toolUse"], [undefined, "error"]]);
    assert.equal(answers[1].usage.totalTokens, 0);
  } finally { await session.close(); log.finish("error"); rmSync(root, { recursive: true, force: true }); }
});

test("inspection : l'usage d'une décision s'ajoute au total de son agent", async t => {
  const root = directory(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = new SessionLog({ root, mode: "one-shot", model: modelName });
  const usage = { input: 12, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { total: 0.0005 } };
  const decision = { type: "decision_finished", model: "opencode-go/jev-1.14", questions: 1, stateChars: 10, durationMs: 3 };
  log.onTrace({ ...decision, agentId: "main", status: "done", usage });
  log.onTrace({ ...decision, agentId: "main", status: "error", error: "decide : échec du fournisseur (HTTP 500) ; message omis du journal.", usage });
  // Sans usage (appel interrompu avant réponse), rien n'est compté.
  log.onTrace({ ...decision, agentId: "main", status: "error", error: "decide : décision interrompue." });
  log.onTrace({ ...decision, agentId: "child:1", status: "done", usage });
  log.finish("finished");
  const inspection = await inspectSession(root, log.identity.sessionId);
  assert.deepEqual(inspection.workers.main!.usage, { responses: 2, input: 24, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 24, cost: { total: 0.001, totalFromProvider: false } });
  assert.deepEqual(inspection.workers["child:1"]!.usage, { responses: 1, input: 12, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { total: 0.0005, totalFromProvider: false } });
});

test("le retour anticipé ne publie pas une consigne de compaction différée", async t => {
  const root = directory();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = new SessionLog({ root, mode: "chat", model: modelName });
  let emit!: (e: unknown) => void;
  log.onAgent({ subscribe(listener: typeof emit) { emit = listener; return () => {}; } } as never, "main");
  log.onTrace({ type: "agent_created", agentId: "main", compaction: "on" });
  const links = { agentId: "main", cellId: "cell-42", toolCallId: "call" };
  emit({ type: "tool_execution_start", ...links, toolName: "python_repl", args: { code: "await alias('private-instruction')" } });
  log.onTrace({ type: "cell_start", ...links });
  log.onTrace({ type: "cell_background", ...links });
  emit({ type: "tool_execution_end", ...links, toolName: "python_repl", isError: false });
  log.onTrace({ type: "cell_end", ...links, result: { status: "ok", stdout: "private-output" } });
  log.finish("finished");
  const { events } = await inspectSession(root, log.identity.sessionId);
  assert.equal(events.filter(e => e.type === "cell_backgrounded").length, 1);
  assert.doesNotMatch(JSON.stringify(events), /private-instruction|private-output/);
});

/** Journal sur horloge simulée : des minutes de sortie Python sans attente réelle. */
function activityLog(t: TestContext) {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const root = directory();
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: {} });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const events: { at: number; event: SessionEvent }[] = [];
  log.subscribe(event => events.push({ at: now, event }));
  const links = (cellId: string) => ({ agentId: "main", callId: `call-${cellId}`, toolCallId: `tool-${cellId}`, cellId });
  return {
    log, events, links,
    advance(ms: number) { for (let i = 0; i < ms; i += 10) { now += 10; t.mock.timers.tick(10); } },
    now: () => now,
    print: (cellId: string, text: string, channel = "stdout") => log.onTrace({ type: "runtime_event", ...links(cellId), event: { event: channel, text } }),
    activities: (cellId: string) => events.filter(({ event }) => event.type === "python_activity" && event.data.cellId === cellId),
  };
}
const totals = (rows: { event: SessionEvent }[]) => rows.reduce((sum, { event }) => ({ chars: sum.chars + Number(event.data.receivedChars), fragments: sum.fragments + Number(event.data.fragments) }), { chars: 0, fragments: 0 });

test("cellule longue et bavarde : peu d'événements, progrès régulier et totaux exacts avant la fin", t => {
  const { log, events, links, advance, now, print, activities } = activityLog(t);
  const started = now();
  log.onTrace({ type: "cell_start", ...links("cell-1") });
  for (let i = 0; i < 12_000; i++) { print("cell-1", "sortie"); advance(50); }
  const during = activities("cell-1").length;
  log.onTrace({ type: "cell_end", ...links("cell-1"), result: { status: "ok" } });
  const rows = activities("cell-1");
  assert.equal(rows[0]!.at, started, "le premier fragment est écrit aussitôt");
  assert.ok(rows.filter(row => row.at <= started + 1000).length >= 5, "une cellule courte garde un progrès rapide");
  assert.ok(during < 100, `${during} événements pour dix minutes de sortie`);
  const gaps = rows.slice(1).map((row, i) => row.at - rows[i]!.at);
  assert.ok(Math.max(...gaps) <= 10_000, `progrès visible au moins toutes les 10 s : ${Math.max(...gaps)} ms`);
  assert.deepEqual(totals(rows), { chars: 72_000, fragments: 12_000 });
  assert.equal(events.at(-1)!.event.type, "cell_finished");
  assert.equal(events.at(-2)!.event.type, "python_activity");
  // Le lecteur web additionne les cumuls sans connaître la fenêtre.
  const state = initialState();
  const hello = { type: "hello", protocol: 1, schemaVersion: 1, sessionId: log.identity.sessionId, model: modelName, activity: "idle" };
  for (const frame of [hello, ...events.map(({ event }) => ({ type: "event", event }))]) reduce(state, parseFrame(JSON.stringify(frame))!);
  assert.deepEqual(Object.values(state.cells).map(cell => cell.received), [{ stdout: 72_000 }]);
});

test("sortie espacée : les silences n'annulent pas l'élargissement et une ligne isolée reste immédiate", t => {
  const { advance, now, print, activities } = activityLog(t);
  for (let i = 0; i < 3000; i++) { print("cell-1", "ligne"); advance(200); }
  assert.ok(activities("cell-1").length < 100, `${activities("cell-1").length} événements pour une ligne toutes les 200 ms`);
  advance(60_000);
  assert.deepEqual(totals(activities("cell-1")), { chars: 15_000, fragments: 3000 }, "un silence finit d'écrire le cumul");
  const before = activities("cell-1").length, at = now();
  print("cell-1", "seule");
  assert.equal(activities("cell-1").length, before + 1);
  assert.equal(activities("cell-1").at(-1)!.at, at);
  print("cell-1", "suite");
  advance(9_000);
  assert.equal(activities("cell-1").length, before + 1, "la fenêtre est restée large");
  advance(1_000);
  assert.equal(activities("cell-1").length, before + 2);
});

test("sortie détachée : aucun cumul perdu sans marqueur de fin, même avec beaucoup de flux", t => {
  const { log, events, links, advance, print, activities } = activityLog(t);
  log.onTrace({ type: "cell_start", ...links("cell-0") });
  log.onTrace({ type: "cell_end", ...links("cell-0"), result: { status: "ok" } });
  const finished = events.length;
  for (let i = 0; i < 100; i++) { print("cell-0", "tard"); advance(100); }
  advance(10_000);
  assert.ok(events.slice(finished).every(({ event }) => event.type === "python_activity" && event.data.toolCallId === "tool-cell-0"));
  assert.deepEqual(totals(activities("cell-0")), { chars: 400, fragments: 100 });
  // Beaucoup de flux actifs à la fois : aucun ne perd sa fenêtre au profit d'un autre.
  const before = events.length, streams = Array.from({ length: 1100 }, (_, i) => `flux-${i}`);
  for (let i = 0; i < 50; i++) { for (const id of streams) print(id, "ab"); advance(20); }
  assert.ok(events.length - before < 12 * streams.length, `${events.length - before} événements pour ${50 * streams.length} fragments`);
  log.finish("finished");
  for (const id of ["flux-0", "flux-500", "flux-1099"]) assert.deepEqual(totals(activities(id)), { chars: 100, fragments: 50 });
});

test("flux silencieux : une rafale est ramenée à la borne, les plus anciens repartent d'une fenêtre courte", t => {
  const { advance, print, activities } = activityLog(t);
  const streams = Array.from({ length: 1100 }, (_, i) => `flux-${i}`);
  for (const id of streams) print(id, "a");
  advance(4000);
  for (const id of streams) print(id, "a");
  advance(5000);
  const written = (id: string) => {
    const count = activities(id).length;
    print(id, "a"); print(id, "b"); advance(200);
    return activities(id).length - count;
  };
  assert.equal(written("flux-0"), 1, "l'âge est retenu pendant un silence : la suite attend une fenêtre large");
  advance(5000);
  print("nouveau", "a");
  assert.equal(written("flux-1000"), 1, "un flux récent garde son âge");
  assert.equal(written("flux-50"), 2, "tout l'excédent est oublié, pas un seul flux");
});

test("longue sortie : le tour d'origine survit à l'oubli des anciennes attributions", t => {
  const { log, events, links, advance, print, activities } = activityLog(t);
  log.onAgent({ subscribe: (listener: (event: unknown) => void) => {
    listener({ type: "message_start", message: { role: "user", content: "produire" } });
    return () => {};
  } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
  log.onTrace({ type: "model_input", agentId: "main", callId: "call-longue", purpose: "agent" });
  log.onTrace({ type: "cell_start", ...links("longue") });
  print("longue", "a");
  for (let i = 0; i < 4200; i++) log.onTrace({ type: "model_input", agentId: "main", callId: `autre-${i}`, purpose: "agent" });
  for (let i = 0; i < 20; i++) { print("longue", "b"); advance(1000); }
  const { turnId } = events.find(({ event }) => event.type === "cell_started")!.event;
  assert.equal(turnId, `${log.identity.sessionId}:1`);
  assert.deepEqual([...new Set(activities("longue").map(({ event }) => event.turnId))], [turnId]);
});

test("tour réveillé par un événement : id et source bornés et masqués, jamais son texte ni un faux message", async t => {
  const root = directory(), secret = "jeton-privé-42";
  const log = new SessionLog({ root, mode: "chat", model: modelName, environment: { CUSTOM_KEY: secret } });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  let emit!: (event: unknown) => void;
  log.onAgent({ subscribe: (listener: typeof emit) => { emit = listener; return () => {}; } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
  const turn = (text: string) => {
    emit({ type: "message_start", message: { role: "user", content: text } });
    log.onTrace({ type: "turn_settled", agentId: "main", reusable: true, durationMs: 1 });
  };
  const due = { id: "evt-1", source: `rapport ${secret}`, text: "TEXTE-ÉVÉNEMENT", payload: { body: "CHARGE-UTILE" } };
  log.markWake({ events: [due, { id: "i".repeat(100), source: "s".repeat(100) }] });
  turn("[Scheduled event · TEXTE-ÉVÉNEMENT]");
  turn("message de la personne");
  log.markWake({ events: Array.from({ length: 70 }, (_, i) => ({ id: `lot-${i}`, source: "webhook" })) });
  turn("[External events]");
  log.markWake({ events: [due] });
  log.markWake(undefined);
  turn("marque retirée");
  log.markWake([{ id: "w1-ab", events: 2 }]);
  turn("[Widget wake-up]");

  const raw = readFileSync(log.path, "utf8");
  const events = raw.trimEnd().split("\n").map(line => JSON.parse(line) as SessionEvent);
  const of = (type: string) => events.filter(event => event.type === type);
  assert.deepEqual(of("turn_started").map(event => event.data.origin ?? null), ["event", null, "event", null, "widget"]);
  const [first, batch] = of("event_wake");
  assert.deepEqual(first!.data, { events: [{ eventId: "evt-1", source: "rapport [REDACTED]" }, { eventId: "i".repeat(64), source: "s".repeat(64) }], count: 2 });
  assert.equal(first!.turnId, of("turn_started")[0]!.turnId);
  assert.equal((batch!.data.events as unknown[]).length, 64);
  assert.equal(batch!.data.count, 70);
  assert.deepEqual(of("widget_wake").map(event => event.data), [{ widgets: [{ widgetId: "w1-ab", events: 2 }] }]);
  assert.deepEqual(of("user_message").map(event => (event.data.excerpt as { text: string }).text), ["message de la personne", "marque retirée"]);
  for (const leak of ["TEXTE-ÉVÉNEMENT", "CHARGE-UTILE", "External events", secret]) assert.ok(!raw.includes(leak), `${leak} absent du journal`);

  // Le fil dit ce qui a ouvert le tour, avec le seul nom gardé par le journal.
  const state = initialState();
  const hello = { type: "hello", protocol: 1, schemaVersion: 1, sessionId: log.identity.sessionId, model: modelName, activity: "idle" };
  for (const frame of [hello, ...events.map(event => ({ type: "event", event }))]) reduce(state, parseFrame(JSON.stringify(frame))!);
  assert.deepEqual(state.thread.map(item => item.kind), ["wake", "user", "wake", "user", "wake"]);
  assert.deepEqual(state.thread.flatMap(item => item.kind === "wake" ? [item.events?.[0]] : []), [{ id: "evt-1", source: "rapport [REDACTED]" }, { id: "lot-0", source: "webhook" }, undefined]);
  const inspected = await inspectSession(root, log.identity.sessionId, { tail: 100 });
  assert.equal(inspected.incompleteTail, false);
  assert.equal(inspected.workers.main!.status, "idle");
});
