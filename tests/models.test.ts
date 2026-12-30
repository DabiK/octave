import { InMemoryCredentialStore, isModelType, normalizeContext } from "@earendil-works/pi-ai";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { createModelAccess, DEFAULT_DECISION_MODEL, DEFAULT_MODEL } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const openaiModel = "openai/gpt-4.1-mini";
const goModel = "opencode-go/deepseek-v4-pro";

test("catalogues locaux et clés propres à OpenAI / OpenCode Go, sans choix implicite", () => {
  assert.equal(DEFAULT_MODEL, "opencode-go/deepseek-v4.1-flash");
  const empty = createModelAccess();
  assert.ok(empty.list().some(model => `${model.provider}/${model.id}` === goModel));
  assert.ok(empty.list().some(model => model.id === "deepseek-v4.1-flash"));
  assert.deepEqual(empty.list({ configuredOnly: true }), []);
  assert.throws(() => empty.resolve(goModel), /Missing OPENCODE_GO_API_KEY or OPENCODE_API_KEY/);
  assert.throws(() => empty.resolve(openaiModel), /OPENAI_API_KEY is missing/);
  assert.throws(() => empty.resolve("cohere/large"), /Provider cohere is not configured\. Supported providers: anthropic, cerebras, deepseek, fireworks, github-copilot, google, groq, huggingface, kimi-coding, minimax, mistral, moonshotai, ollama, openai, openai-codex, opencode, opencode-go, openrouter, vercel-ai-gateway, xai, xiaomi, zai\./);
  assert.throws(() => empty.resolve("opencode-go/not-a-model"), /Unknown model/);
  const goOnly = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
  assert.equal(goOnly.resolve(goModel).provider, "opencode-go");
  assert.equal(goOnly.resolve("opencode-go/deepseek-v4.1-flash").id, "deepseek-v4.1-flash");
  assert.throws(() => goOnly.resolve(openaiModel), /OPENAI_API_KEY is missing/);
  assert.ok(goOnly.list({ configuredOnly: true }).every(model => model.provider === "opencode-go"));
  const openaiOnly = createModelAccess({ OPENAI_API_KEY: "test-openai" });
  assert.equal(openaiOnly.resolve("gpt-4.1-mini").provider, "openai");
  assert.throws(() => openaiOnly.resolve(goModel), /Missing OPENCODE_GO_API_KEY or OPENCODE_API_KEY/);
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
  await assert.rejects(AgentSession.start(access, openaiModel), /OPENAI_API_KEY is missing/);
  await assert.rejects(AgentSession.start(createModelAccess({ OPENAI_API_KEY: "test-openai" }), goModel), /Missing OPENCODE_GO_API_KEY or OPENCODE_API_KEY/);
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

const decisionModel = "opencode-go/jev-1.14";
const selectorOf = (model: { provider: string; id: string }) => `${model.provider}/${model.id}`;
const noNetwork = (t: TestContext) => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    requests.push(new Request(input).url);
    return new Response("{}", { status: 500 });
  });
  return requests;
};

test("Les modèles de décision restent hors de la liste des modèles d'agent", async t => {
  const requests = noNetwork(t);
  assert.equal(DEFAULT_DECISION_MODEL, decisionModel);
  const goOnly = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
  for (const models of [goOnly.list(), goOnly.list({ configuredOnly: true })]) {
    assert.ok(models.length > 0);
    assert.ok(models.every(model => isModelType(model, "chat")));
    assert.ok(!models.some(model => ["opencode-go/jev-1.14", "opencode-go/gemini-decision-1", "opencode-go/gpt-6-luna-decision"].includes(selectorOf(model))));
  }
  const all = await goOnly.listClassifiers();
  assert.ok(all.every(model => isModelType(model, "classifier")));
  assert.ok(all.some(model => selectorOf(model) === "openai/gpt-6-luna"), "catalogue complet sans configuredOnly");
  const available = (await goOnly.listClassifiers({ configuredOnly: true })).map(selectorOf);
  assert.ok(available.includes(decisionModel));
  assert.ok(!available.some(selector => selector.startsWith("openai/")), "aucun modèle openai sans accès OpenAI");
  assert.deepEqual((await createModelAccess().listClassifiers({ configuredOnly: true })).map(selectorOf), []);
  assert.deepEqual(requests, []);
});

test("Une connexion ChatGPT ne propose pas de modèle de décision OpenAI", async t => {
  const requests = noNetwork(t);
  const oauth: OAuthCredential = { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 3_600_000 };
  const credentials = new InMemoryCredentialStore();
  await credentials.modify("openai", async () => oauth);
  const chatgpt = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" }, { credentials });
  await chatgpt.initialize();
  assert.ok(chatgpt.list({ configuredOnly: true }).some(model => model.provider === "openai"), "la connexion ChatGPT ouvre bien le chat OpenAI");
  const available = (await chatgpt.listClassifiers({ configuredOnly: true })).map(selectorOf);
  assert.ok(available.includes(decisionModel));
  assert.ok(!available.some(selector => selector.startsWith("openai/")), available.join(", "));
  // Témoin : une clé OpenAI donne accès au point d'accès des décisions.
  const withKey = (await createModelAccess({ OPENAI_API_KEY: "test-openai" }).listClassifiers({ configuredOnly: true })).map(selectorOf);
  assert.ok(withKey.includes("openai/gpt-6-luna"));
  assert.deepEqual(requests, []);
});

