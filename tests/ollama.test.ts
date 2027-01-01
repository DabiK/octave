import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import http, { createServer } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import { isContextOverflow, normalizeContext } from "@earendil-works/pi-ai";
import type { Context } from "@earendil-works/pi-ai";
import { WebSocket } from "ws";
import { launchSettings, reopenEnvironment } from "../gui/server/launch.ts";
import { createEngineControl } from "../src/engine/control.ts";
import { EngineHub } from "../src/engine/hub.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { failureCategory } from "../src/model-retry.ts";
import { createModelAccess, thinkingPolicy } from "../src/models.ts";
import { ollamaUrl } from "../src/ollama.ts";
import { SessionLog } from "../src/session-log.ts";
import { AgentSession } from "../src/session.ts";

const signal = () => new AbortController().signal;
const timeout = { timeout: 20_000 };

interface Installed { capabilities: string[]; context?: number; thinking?: unknown[]; digest?: string; remote?: string }
interface Call { path: string; headers: IncomingHttpHeaders; body: any }
/** Modèles installés sur la machine d'essai : trois peuvent conduire un agent, les autres non. */
const INSTALLED: Record<string, Installed> = {
  "qwen-essai:27b": { capabilities: ["completion", "tools", "thinking", "vision"], context: 262_144, thinking: [false, "low", "medium", "xhigh"] },
  "bascule-essai:latest": { capabilities: ["completion", "tools", "thinking"], context: 40_960, thinking: [true, false] },
  "simple-essai:8b": { capabilities: ["completion", "tools"], context: 131_072 },
  "gemma-essai:4b": { capabilities: ["completion", "vision"], context: 131_072 },
  "vecteurs-essai:300m": { capabilities: ["embedding", "tools"], context: 2048 },
};

