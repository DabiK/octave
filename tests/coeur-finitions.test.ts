import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import { createAssistantMessageEventStream, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";
import "./fixtures/terminal.ts";
import { ChatUI } from "../src/chat-ui.ts";
import { runChat } from "../src/chat.ts";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";
import type { ManagedModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const selector = "openai/gpt-4.1-mini";
const access = createModelAccess({ OPENAI_API_KEY: "cle-test-openai", OPENCODE_GO_API_KEY: "cle-test-go" });
const signal = () => new AbortController().signal;

class TestTerminal implements Terminal {
  columns = 96;
  rows = 24;
  kittyProtocolActive = false;
  start() {} stop() {} async drainInput() {}
  write() {} moveBy() {} hideCursor() {} showCursor() {} clearLine() {} clearFromCursor() {} clearScreen() {} setTitle() {} setProgress() {} setProgramStatus() {}
}

function chatUI(t: TestContext, terminal = new TestTerminal()) {
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: terminal, onInterrupt() {} });
  t.after(() => ui.close());
  return ui;
}

const screen = (ui: ChatUI) => ui.screenLines().map(stripTerminalSequences);
async function until(ui: ChatUI, check: (lines: string[]) => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check(screen(ui))) return;
    await delay(10);
  }
  assert.fail(screen(ui).join("\n"));
}

async function startup(t: TestContext, selected: string, expected: RegExp, modelAccess: ManagedModelAccess = access) {
  const ui = chatUI(t), input = new PassThrough(), output = new PassThrough();
  input.resume();
  let calls = 0;
  const session = await AgentSession.start({ ...modelAccess, stream() { calls++; throw new Error("Inférence inattendue"); } }, selected);
  const chat = runChat(session, { input, output, diagnostics: output, terminal: true, signal: signal(), onInterrupt() {}, ui,
    modelAccess, verifyAccess: modelAccess.verifyAccess });
  try {
    await until(ui, rows => expected.test(rows[0] ?? ""));
    assert.equal(calls, 0);
    return screen(ui).join("\n");
  } finally { input.end(); await chat; }
}

const oauth = (expires: number) => ({ type: "oauth" as const, access: "access-fixture", refresh: "refresh-fixture", expires,
  clientId: "client-fixture", scopes: ["chatgpt.tokens.use.direct"] });

function reply(model: Parameters<StreamFn>[0], code?: string, id = "cell") {
  const stopReason = code ? "toolUse" : "stop";
  const content: AssistantMessage["content"] = code ? [{ type: "toolCall", id, name: "python_repl", arguments: { code } }]
    : [{ type: "text", text: "Terminé." }];
  const message: AssistantMessage = { role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => { events.push({ type: "done", reason: stopReason, message }); events.end(); });
  return events;
}

async function workerSession(t: TestContext, codes: string[]) {
  const names: string[] = [];
  let mainId: string | undefined, call = 0;
  const session = await AgentSession.start({ ...access, stream: (model, _context, options) => {
    if (options?.sessionId !== mainId) return reply(model);
    return reply(model, call++ % 2 === 0 ? codes.shift() : undefined, `cell-${call}`);
  } }, selector, undefined, {
    onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; },
    onTrace(event) { if (event.type === "child_admitted") names.push(String(event.name)); },
  });
  t.after(() => session.close());
  return { session, names };
}

test("une clé expirée est signalée avant le premier message", async t => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    requests.push(new Request(input, init));
    return Response.json({ error: "fixture-refuse-secret" }, { status: 401 });
  });
  const denied = await startup(t, DEFAULT_MODEL, / access denied /);
  assert.match(denied, /Access denied for opencode-go.*OPENCODE_GO_API_KEY/);
  assert.doesNotMatch(denied, /fixture-refuse-secret|cle-test-go/);
  const credentials = new InMemoryCredentialStore();
  await credentials.modify("openai-codex", async () => oauth(0));
  const codex = createModelAccess({}, { credentials });
  const model = codex.list().find(model => model.provider === "openai-codex")!;
  assert.deepEqual(await codex.verifyAccess(model, signal()), {
    state: "denied", note: "Access denied for openai-codex. Run /login openai-codex again.",
  });
  assert.deepEqual(requests.map(request => [request.method, request.url, request.headers.get("authorization")]), [
    ["GET", "https://opencode.ai/inference/go/openai/v1/models", "Bearer cle-test-go"],
    ["POST", "https://auth.openai.com/oauth/token", null],
  ]);
  assert.equal(new URLSearchParams(await requests[1]!.text()).get("grant_type"), "refresh_token");
});

