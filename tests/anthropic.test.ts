import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createModelAuth } from "../src/model-auth.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const claude = "anthropic/claude-opus-5-6";
const key = "cle-claude-d-essai-0123456789";
const signal = () => new AbortController().signal;

/** Intercepte tout le réseau : aucune clé réelle, aucune requête sortante. */
function network(t: TestContext, respond: (request: Request) => Response | Promise<Response>): Request[] {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return respond(request);
  });
  return requests;
}

test("la vérification d'une clé Claude n'interroge qu'Anthropic", async t => {
  let status = 200;
  const requests = network(t, () => Response.json({ data: [] }, { status }));
  const access = createModelAccess({ ANTHROPIC_API_KEY: key, OPENAI_API_KEY: "test-openai" });
  const model = access.resolve(claude);
  // 400 : clé valable pour toute l'organisation, qu'Anthropic refuse sans espace de travail. 500 : rien de concluant.
  for (const [code, state] of [[200, "verified"], [400, "denied"], [401, "denied"], [403, "denied"], [500, "unverified"]] as const) {
    status = code;
    assert.equal((await access.verifyAccess(model, signal())).state, state, `verifyAccess ${code}`);
    assert.equal(await access.probeKey("anthropic", ` ${key} `), state, `probeKey ${code}`);
  }
  assert.equal(requests.length, 10);
  for (const request of requests) {
    assert.equal(request.method, "GET");
    assert.equal(request.url, "https://api.anthropic.com/v1/models");
    assert.equal(request.headers.get("x-api-key"), key);
    assert.equal(request.headers.get("anthropic-version"), "2023-06-01");
    assert.equal(request.headers.get("authorization"), null);
  }
  status = 401;
  const denied = await access.verifyAccess(model, signal());
  assert.match(denied.note!, /Access denied for anthropic\..*ANTHROPIC_API_KEY.*workspace/);
  assert.ok(!denied.note!.includes(key));
});

test("seule une clé d'API ouvre Claude, jamais un jeton d'abonnement", async t => {
  const requests = network(t, () => new Response("{}", { status: 500 }));
  const others = { ANTHROPIC_AUTH_TOKEN: "jeton-essai-0123456789", ANTHROPIC_OAUTH_TOKEN: "jeton-essai-0123456789", OPENCODE_GO_API_KEY: "test-go" };
  const access = createModelAccess(others);
  await access.initialize();
  assert.throws(() => access.resolve(claude), /ANTHROPIC_API_KEY is missing/);
  assert.ok(access.list().some(model => model.provider === "anthropic"), "le catalogue local reste complet");
  assert.ok(!access.list({ configuredOnly: true }).some(model => model.provider === "anthropic"));
  await assert.rejects(access.login("anthropic", { signal: signal(), prompt: async () => key, notify() {} }), /Usage: \/login/);
  assert.throws(() => createModelAccess({}, { oauthOnly: true }).resolve(claude), /ChatGPT mode/);
  // Pi reconnaît un jeton d'abonnement à son préfixe, même rangé sous le nom d'une clé, et se présenterait alors comme Claude Code.
  const token = "sk-ant-oat01-jeton-essai-0123456789";
  const disguised = createModelAccess({ ANTHROPIC_API_KEY: ` ${token} ` });
  await disguised.initialize();
  assert.throws(() => disguised.resolve(claude), /ANTHROPIC_API_KEY is missing or holds a subscription token/);
  for (const attempt of [disguised.probeKey("anthropic", token), disguised.setKey("anthropic", token)]) await assert.rejects(attempt, /subscription token, not an API key/);
  assert.deepEqual(requests, []);
});

test("une clé Claude s'enregistre, ouvre les modèles Claude et se retire", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-claude-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "reglages"), secrets: string[] = [];
  const access = createModelAccess({}, await createModelAuth(directory, values => secrets.push(...values)));
  await access.initialize();
  const connection = async () => (await access.providers()).find(provider => provider.id === "anthropic");
  assert.deepEqual(await connection(), { id: "anthropic", name: "Claude", method: "key", connection: "none" });
  await access.setKey("anthropic", ` ${key}\n`);
  assert.equal((await connection())?.connection, "key");
  assert.equal(access.resolve(claude).id, "claude-opus-5-6");
  assert.deepEqual([...new Set(access.list({ configuredOnly: true }).map(model => model.provider))], ["anthropic"]);
  assert.equal(JSON.parse(readFileSync(join(directory, "auth.json"), "utf8")).anthropic.key, key);
  assert.ok(secrets.includes(key), "la clé est masquée dans le journal dès son enregistrement");
  // Une clé recopiée avec des points de suspension ne peut pas partir dans un en-tête : elle ne doit pas passer pour « non vérifiée ».
  for (const wrong of ["trop court", "cle-claude…0123456789"]) {
    await assert.rejects(access.probeKey("anthropic", wrong), /Invalid API key/);
    await assert.rejects(access.setKey("anthropic", wrong), /Invalid API key/);
  }
  await assert.rejects(access.setKey("openai", key), /Only anthropic, opencode-go, openrouter, google, xai, and mistral accept a saved key\./);
  await access.forget("anthropic");
  assert.equal((await connection())?.connection, "none");
  assert.throws(() => access.resolve(claude), /ANTHROPIC_API_KEY is missing/);
  const environment = createModelAccess({ ANTHROPIC_API_KEY: key });
  assert.equal((await environment.providers()).find(provider => provider.id === "anthropic")?.connection, "environment");
});