/** Faux serveur Ollama sur un vrai port de cette machine. `chat` répond aux générations ; par défaut, une phrase. */
class FakeOllama {
  readonly calls: Call[] = [];
  installed: Record<string, Installed> = { ...INSTALLED };
  chat: (response: ServerResponse, body: any) => void = response => lines(response, { message: { role: "assistant", content: "bonjour" } }, DONE);
  port = 0;
  private server?: ReturnType<typeof createServer>;
  get url() { return `http://127.0.0.1:${this.port}`; }
  requests(path: string) { return this.calls.filter(call => call.path === path); }
  async start(): Promise<void> {
    const server = this.server = createServer(async (request, response) => {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = text ? JSON.parse(text) : undefined;
      this.calls.push({ path: request.url!, headers: request.headers, body });
      const json = (status: number, value: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (request.url === "/api/tags") {
        json(200, { models: Object.entries(this.installed).map(([name, { digest = name, remote }]) => ({ name, model: name, digest, ...(remote ? { remote_host: remote } : {}) })) });
      } else if (request.url === "/api/show") {
        const model = this.installed[body.model];
        if (!model) return void json(404, { error: "model not found" });
        json(200, { capabilities: model.capabilities, model_info: { "general.architecture": "essai", ...(model.context ? { "essai.context_length": model.context } : {}) },
          ...(model.thinking ? { thinking: { values: model.thinking } } : {}) });
      } else if (request.url === "/api/chat") this.chat(response, body);
      else json(404, { error: "not found" });
    });
    await new Promise<void>(resolve => server.listen(this.port, "127.0.0.1", resolve));
    this.port = (server.address() as AddressInfo).port;
  }
  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
const DONE = { message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 120, prompt_eval_cached_count: 100, eval_count: 7 };
const lines = (response: ServerResponse, ...values: unknown[]) => { response.writeHead(200, { "content-type": "application/x-ndjson" }).end(values.map(value => `${JSON.stringify(value)}\n`).join("")); };

async function ollama(t: TestContext): Promise<FakeOllama> {
  const server = new FakeOllama();
  await server.start();
  t.after(() => server.stop());
  return server;
}
function folder(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "octave-ollama-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "reglages");
}
const KEYS = { OPENAI_API_KEY: "test-openai-0123456789", ANTHROPIC_API_KEY: "test-claude-0123456789", OPENCODE_GO_API_KEY: "test-go-0123456789" };
async function connected(t: TestContext, server: FakeOllama, environment: Record<string, string> = {}) {
  const access = createModelAccess({ OLLAMA_HOST: server.url, ...environment });
  await access.initialize();
  return access;
}
const say = (text: string): Context => ({ messages: [{ role: "user", content: text, timestamp: 0 }] });
async function run(access: ReturnType<typeof createModelAccess>, selector: string, context: Context, options: Record<string, unknown> = {}) {
  const stream = await access.stream(access.resolve(selector), normalizeContext(context), { maxRetries: 0, ...options });
  const events: string[] = [];
  for await (const event of stream) events.push(event.type);
  return { events, message: await stream.result() };
}

test("Ollama n'est jamais contacté sans connexion demandée", timeout, async t => {
  const server = await ollama(t);
  const access = createModelAccess({}, await createModelAuth(folder(t)));
  await access.initialize();
  assert.deepEqual((await access.providers()).find(item => item.id === "ollama"), { id: "ollama", name: "Ollama", method: "local", connection: "none" });
  assert.deepEqual(access.list({ configuredOnly: true }), []);
  assert.throws(() => access.resolve("ollama/qwen-essai:27b"), /Ollama is not connected.*\/login ollama/);
  assert.equal((await access.verifyAccess(access.resolve("ollama/qwen-essai:27b", { requireAuth: false }), signal())).state, "missing");
  await assert.rejects(access.setKey("ollama", "cle-d-essai-0123456789"), /accept a saved key/);
  assert.deepEqual(server.calls, []);
});

test("connecter Ollama propose les modèles installés qui savent appeler un outil, et rien d'autre", timeout, async t => {
  const server = await ollama(t), directory = folder(t), environment: Record<string, string> = {};
  // La connexion enregistrée ne garde pas l'adresse : elle se relit à chaque lancement.
  Object.assign(environment, { OLLAMA_HOST: server.url });
  const access = createModelAccess(environment, await createModelAuth(directory));
  await access.login("ollama", { signal: signal(), notify() {}, prompt: async prompt => assert.fail(`aucune saisie attendue : ${prompt.message}`) });
  assert.deepEqual(JSON.parse(readFileSync(join(directory, "auth.json"), "utf8")), { ollama: { type: "api_key" } });
  assert.equal((await access.providers()).find(item => item.id === "ollama")?.connection, "local");
  assert.deepEqual(access.list({ configuredOnly: true }).map(model => [model.id, model.contextWindow, model.input.includes("image")]),
    [["qwen-essai:27b", 65_536, true], ["bascule-essai:latest", 40_960, false], ["simple-essai:8b", 65_536, false]]);
  assert.deepEqual((await access.availableWorkers!("ollama")).map(model => model.id), ["qwen-essai:27b", "bascule-essai:latest", "simple-essai:8b"]);
  assert.equal(access.resolve("ollama/bascule-essai").id, "bascule-essai:latest", "sans étiquette, Ollama prend latest");
  assert.throws(() => access.resolve("ollama/gemma-essai:4b"), /gemma-essai:4b cannot call tools/);
  assert.throws(() => access.resolve("ollama/absent:1b"), /absent:1b is not installed.*ollama pull absent:1b/);
  await access.forget("ollama");
  assert.equal((await access.providers()).find(item => item.id === "ollama")?.connection, "environment");
  // Le mode réservé à ChatGPT ne l'ouvre pas, même avec une adresse.
  const count = server.calls.length, chatGPT = createModelAccess(environment, { oauthOnly: true });
  await chatGPT.initialize();
  assert.throws(() => chatGPT.resolve("ollama/qwen-essai:27b"), /ChatGPT mode/);
  assert.equal(server.calls.length, count);
});

test("une connexion enregistrée suffit au lancement suivant, sans OLLAMA_HOST, et se retire", timeout, async t => {
  const server = await ollama(t), directory = folder(t);
  // Sans adresse donnée, Octave joint 127.0.0.1:11434 : le faux serveur y répond à la place d'un vrai Ollama.
  const request = http.request, asked: string[] = [];
  t.mock.method(http, "request", (url: URL, ...rest: unknown[]) => { asked.push(url.origin); return Reflect.apply(request, http, [new URL(url.pathname, server.url), ...rest]); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const first = createModelAccess({}, await createModelAuth(directory));
  await first.login("ollama", { signal: signal(), notify() {}, prompt: async () => assert.fail("aucune saisie attendue") });
  const next = createModelAccess({}, await createModelAuth(directory));
  await next.initialize();
  const connection = async () => (await next.providers()).find(item => item.id === "ollama")?.connection;
  assert.equal(await connection(), "local");
  assert.equal(next.list({ configuredOnly: true }).length, 3);
  assert.equal((await run(next, "ollama/simple-essai:8b", say("bonjour"))).message.stopReason, "stop");
  assert.deepEqual([...new Set(asked)], ["http://127.0.0.1:11434"]);
  await next.forget("ollama");
  const count = server.calls.length;
  await next.initialize();
  assert.equal(await connection(), "none");
  assert.deepEqual(next.list({ configuredOnly: true }), []);
  assert.throws(() => next.resolve("ollama/simple-essai:8b"), /Ollama is not connected/);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, "auth.json"), "utf8")), {});
  assert.equal(server.calls.length, count, "déconnecté, Ollama n'est plus contacté");
});