// verifyAccess lit le statut dans le message d'erreur de Pi : une mise à jour qui le change doit échouer ici.
test("une connexion refusée par le fournisseur demande de se reconnecter, une panne ne le demande pas", async t => {
  let status = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "fixture" }, { status }));
  for (const provider of ["openai", "openai-codex"]) {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(provider, async () => oauth(0));
    const connected = createModelAccess({}, { credentials });
    const model = connected.list().find(model => model.provider === provider)!;
    for (status of [400, 401, 403]) {
      assert.deepEqual(await connected.verifyAccess(model, signal()), {
        state: "denied", note: `Access denied for ${provider}. Run /login ${provider} again.`,
      }, `${provider} ${status}`);
    }
    status = 503;
    assert.deepEqual(await connected.verifyAccess(model, signal()), { state: "unverified" }, `${provider} ${status}`);
  }
});

test("un accès valide affiche Prêt sans appel d'inférence", async t => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    requests.push(new Request(input, init));
    if (requests.length === 2) throw new TypeError("Réseau indisponible");
    if (requests.length === 3) return Response.json({ access_token: "access-renouvele", refresh_token: "refresh-renouvele",
      expires_in: 3600, scope: "chatgpt.tokens.use.direct" });
    return Response.json({ data: [{ id: "gpt-4.1-mini" }] });
  });
  await startup(t, selector, / ready /);
  await startup(t, selector, / ready \(access unverified\) /);
  const credentials = new InMemoryCredentialStore();
  await credentials.modify("openai", async () => oauth(0));
  const openai = createModelAccess({ OPENAI_API_KEY: "cle-test-openai" }, { credentials });
  const model = openai.resolve(selector);
  assert.deepEqual(await openai.verifyAccess(model, signal()), { state: "verified" });
  assert.deepEqual(await openai.verifyAccess(model, signal()), { state: "unverified" });
  assert.deepEqual(requests.map(request => [request.method, request.url, request.headers.get("authorization")]), [
    ["GET", "https://api.openai.com/v1/models", "Bearer cle-test-openai"],
    ["GET", "https://api.openai.com/v1/models", "Bearer cle-test-openai"],
    ["POST", "https://auth.openai.com/api/accounts/oauth/token", null],
  ]);
  assert.equal(new URLSearchParams(await requests[2]!.text()).get("grant_type"), "refresh_token");
});

test("un worker sans nom prend un nom tiré de sa mission", async t => {
  const { session, names } = await workerSession(t, [
    "await task.run('Vérifier les index de la base users', scope='Ignore cet autre libellé')\nawait task.run('？！')\nawait task.wait(await task.fork('Comparer les deux pistes de calcul'))\nawait task.run('Main')\nawait task.run('Objectif : Straße principale')",
  ]);
  await session.runTurn("Vérifier les noms");
  assert.deepEqual(names, ["verifier-index-base", "tache", "comparer-deux-pistes", "main-2", "strasse-principale"]);
  assert.ok(names.every(name => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 24 && !/^worker-[a-f0-9]+$/.test(name)));
});

test("deux missions semblables donnent deux noms distincts", async t => {
  const base = "abcdefghijklmnopqrstuvwx";
  const { session, names } = await workerSession(t, [
    `import asyncio\nawait task.run('Nom explicite', name='${base}')\nawait task.wait(await asyncio.gather(task.spawn('${base}'), task.spawn('${base}')))\nawait task.run('？！')`,
    `await task.run('${base}')\nawait task.run('？！')`,
  ]);
  await session.runTurn("Premier tour");
  await session.runTurn("Deuxième tour");
  assert.deepEqual(names, [base, base.slice(0, 22) + "-2", base.slice(0, 22) + "-3", "tache", base.slice(0, 22) + "-4", "tache-2"]);
  assert.ok(names.every(name => name.length <= 24));
});