test("Un modèle de décision ne peut pas conduire un agent", () => {
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go", OPENAI_API_KEY: "test-openai" });
  for (const selector of [decisionModel, "opencode-go/gemini-decision-1"]) {
    assert.throws(() => access.resolve(selector), new RegExp(`${selector.replace(/[./]/g, "\\$&")} is a decision model and cannot run an agent\\. Use decide\\(…\\) from Python\\.`));
    assert.throws(() => access.resolve(selector, { requireAuth: false }), /decision model/);
  }
  assert.throws(() => createModelAccess().resolve(decisionModel, { requireAuth: false }), /decision model/);
  // Un identifiant présent dans les deux catalogues reste un modèle de chat pour un agent.
  assert.equal(access.resolve("openai/gpt-6-luna").provider, "openai");
  assert.throws(() => access.resolve("opencode-go/not-a-model"), /Unknown model in the Pi catalog/);
});

test("decide n'accepte qu'un modèle de décision", () => {
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" });
  const model = access.resolveClassifier(decisionModel);
  assert.equal(selectorOf(model), decisionModel);
  assert.ok(isModelType(model, "classifier"));
  assert.throws(() => access.resolveClassifier("opencode-go/deepseek-v4.1-flash"),
    /opencode-go\/deepseek-v4\.1-flash is a chat model\. decide only accepts a decision model\. See await decide\.models\(\)\./);
  assert.throws(() => access.resolveClassifier("opencode-go/inconnu"), /Unknown decision model in the Pi catalog: opencode-go\/inconnu\. See await decide\.models\(\)\./);
  assert.throws(() => access.resolveClassifier("jev-1.14"), /provider\/id/);
  assert.throws(() => access.resolveClassifier("cohere/jev"), /Provider cohere is not configured/);
  assert.throws(() => access.resolveClassifier("anthropic/claude-opus-5-5"), /is a chat model\. decide only accepts a decision model/);
  // Accès contrôlé comme pour resolve, avec un message propre à decide.
  assert.throws(() => access.resolveClassifier("openai/gpt-6-luna"), /OPENAI_API_KEY is missing/);
  assert.equal(access.resolveClassifier("openai/gpt-6-luna", { requireAuth: false }).type, "classifier");
  assert.throws(() => createModelAccess().resolveClassifier(decisionModel), /OPENCODE_GO_API_KEY or OPENCODE_API_KEY is missing/);
});

test("Sans accès, decide nomme le modèle, le fournisseur et la clé, sans conseil réservé aux agents", () => {
  const refusal = (access: ReturnType<typeof createModelAccess>, selector: string) => {
    try { access.resolveClassifier(selector); } catch (error) { return (error as Error).message; }
    return assert.fail(`${selector} accepté sans accès`);
  };
  const go = refusal(createModelAccess(), decisionModel);
  assert.equal(go, "decide: opencode-go/jev-1.14 unavailable: OPENCODE_GO_API_KEY or OPENCODE_API_KEY is missing for provider opencode-go. See await decide.models().");
  const openai = refusal(createModelAccess({ OPENCODE_GO_API_KEY: "test-go" }), "openai/gpt-6-luna");
  assert.equal(openai, "decide: openai/gpt-6-luna unavailable: OPENAI_API_KEY is missing for provider openai. A ChatGPT account does not grant access to decision models. See await decide.models().");
  // Mode ChatGPT (--chatgpt) : la ligne de commande n'y lit aucune clé.
  const chatGPT = refusal(createModelAccess({}, { oauthOnly: true }), decisionModel);
  assert.equal(chatGPT, "decide: opencode-go/jev-1.14 unavailable: ChatGPT mode ignores API keys, including OPENCODE_GO_API_KEY or OPENCODE_API_KEY for provider opencode-go. See await decide.models().");
  for (const message of [go, openai, chatGPT]) assert.doesNotMatch(message, /\/model|\/login/);
});

test("Un appel de décision est compté dans l'usage du fournisseur", async t => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    requests.push(new Request(input, init));
    return Response.json({ id: "decision-1", usage: { input_tokens: 42, output_tokens: 3 },
      answers: { nature: { type: "choice", choice: "bug", probabilities: { bug: 0.9, question: 0.1 }, confidence: 0.9 }, spam: { type: "noul", noul: 0.05 } } },
    { headers: { "x-ratelimit-remaining-requests": "99", "x-ratelimit-limit-requests": "100" } });
  });
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" }, { retry: { maxRetries: 0 } });
  const model = access.resolveClassifier(decisionModel);
  const seen: number[] = [];
  const result = await access.classify(model, { state: { ticket: "plantage au démarrage" }, questions: {
    nature: { type: "choice", instructions: "Classe le ticket.", criteria: { bug: "Un défaut", question: "Une question" } },
    spam: { type: "bool", instructions: "Spam ?", criteria: { true: "oui", false: "non" } },
  } }, { onResponse: response => { seen.push(response.status); } });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.deepEqual(result.answers.spam, { type: "bool", probability: 0.05 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, "https://opencode.ai/inference/go/systemone/v1/systemone");
  assert.equal(requests[0]!.headers.get("authorization"), "Bearer test-go");
  assert.deepEqual(seen, [200], "le rappel onResponse de l'appelant reste servi");
  const go = access.providerUsage().providers.find(provider => provider.id === "opencode-go");
  assert.deepEqual(go?.models, [{ model: "jev-1.14", calls: 1, input: 42, output: 3, cacheRead: 0, cacheWrite: 0 }]);
  assert.equal(go?.limits?.windows.find(window => window.id === "requests")?.remaining, 99);
});