test("la connexion est refusée, avec sa raison, quand Ollama est éteint ou n'a aucun modèle utilisable", timeout, async t => {
  const server = await ollama(t), directory = folder(t);
  const access = createModelAccess({ OLLAMA_HOST: server.url }, await createModelAuth(directory));
  const login = () => access.login("ollama", { signal: signal(), notify() {}, prompt: async () => "" });
  server.installed = { "gemma-essai:4b": INSTALLED["gemma-essai:4b"]! };
  await assert.rejects(login(), /no installed model that can call tools/);
  await server.stop();
  await assert.rejects(login(), new RegExp(`Ollama does not answer at ${server.url}\\. Start it`));
  assert.deepEqual(JSON.parse(readFileSync(join(directory, "auth.json"), "utf8")), {});
});

test("les niveaux de raisonnement sont ceux que le modèle déclare", timeout, async t => {
  const access = await connected(t, await ollama(t));
  const levels = (id: string) => { const { supportedThinkingLevels, effectiveThinkingLevel } = thinkingPolicy(access.resolve(`ollama/${id}`)); return [supportedThinkingLevels, effectiveThinkingLevel]; };
  assert.deepEqual(levels("qwen-essai:27b"), [["off", "low", "medium", "xhigh"], "medium"]);
  assert.equal(thinkingPolicy(access.resolve("ollama/qwen-essai:27b"), "max").effectiveThinkingLevel, "xhigh");
  assert.deepEqual(levels("bascule-essai:latest"), [["off", "medium"], "medium"]);
  assert.deepEqual(levels("simple-essai:8b"), [["off"], "off"]);
});