test("la ligne du journal est visible sans --debug", t => {
  const root = mkdtempSync(join(tmpdir(), "octave-finitions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const logs = join(root, "sessions");
  const result = spawnSync(process.execPath, ["src/cli.ts", "--chat"], { input: "/exit\n", encoding: "utf8", timeout: 5000,
    env: { ...process.env, HARNESS_SESSION_LOG_DIR: logs, HARNESS_AUTH_DIR: join(root, "auth"), PI_MODEL: DEFAULT_MODEL,
      OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "" } });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const [id] = readdirSync(logs);
  assert.match(id ?? "", /^[a-f0-9-]{36}$/);
  assert.ok(result.stdout.split("\n").includes(`[log] session=${id} directory=${join(logs, id!)}`), result.stdout);
  assert.doesNotMatch(result.stdout + result.stderr, /\[debug\]/);
});

test("le minuteur du tour ne repart pas à chaque changement d'état", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1000 });
  const ui = chatUI(t);
  ui.start(selector);
  ui.beginTurn("Démarrer");
  t.mock.timers.tick(2000);
  ui.trace({ type: "model_input", agentId: "main" });
  await until(ui, rows => rows.some(row => /Thinking +2 s/.test(row)));
  t.mock.timers.tick(3000);
  ui.trace({ type: "cell_start", agentId: "main", cellId: "cell-1", code: "x = 1" });
  await until(ui, rows => rows.some(row => /Running Python +5 s/.test(row)));
  t.mock.timers.tick(4000);
  ui.trace({ type: "runtime_event", agentId: "main", event: { event: "host_request", data: { type: "task.wait" } } });
  await until(ui, rows => rows.some(row => /Waiting for workers +9 s/.test(row)));
  ui.finishTurn("Terminé.");
  await until(ui, rows => / ready /.test(rows[0] ?? ""));
  ui.beginTurn("Repartir");
  await until(ui, rows => rows.some(row => /Preparing request +0 s/.test(row)));
});

test("le principal qui a répondu annonce qu'il attend ses workers", async t => {
  const ui = chatUI(t);
  let emit!: (event: unknown) => void;
  ui.start(selector);
  ui.attach({ state: { model: { id: "m" } }, subscribe(next: (event: unknown) => void) { emit = next; return () => {}; } } as never, "main");
  const answer = () => emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Je vous préviens." }], stopReason: "stop" } });
  ui.beginTurn("Déléguer");
  ui.trace({ type: "child_admitted", agentId: "child:1", name: "analyste", model: "m", objective: "Lire src/" });
  answer();
  await until(ui, rows => rows.some(row => /Waiting for analyste/.test(row)));
  ui.trace({ type: "agent_settled", agentId: "child:1", status: "done" });
  ui.trace({ type: "model_input", agentId: "main" });
  await until(ui, rows => rows.some(row => /Thinking/.test(row)));
  answer();
  await until(ui, rows => rows.some(row => /Responding/.test(row)));
});

test("le dernier signal de vie est affiché pendant un tour", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1000 });
  const terminal = new TestTerminal();
  terminal.columns = 55;
  const ui = chatUI(t, terminal);
  ui.start(selector);
  ui.beginTurn("Attendre");
  t.mock.timers.tick(4000);
  ui.trace({ type: "model_input", agentId: "main" });
  t.mock.timers.tick(9000);
  await until(ui, rows => rows.some(row => /Thinking +13 s/.test(row)));
  assert.doesNotMatch(screen(ui).join("\n"), /last signal/);
  t.mock.timers.tick(2000);
  await until(ui, rows => rows.some(row => row.includes("last signal 11 s ago")));
  ui.trace({ type: "model_input", agentId: "child:1" });
  await until(ui, rows => !rows.join("\n").includes("last signal"));
  t.mock.timers.tick(12000);
  await until(ui, rows => rows.some(row => row.includes("last signal 12 s ago")));
  ui.failTurn("Arrêt.");
  await until(ui, rows => !rows.join("\n").includes("last signal"));
});

test("le libellé d'une cellule est tiré de son code", async t => {
  const ui = chatUI(t);
  ui.start(selector);
  ui.trace({ type: "cell_start", cellId: "cell-1", code: "\n  # Examiner les index et identifier les doublons éventuels\n# Ignorer ce libellé\npass" });
  ui.trace({ type: "cell_start", cellId: "cell-2", code: "\n\nresultat = calculer(42)\nprint(resultat)" });
  await until(ui, rows => rows.some(row => /Cell 2 · resultat = calculer\(42\) +running/.test(row)));
  assert.match(screen(ui).join("\n"), /Cell 1 · Examiner les index et identifier les doublons… +running/);
  assert.doesNotMatch(screen(ui).join("\n"), /Ignorer ce libellé|print\(resultat\)/);
});

test("le titre du terminal est Octave", async t => {
  const ui = chatUI(t);
  ui.start(selector);
  await until(ui, rows => / octave /.test(rows[0] ?? ""));
  assert.doesNotMatch(screen(ui)[0] ?? "", /HARNESS/);
});
