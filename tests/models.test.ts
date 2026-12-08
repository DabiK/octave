import { normalizeContext } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import test from "node:test";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const openaiModel = "openai/gpt-4.1-mini";
const goModel = "opencode-go/deepseek-v4-pro";

test("catalogues locaux et clés propres à OpenAI / OpenCode Go, sans choix implicite", () => {
  assert.equal(DEFAULT_MODEL, "opencode-go/deepseek-v4.1-flash");
  const empty = createModelAccess();
  assert.ok(empty.list().some(model => `${model.provider}/${model.id}` === goModel));
  assert.ok(empty.list().some(model => model.id === "deepseek-v4.1-flash"));
  assert.deepEqual(empty.list({ configuredOnly: true }), []);
  assert.throws(() => empty.resolve(goModel), /OPENCODE_GO_API_KEY ou OPENCODE_API_KEY absente/);
  assert.throws(() => empty.resolve(openaiModel), /OPENAI_API_KEY absente/);
  assert.throws(() => empty.resolve("anthropic/claude"), /Fournisseur non configuré/);
  assert.throws(() => empty.resolve("opencode-go/not-a-model"), /Modèle inconnu/);
  const goOnly = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
  assert.equal(goOnly.resolve(goModel).provider, "opencode-go");
  assert.equal(goOnly.resolve("opencode-go/deepseek-v4.1-flash").id, "deepseek-v4.1-flash");
  assert.throws(() => goOnly.resolve(openaiModel), /OPENAI_API_KEY absente/);
  assert.ok(goOnly.list({ configuredOnly: true }).every(model => model.provider === "opencode-go"));
  const openaiOnly = createModelAccess({ OPENAI_API_KEY: "test-openai" });
  assert.equal(openaiOnly.resolve("gpt-4.1-mini").provider, "openai");
  assert.throws(() => openaiOnly.resolve(goModel), /OPENCODE_GO_API_KEY ou OPENCODE_API_KEY absente/);
});

test("streamSimple natif transmet la bonne clé et le sessionId OpenCode sans réseau", async context => {
  const requests: Request[] = [];
  // Interception complète du transport avant le SDK ; aucune clé réelle ni requête réseau.
  context.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    requests.push(new Request(input, init));
    return new Response(JSON.stringify({ error: { message: "controlled-test-response", type: "test_error" } }), {
      status: 400, headers: { "content-type": "application/json" },
    });
  });
  const configurations = [
    { env: { OPENAI_API_KEY: "test-openai", OPENCODE_GO_API_KEY: "test-go-priority", OPENCODE_API_KEY: "test-go-fallback" }, selector: goModel, key: "test-go-priority" },
    { env: { OPENAI_API_KEY: "test-openai", OPENCODE_GO_API_KEY: "test-go-priority", OPENCODE_API_KEY: "test-go-fallback" }, selector: openaiModel, key: "test-openai" },
    { env: { OPENCODE_API_KEY: "test-go-fallback" }, selector: goModel, key: "test-go-fallback" },
    { env: { OPENCODE_GO_API_KEY: "  ", OPENCODE_API_KEY: "test-go-fallback" }, selector: goModel, key: "test-go-fallback" },
  ];
  for (const [index, configuration] of configurations.entries()) {
    const access = createModelAccess(configuration.env);
    const model = access.resolve(configuration.selector);
    const events = await access.stream(model, normalizeContext({ messages: [{ role: "user", content: "routing-test", timestamp: 0 }] }), {
      sessionId: `test-session-${index}`, maxRetries: 0, apiKey: "must-not-override-provider-key",
    });
    assert.equal((await events.result()).stopReason, "error");
    assert.equal(requests.length, index + 1);
    const request = requests[index]!;
    assert.equal(request.headers.get("authorization"), `Bearer ${configuration.key}`);
    const payload = JSON.parse(await request.text());
    assert.equal(payload.model, model.id);
    if (model.provider === "opencode-go") {
      assert.equal(request.url, "https://opencode.ai/inference/go/openai/v1/chat/completions");
      assert.equal(request.headers.get("x-opencode-session"), `test-session-${index}`);
      assert.equal(payload.max_tokens, model.maxTokens);
      assert.ok(payload.max_tokens > 8192);
    } else assert.equal(new URL(request.url).hostname, "api.openai.com");
  }
});

test("AgentSession refuse les clés manquantes avant de lancer un kernel", async () => {
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
  await assert.rejects(AgentSession.start(access, openaiModel), /OPENAI_API_KEY absente/);
  await assert.rejects(AgentSession.start(createModelAccess({ OPENAI_API_KEY: "test-openai" }), goModel), /OPENCODE_GO_API_KEY ou OPENCODE_API_KEY absente/);
});

test("budgets explicites 1000 et 9000 transmis sans plafond artificiel de sortie", async t => {
  const budgets: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(await new Request(input, init).text()); budgets.push(body.max_tokens);
    return new Response(JSON.stringify({ error: { message: "controlled" } }), { status: 400, headers: { "content-type": "application/json" } });
  });
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
  const model = access.resolve(DEFAULT_MODEL);
  for (const maxTokens of [1000, 9000]) {
    const stream = await access.stream(model, normalizeContext({ messages: [{ role: "user", content: "summary-budget", timestamp: 0 }] }), { maxTokens, maxRetries: 0 });
    await stream.result();
  }
  assert.deepEqual(budgets, [1000, 9000]);
});

test("timeout SDK natif : garde avant en-têtes, pas deadline globale du flux SSE", async t => {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  let transportSignal: AbortSignal | undefined;
  const encoder = new TextEncoder();
  t.mock.method(globalThis, "fetch", async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    transportSignal = init?.signal ?? undefined;
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), {
      headers: { "content-type": "text/event-stream" },
    });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
    const model = access.resolve(DEFAULT_MODEL);
    const stream = await access.stream(model, normalizeContext({ messages: [{ role: "user", content: "offline SSE", timestamp: 0 }] }), { maxRetries: 0 });
    const iterator = stream[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value?.type, "start"); // Headers already received, body still open.
    t.mock.timers.tick(600_001);
    assert.equal(transportSignal?.aborted, false);
    const chunk = { id: "test", object: "chat.completion.chunk", created: 0, model: model.id,
      choices: [{ index: 0, delta: { role: "assistant", content: "complete" }, finish_reason: "stop" }] };
    body.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`));
    body.close();
    for await (const _event of { [Symbol.asyncIterator]: () => iterator }) { /* Drain the native parser. */ }
    assert.equal((await stream.result()).stopReason, "stop");
  } finally { t.mock.timers.reset(); }
});