test("un appel fixe la fenêtre annoncée, interdit la coupe silencieuse et ne porte aucune clé", timeout, async t => {
  const server = await ollama(t), access = await connected(t, server, KEYS);
  const image = { type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" };
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const context: Context = { systemPrompt: "consigne", tools: [{ name: "python_repl", description: "Python", parameters: { type: "object", properties: { code: { type: "string" } } } as never }], messages: [
    { role: "user", content: [{ type: "text", text: "regarde" }, image], timestamp: 0 },
    { role: "assistant", content: [{ type: "thinking", thinking: "je calcule" }, { type: "text", text: "voici" }, { type: "toolCall", id: "appel-1", name: "python_repl", arguments: { code: "1+1" } }],
      api: "ollama-chat", provider: "ollama", model: "qwen-essai:27b", usage, stopReason: "toolUse", timestamp: 0 },
    { role: "toolResult", toolCallId: "appel-1", toolName: "python_repl", content: [{ type: "text", text: "2" }, image], isError: false, timestamp: 0 },
    { role: "user", content: "continue", timestamp: 0 }] };
  await run(access, "ollama/qwen-essai:27b", context, { reasoning: "low", temperature: 0.5 });
  const [{ body, headers }] = server.requests("/api/chat") as [Call];
  assert.deepEqual(body.messages, [
    { role: "system", content: "consigne" },
    { role: "user", content: "regarde", images: ["aW1hZ2U="] },
    { role: "assistant", content: "voici", thinking: "je calcule", tool_calls: [{ id: "appel-1", function: { name: "python_repl", arguments: { code: "1+1" } } }] },
    { role: "tool", tool_name: "python_repl", tool_call_id: "appel-1", content: "2" },
    { role: "user", content: "Attached image(s) from tool result:", images: ["aW1hZ2U="] },
    { role: "user", content: "continue" }]);
  assert.deepEqual(body.tools, [{ type: "function", function: { name: "python_repl", description: "Python", parameters: { type: "object", properties: { code: { type: "string" } } } } }]);
  assert.equal(body.model, "qwen-essai:27b");
  assert.equal(body.stream, true);
  assert.equal(body.truncate, false);
  assert.equal(body.think, "low");
  assert.equal(body.options.num_ctx, 65_536);
  assert.equal(body.options.temperature, 0.5);
  // Ollama oublie le début de la conversation si la réponse dépasse la fenêtre : la sortie demandée y tient toujours.
  assert.ok(body.options.num_predict > 8192 && body.options.num_predict < 65_536, String(body.options.num_predict));
  assert.equal(headers.authorization, undefined);
  assert.ok(!JSON.stringify(server.calls).includes("test-"), "aucune clé d'un autre fournisseur");
  // Sans raisonnement demandé : coupé s'il existe, non mentionné sinon.
  await run(access, "ollama/bascule-essai", say("a"));
  await run(access, "ollama/bascule-essai", say("a"), { reasoning: "medium" });
  await run(access, "ollama/simple-essai:8b", say("a"));
  assert.deepEqual(server.requests("/api/chat").slice(1).map(call => call.body.think), [false, true, undefined]);
  assert.equal(server.requests("/api/chat")[1]!.body.options.num_ctx, 40_960);
});

test("le flux rend le raisonnement, le texte, deux appels d'outil et la consommation", timeout, async t => {
  const server = await ollama(t), access = await connected(t, server);
  const call = (id: string | undefined, code: string) => ({ message: { role: "assistant", content: "", tool_calls: [{ ...(id ? { id } : {}), function: { name: "python_repl", arguments: { code } } }] } });
  server.chat = response => {
    // Une ligne coupée au milieu d'un caractère : les morceaux du réseau ne suivent pas les lignes.
    const bytes = Buffer.from([{ message: { role: "assistant", content: "", thinking: "je " } }, { message: { role: "assistant", content: "", thinking: "réfléchis" } },
      { message: { role: "assistant", content: "voi" } }, { message: { role: "assistant", content: "là" } }, call("appel-a", "1"), call(undefined, "2"), DONE].map(value => `${JSON.stringify(value)}\n`).join(""));
    const cut = bytes.indexOf(Buffer.from("é")) + 1;
    response.writeHead(200, { "content-type": "application/x-ndjson" }).write(bytes.subarray(0, cut));
    setTimeout(() => response.end(bytes.subarray(cut)), 20);
  };
  const { events, message } = await run(access, "ollama/qwen-essai:27b", say("calcule"));
  assert.deepEqual(events, ["start", "thinking_start", "thinking_delta", "thinking_delta", "thinking_end", "text_start", "text_delta", "text_delta", "text_end",
    "toolcall_start", "toolcall_delta", "toolcall_end", "toolcall_start", "toolcall_delta", "toolcall_end", "done"]);
  assert.equal(message.stopReason, "toolUse");
  const calls = message.content.flatMap(block => block.type === "toolCall" ? [block] : []);
  assert.deepEqual(message.content.slice(0, 2), [{ type: "thinking", thinking: "je réfléchis" }, { type: "text", text: "voilà" }]);
  assert.deepEqual(calls.map(block => [block.name, block.arguments]), [["python_repl", { code: "1" }], ["python_repl", { code: "2" }]]);
  assert.equal(calls[0]!.id, "appel-a");
  assert.ok(calls[1]!.id && calls[1]!.id !== "appel-a", "une ancienne version d'Ollama ne nomme pas ses appels");
  assert.deepEqual([message.usage.input, message.usage.cacheRead, message.usage.output, message.usage.totalTokens, message.usage.cost.total], [20, 100, 7, 127, 0]);
  assert.deepEqual(access.providerUsage().providers.find(item => item.id === "ollama")?.models, [{ model: "qwen-essai:27b", calls: 1, input: 20, output: 7, cacheRead: 100, cacheWrite: 0 }]);
});

test("un dépassement, une panne, une coupure et un arrêt restent des erreurs distinctes", timeout, async t => {
  const server = await ollama(t), access = await connected(t, server), selector = "ollama/simple-essai:8b";
  const refuse = (status: number, error: string) => { server.chat = response => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error })); }; };
  refuse(400, "request (90000 tokens) exceeds the available context size (65536 tokens), try increasing it");
  const statuses: number[] = [], onResponse = ({ status }: { status: number }) => { statuses.push(status); };
  const overflow = await run(access, selector, say("long"), { onResponse });
  assert.equal(overflow.message.stopReason, "error");
  assert.ok(isContextOverflow(overflow.message, 65_536), "Octave compacte puis réessaie");
  // Les mots changent selon la version d'Ollama et le moteur du modèle.
  for (const error of ["input length (90000 tokens) exceeds the model's maximum context length (65536 tokens)", "the input length exceeds the context length", "Context size has been exceeded.",
    "the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length"]) {
    refuse(400, error);
    assert.ok(isContextOverflow((await run(access, selector, say("long"))).message, 65_536), error);
  }
  refuse(400, "json: cannot unmarshal the context length option");
  assert.ok(!isContextOverflow((await run(access, selector, say("refus"))).message, 65_536), "un autre refus n'est pas un dépassement");
  statuses.length = 1;
  refuse(500, "model runner has unexpectedly stopped");
  assert.match((await run(access, selector, say("panne"), { onResponse })).message.errorMessage!, /Ollama error \(500\): model runner/);
  assert.deepEqual(statuses, [400, 500]);
  server.chat = response => lines(response, { message: { role: "assistant", content: "déb" } }, { error: "an error was encountered while running the model" });
  assert.match((await run(access, selector, say("panne en cours"))).message.errorMessage!, /encountered while running the model/);
  server.chat = response => lines(response, { message: { role: "assistant", content: "déb" } });
  const cut = await run(access, selector, say("coupure"));
  assert.deepEqual([cut.message.stopReason, cut.events.at(-1)], ["error", "error"], "un flux sans fin n'est pas une réponse complète");
  // Ollama arrêté pendant sa réponse, au milieu d'une ligne ou non : une coupure, donc un nouvel essai.
  for (const end of [(response: ServerResponse) => response.destroy(), (response: ServerResponse) => response.end('{"message":{"role":"assis')]) {
    server.chat = response => { response.writeHead(200).write(`${JSON.stringify({ message: { role: "assistant", content: "déb" } })}\n`); setTimeout(() => end(response), 20); };
    assert.equal(failureCategory((await run(access, selector, say("arrêt d'Ollama"))).message), "network");
  }
  server.chat = response => lines(response, { message: { role: "assistant", content: "long" } }, { ...DONE, done_reason: "length" });
  assert.equal((await run(access, selector, say("longueur"))).message.stopReason, "length");
  let closed!: () => void;
  const generationStopped = new Promise<void>(resolve => { closed = resolve; });
  const stop = new AbortController();
  server.chat = response => { response.once("close", closed); response.writeHead(200).write(`${JSON.stringify({ message: { role: "assistant", content: "je continue" } })}\n`); setTimeout(() => stop.abort(), 20); };
  const { message: stopped } = await run(access, selector, say("arrêt"), { signal: stop.signal });
  assert.equal(stopped.stopReason, "aborted");
  assert.doesNotMatch(stopped.errorMessage!, /connection lost/, "un arrêt demandé n'est pas une panne");
  await generationStopped;
});