type Block = { type: "text"; text: string } | { type: "thinking"; thinking: string } | { type: "tool_use"; id: string; name: string; input: unknown };
/** Réponse en flux de l'API Messages. */
function messages(blocks: Block[]): Response {
  const events: { type: string; [name: string]: unknown }[] = [{ type: "message_start", message: { id: "msg_essai", type: "message", role: "assistant", model: "claude-opus-5-6",
    content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 30, cache_creation_input_tokens: 50 } } }];
  for (const [index, block] of blocks.entries()) {
    const delta = (value: object) => events.push({ type: "content_block_delta", index, delta: value });
    if (block.type === "tool_use") {
      events.push({ type: "content_block_start", index, content_block: { ...block, input: {} } });
      delta({ type: "input_json_delta", partial_json: JSON.stringify(block.input) });
    } else if (block.type === "thinking") {
      events.push({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } });
      delta({ type: "thinking_delta", thinking: block.thinking });
      delta({ type: "signature_delta", signature: "c2lnbmF0dXJl" });
    } else {
      events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
      delta({ type: "text_delta", text: block.text });
    }
    events.push({ type: "content_block_stop", index });
  }
  events.push({ type: "message_delta", delta: { stop_reason: blocks.some(block => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } },
    { type: "message_stop" });
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

test("un agent Claude exécute Python et délègue à un worker Claude", { timeout: 30_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-claude-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  interface Payload { model: string; thinking: unknown; thread?: { type: string; previous_message_id?: string }; messages: { role: string; content: string | { type: string; content?: unknown; signature?: string }[]; output_config?: { effort: string } }[] }
  const payloads: Payload[] = [];
  const cell = (code: string): Block => ({ type: "tool_use", id: `toolu_${payloads.length}`, name: "python_repl", input: { code } });
  const requests = network(t, async request => {
    const payload = await request.json() as Payload;
    payloads.push(payload);
    // Le fil gardé chez Anthropic expire entre les deux tours : Pi doit renvoyer tout l'historique.
    if (payload.thread?.type === "continue" && JSON.stringify(payload.messages).includes("délègue")) {
      return Response.json({ type: "error", error: { type: "not_found_error", message: "Thread not found.", details: { error_code: "thread_not_found" } } }, { status: 404 });
    }
    const last = JSON.stringify(payload.messages.findLast(message => message.role !== "system"));
    if (last.includes("tool_result")) return messages([{ type: "text", text: "fini" }]);
    if (last.includes("MISSION")) return messages([{ type: "text", text: "réponse du worker" }]);
    if (last.includes("délègue")) return messages([cell("h = await task.spawn('MISSION', name='aide')\nrows = await task.wait([h], timeout=10)\nprint(rows[0].status)")]);
    return messages([{ type: "thinking", thinking: "calcul" }, cell("print(6 * 7)")]);
  });
  const access = createModelAccess({ ANTHROPIC_API_KEY: key });
  const session = await AgentSession.start(access, claude, undefined, { cwd });
  try {
    assert.equal(await session.runTurn("calcule"), "fini");
    assert.equal(await session.runTurn("délègue"), "fini");
  } finally { await session.close(); }
  assert.ok(requests.every(request => new URL(request.url).origin === "https://api.anthropic.com" && request.headers.get("x-api-key") === key));
  assert.deepEqual(new Set(payloads.map(payload => payload.model)), new Set(["claude-opus-5-6"]), "le worker hérite du modèle Claude");
  assert.ok(payloads.some(payload => JSON.stringify(payload.messages[0]).includes("MISSION")), "le worker a bien appelé Claude");
  // Dans un tour, seule la suite part ; le résultat de la cellule y est.
  assert.deepEqual(payloads[1]!.thread, { type: "continue", previous_message_id: "msg_essai" });
  assert.match(JSON.stringify(payloads[1]!.messages), /tool_result.*\[stdout\]\\n42/);
  const resent = payloads.find(payload => payload.thread?.type === "create" && JSON.stringify(payload.messages).includes("délègue"))!;
  const blocks = resent.messages.flatMap(message => typeof message.content === "string" ? [] : message.content);
  assert.deepEqual(["thinking", "tool_use", "tool_result"].map(type => blocks.filter(block => block.type === type).length), [1, 1, 1], "tout l'historique est renvoyé");
  assert.equal(blocks.find(block => block.type === "thinking")?.signature, "c2lnbmF0dXJl", "la réflexion signée est renvoyée telle quelle");
  assert.equal(resent.messages.at(-1)?.output_config?.effort, "max");
  // Octave ajoute des rappels passagers et compacte : sans `drop_block`, Anthropic refuse une réflexion dont le contexte précédent a changé.
  assert.deepEqual((resent.thinking as { block_binding?: unknown }).block_binding, { prefix_mismatch_behavior: "drop_block" });
  const usage = access.providerUsage().providers.find(provider => provider.id === "anthropic")?.models[0];
  const answered = payloads.length - 1;
  assert.deepEqual([usage?.model, usage?.calls, usage?.cacheRead, usage?.cacheWrite], ["claude-opus-5-6", answered, 30 * answered, 50 * answered]);
});