test("Ollama éteint au lancement garde le modèle local choisi, puis répond dès qu'il démarre", timeout, async t => {
  const server = await ollama(t);
  await server.stop();
  const access = await connected(t, server, KEYS), selector = "ollama/qwen-essai:27b";
  // Une exception ici ferait partir la session sur le modèle par défaut, donc chez un fournisseur distant.
  const model = access.resolve(selector);
  assert.deepEqual([model.provider, model.id, model.contextWindow], ["ollama", "qwen-essai:27b", 65_536]);
  const down = await access.verifyAccess(model, signal());
  assert.equal(down.state, "missing");
  assert.match(down.note!, /Ollama does not answer at/);
  assert.equal((await run(access, selector, say("a"))).message.stopReason, "error");
  // `localhost` peut désigner deux adresses : l'erreur de Node n'a alors pas de message.
  const named = await connected(t, server, { OLLAMA_HOST: `localhost:${server.port}` });
  assert.equal(failureCategory((await run(named, selector, say("a"))).message), "network");
  await server.start();
  assert.deepEqual(await access.verifyAccess(model, signal()), { state: "verified" });
  assert.equal((await run(access, selector, say("a"))).message.stopReason, "stop");
  // Un modèle retiré depuis : la préférence reste lisible et sa raison est donnée, sans autre modèle à sa place.
  delete server.installed["qwen-essai:27b"];
  assert.match((await access.verifyAccess(model, signal())).note!, /qwen-essai:27b is not installed/);
  assert.equal(access.resolve(selector, { requireAuth: false }).id, "qwen-essai:27b");
  assert.throws(() => access.resolve(selector), /is not installed/);
});

test("OCTAVE_OLLAMA_CONTEXT règle la fenêtre demandée, sans dépasser celle du modèle", timeout, async t => {
  const server = await ollama(t), access = await connected(t, server, { OCTAVE_OLLAMA_CONTEXT: "131072" });
  assert.deepEqual(access.list({ configuredOnly: true }).map(model => model.contextWindow), [131_072, 40_960, 131_072]);
  // Une valeur refusée ne concerne qu'Ollama : Octave démarre avec un autre fournisseur.
  for (const value of ["beaucoup", "0", "4096", "65536.5"]) {
    const refused = await connected(t, server, { ...KEYS, OCTAVE_OLLAMA_CONTEXT: value });
    assert.equal(refused.resolve("openai/gpt-6.2-sol").provider, "openai");
    assert.match((await refused.verifyAccess(refused.resolve("ollama/simple-essai:8b", { requireAuth: false }), signal())).note!, /OCTAVE_OLLAMA_CONTEXT expects an integer from 8192/);
    assert.throws(() => refused.resolve("ollama/simple-essai:8b"), /OCTAVE_OLLAMA_CONTEXT expects an integer from 8192/, "pas de valeur par défaut à la place");
  }
});

test("OLLAMA_HOST se lit comme Ollama le lit, adresse d'écoute comprise", () => {
  for (const [value, url] of [[undefined, "http://127.0.0.1:11434"], ["", "http://127.0.0.1:11434"], ["0.0.0.0", "http://127.0.0.1:11434"], ["0.0.0.0:8000", "http://127.0.0.1:8000"],
    [":8000", "http://127.0.0.1:8000"], ["[::]:8000", "http://127.0.0.1:8000"], ["serveur.local", "http://serveur.local:11434"], ["serveur.local:80", "http://serveur.local"],
    ["http://serveur.local", "http://serveur.local"], ["https://serveur.local/ollama/", "https://serveur.local/ollama"]] as const) assert.equal(ollamaUrl(value), url, value);
  for (const value of ["http://nom:secret@serveur.local", "ftp://serveur.local", "http://"]) assert.throws(() => ollamaUrl(value), /OLLAMA_HOST is not a valid address/);
  // Une adresse illisible n'empêche pas Octave de démarrer avec un autre fournisseur.
  const access = createModelAccess({ ...KEYS, OLLAMA_HOST: "ftp://serveur.local" });
  assert.equal(access.resolve("openai/gpt-6.2-sol").provider, "openai");
});

test("une adresse d'Ollama qui ne répond pas ne ralentit pas les autres fournisseurs", timeout, async t => {
  const server = await ollama(t), waiting: (() => void)[] = [];
  let asleep = true;
  const answer = http.Server.prototype.emit;
  // Une machine en veille : la connexion aboutit, la réponse ne vient pas.
  t.mock.method(http.Server.prototype, "emit", function (this: http.Server, name: string, ...rest: unknown[]) {
    if (name === "request" && asleep) { waiting.push(() => {}); return true; }
    return Reflect.apply(answer, this, [name, ...rest]);
  });
  const access = createModelAccess({ ...KEYS, OLLAMA_HOST: server.url });
  const took = async (work: () => Promise<unknown>) => { const start = performance.now(); await work(); return performance.now() - start; };
  assert.ok(await took(() => access.initialize()) < 2000, "au lancement, une courte attente");
  assert.ok(await took(() => access.providers(signal())) < 500, "ensuite, plus aucune");
  for (let i = 0; i < 400 && waiting.length < 2; i++) await delay(5);
  assert.equal(waiting.length, 2, "Ollama reste interrogé");
  asleep = false;
  await access.providers(signal());
  for (let i = 0; i < 400 && access.list({ configuredOnly: true }).every(model => model.provider !== "ollama"); i++) await delay(5);
  assert.equal(access.resolve("ollama/qwen-essai:27b").reasoning, true, "réveillée, elle est relue");
});

test("un changement d'adresse d'Ollama se voit, et une session rouverte sans fenêtre la garde", t => {
  const settings = (environment: Record<string, string>) => launchSettings({ environment, envFile: join(folder(t), "absent"), flags: [] });
  assert.notEqual(settings({ OLLAMA_HOST: "a" }), settings({ OLLAMA_HOST: "b" }));
  assert.deepEqual(reopenEnvironment({ OLLAMA_HOST: "a", OLLAMA_API_KEY: "secret" }), { OLLAMA_HOST: "a" });
});

test("les réglages revérifient Ollama tant qu'il manque, et voient un modèle installé entre-temps", timeout, async t => {
  const server = await ollama(t), directory = folder(t);
  await server.stop();
  const access = createModelAccess({ OLLAMA_HOST: server.url }, await createModelAuth(directory));
  await access.initialize();
  const model = access.resolve("ollama/qwen-essai:27b"), session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model) };
  const control = createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory: directory, signal: signal() });
  const down = await control.settings();
  assert.equal(down.available, false);
  assert.match(down.reason!, /Ollama does not answer/);
  await server.start();
  assert.equal((await control.settings()).available, true);
  server.installed = { ...server.installed, "nouveau-essai:1b": { capabilities: ["completion", "tools"], context: 32_768 } };
  const settings = await control.settings();
  assert.deepEqual(settings.models.filter(item => item.provider === "ollama").at(-1), { id: "ollama/nouveau-essai:1b", name: "nouveau-essai:1b", provider: "ollama", connected: true, contextWindow: 32_768 });
  // Une fiche déjà lue ne se redemande pas tant que le modèle n'a pas changé.
  assert.equal(server.requests("/api/show").length, Object.keys(server.installed).length);
  server.installed["nouveau-essai:1b"] = { capabilities: ["completion", "tools"], context: 16_384, digest: "autre" };
  assert.equal((await control.settings()).models.find(item => item.id === "ollama/nouveau-essai:1b")?.contextWindow, 16_384);
});

test("une session ouverte pendant qu'Ollama est éteint prend la vraie description du modèle dès qu'il répond", timeout, async t => {
  const server = await ollama(t), directory = folder(t);
  await server.stop();
  const access = createModelAccess({ OLLAMA_HOST: server.url }, await createModelAuth(directory));
  await access.initialize();
  const configured: unknown[] = [];
  const session = await AgentSession.start(access, "ollama/bascule-essai:latest", undefined, { effort: "medium", onTrace: event => { if (event.type === "agent_configured") configured.push(event.contextWindow); } });
  t.after(() => session.close());
  assert.deepEqual([session.agent.state.model.contextWindow, session.thinking.effectiveThinkingLevel], [65_536, "off"]);
  await server.start();
  await access.providers(signal());
  configured.length = 0;
  await session.runTurn("bonjour");
  const { body } = server.requests("/api/chat")[0]!;
  assert.deepEqual([body.options.num_ctx, body.think, session.thinking.effectiveThinkingLevel], [40_960, true, "medium"]);
  // Relire le même catalogue ne change pas la session.
  await access.providers(signal());
  await session.runTurn("encore");
  assert.deepEqual(configured, [40_960]);
});

test("un message refusé parce qu'Ollama est éteint passe une fois Ollama démarré, sans toucher aux réglages", timeout, async t => {
  const server = await ollama(t), directory = folder(t), root = mkdtempSync(join(tmpdir(), "octave-ollama-journal-"));
  await server.stop();
  const access = createModelAccess({ OLLAMA_HOST: server.url }, await createModelAuth(directory));
  await access.initialize();
  const model = access.resolve("ollama/qwen-essai:27b"), asked: string[] = [];
  const configured: string[] = [];
  const session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model), async waitForResumeSave() {}, configure(change: { model?: string }) { configured.push(change.model!); }, interrupt() {}, async runTurn(text: string) { asked.push(text); return "ok"; },
    openBtw: () => ({ async ask() { return ""; }, async close() {} }) };
  const log = new SessionLog({ root, mode: "chat", model: "ollama/qwen-essai:27b", environment: {} });
  const hub = new EngineHub(session, log, { unavailableReason: "Ollama does not answer." });
  t.after(() => { hub.close("Fin de l'essai."); try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  hub.bindControl(createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory: directory, signal: signal() }));
  const frames: { type: string; ok?: boolean; id?: string; reason?: string; settings?: { available: boolean } }[] = [];
  const peer = { buffered: () => 0, send(json: string) { frames.push(JSON.parse(json)); }, close() {} };
  hub.attach(peer);
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 400 && !ready(); i++) await delay(5);
    assert.ok(ready(), JSON.stringify(frames.at(-1)));
  };
  const send = async (id: string, command: object) => {
    hub.handle(peer, JSON.stringify({ id, ...command }));
    const ack = () => frames.find(frame => frame.type === "ack" && frame.id === id);
    await until(() => ack() !== undefined);
    return [ack()!.ok, ack()!.reason];
  };
  await until(() => frames.some(frame => frame.type === "settings"));
  assert.match(String(await send("eteint", { type: "send", text: "bonjour" })), /^false,Ollama does not answer at .*Start it/);
  // Pendant cette relecture, rien ne double le message : un changement de modèle ne l'emmène pas chez un autre fournisseur, un fil fermé le reste.
  for (const command of [{ type: "send", id: "tenu", text: "pour le modèle local" }, { type: "configure", id: "ailleurs", model: "openai/gpt-6.2-sol" },
    { type: "btw_open", id: "ouvre", chat: "aparte-0" }, { type: "btw_close", id: "ferme", chat: "aparte-0" }]) hub.handle(peer, JSON.stringify(command));
  const acks = () => frames.filter(frame => frame.type === "ack" && frame.id !== "eteint").map(frame => frame.id);
  await until(() => acks().length === 4);
  assert.equal(acks()[0], "tenu");
  assert.ok(acks().indexOf("ouvre") < acks().indexOf("ferme"));
  assert.deepEqual([asked, configured], [[], ["openai/gpt-6.2-sol"]]);
  // Il démarre sans ce modèle : la raison suit, au lieu de répéter la première.
  delete server.installed["qwen-essai:27b"];
  await server.start();
  assert.match(String(await send("absent", { type: "send", text: "bonjour" })), /^false,qwen-essai:27b is not installed/);
  server.installed = { ...INSTALLED };
  assert.deepEqual(await send("aparte", { type: "btw_open", chat: "aparte-1" }), [true, undefined]);
  assert.deepEqual(await send("pret", { type: "send", text: "bonjour" }), [true, undefined]);
  await until(() => asked.length === 1);
  assert.deepEqual(asked, ["bonjour"]);
});

test("un vrai moteur lancé avant Ollama le retrouve dès qu'il démarre", { timeout: 60_000 }, async t => {
  const server = await ollama(t), root = mkdtempSync(join(tmpdir(), "octave-ollama-moteur-"));
  await server.stop();
  const engine = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "--serve", "--model", "ollama/qwen-essai:27b"], { cwd: root, stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: process.env.PATH, HOME: root, HARNESS_AUTH_DIR: join(root, "reglages"), HARNESS_SESSION_LOG_DIR: join(root, "journal"), OLLAMA_HOST: server.url } });
  t.after(async () => { if (engine.kill("SIGTERM")) await once(engine, "exit"); rmSync(root, { recursive: true, force: true }); });
  let out = "";
  for await (const chunk of engine.stdout) { out += chunk; if (/Connection file: .+\n/.test(out)) break; }
  const info = JSON.parse(readFileSync(/Connection file: (.+)\n/.exec(out)![1]!, "utf8")) as { url: string; token: string };
  const socket = new WebSocket(`${info.url}?token=${info.token}`), frames: any[] = [];
  t.after(() => socket.terminate());
  socket.on("message", data => { frames.push(JSON.parse(String(data))); });
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 1000 && !ready(); i++) await delay(10);
    assert.ok(ready(), JSON.stringify(frames.at(-1)));
  };
  const settings = () => frames.filter(frame => frame.type === "settings").at(-1)?.settings, ack = (id: string) => frames.find(frame => frame.type === "ack" && frame.id === id);
  await until(() => settings() !== undefined);
  assert.deepEqual([settings().model, settings().available], ["ollama/qwen-essai:27b", false]);
  assert.match(settings().reason, /Ollama does not answer/);
  socket.send(JSON.stringify({ type: "send", id: "avant", text: "bonjour" }));
  await until(() => ack("avant") !== undefined);
  assert.equal(ack("avant").ok, false);
  assert.match(ack("avant").reason, /Ollama does not answer.*Start it/);
  await server.start();
  socket.send(JSON.stringify({ type: "send", id: "apres", text: "bonjour" }));
  await until(() => frames.some(frame => frame.type === "result"));
  assert.equal(settings().available, true);
  assert.equal(ack("apres").ok, true);
  assert.deepEqual([server.requests("/api/chat")[0]!.body.options.num_ctx, server.requests("/api/chat")[0]!.body.think], [65_536, "medium"]);
});

test("une demande ponctuelle attend Ollama, et dit s'il est éteint", { timeout: 60_000 }, async t => {
  const server = await ollama(t), root = mkdtempSync(join(tmpdir(), "octave-ollama-demande-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ask = async () => {
    const child: ChildProcess = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "bonjour"], { cwd: root, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: root, HARNESS_AUTH_DIR: join(root, "reglages"), HARNESS_SESSION_LOG_DIR: join(root, "journal"), OLLAMA_HOST: server.url, PI_MODEL: "ollama/bascule-essai" } });
    let out = "";
    for (const stream of [child.stdout!, child.stderr!]) stream.on("data", chunk => { out += chunk; });
    const [code] = await once(child, "close");
    return { code, out };
  };
  // Plus lent que l'attente accordée quand un autre fournisseur est utilisé.
  const answer = http.Server.prototype.emit;
  t.mock.method(http.Server.prototype, "emit", function (this: http.Server, name: string, ...rest: any[]) {
    if (name !== "request" || rest[0].url !== "/api/tags") return Reflect.apply(answer, this, [name, ...rest]);
    setTimeout(() => Reflect.apply(answer, this, [name, ...rest]), 1300);
    return true;
  });
  const slow = await ask();
  assert.equal(slow.code, 0, slow.out);
  assert.equal(server.requests("/api/chat")[0]!.body.options.num_ctx, 40_960, "la vraie fenêtre du modèle");
  await server.stop();
  const off = await ask();
  assert.notEqual(off.code, 0);
  assert.match(off.out, /Ollama does not answer at .*Start it/);
});

test("un modèle qu'Ollama exécute chez lui est signalé", timeout, async t => {
  const server = await ollama(t);
  server.installed = { "geant-essai:cloud": { capabilities: ["completion", "tools"], context: 262_144, remote: "https://ollama.com:443" }, "simple-essai:8b": INSTALLED["simple-essai:8b"]! };
  const access = await connected(t, server);
  // Une interface propose le premier modèle de la liste : ce n'est jamais un modèle distant quand un modèle local existe.
  assert.deepEqual(access.list({ configuredOnly: true }).map(model => model.name), ["simple-essai:8b", "geant-essai:cloud (runs on ollama.com)"]);
});

test("un agent conduit un tour complet sur Ollama, avec une cellule Python", timeout, async t => {
  const server = await ollama(t), access = await connected(t, server);
  server.chat = (response, body) => body.messages.at(-1).role === "tool"
    ? lines(response, { message: { role: "assistant", content: `résultat ${/\d{3,}/.exec(body.messages.at(-1).content)?.[0]}` } }, DONE)
    : lines(response, { message: { role: "assistant", content: "", tool_calls: [{ id: "appel-1", function: { name: "python_repl", arguments: { code: "print(12 * 34)" } } }] } }, DONE);
  const session = await AgentSession.start(access, "ollama/simple-essai:8b", undefined, { effort: "max" });
  t.after(() => session.close());
  assert.equal(await session.run("calcule 12 × 34"), "résultat 408");
  assert.deepEqual(server.requests("/api/chat")[0]!.body.tools.map((tool: { function: { name: string } }) => tool.function.name), ["python_repl"]);
});
