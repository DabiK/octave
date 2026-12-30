import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { createEngineControl } from "../src/engine/control.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import { choiceFlags, launchSettings } from "../gui/server/launch.ts";
import { createModelAccess, DEFAULT_DECISION_MODEL, SUGGESTED_MODELS } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const key = "cle-d-essai-0123456789abcdef";
const signal = () => new AbortController().signal;
/** Fournisseurs ouverts par une clé seule : où part la clé quand Octave la vérifie, et quels refus le fournisseur renvoie. */
const PROVIDERS = [
  { id: "openrouter", name: "OpenRouter", env: "OPENROUTER_API_KEY", model: "openrouter/anthropic/claude-opus-5.6", header: "authorization", value: `Bearer ${key}`,
    // Le catalogue d'OpenRouter est public : il répond 200 à n'importe quelle clé.
    probe: "https://openrouter.ai/api/v1/key", denied: [401, 403], unverified: [400, 500], origin: "https://openrouter.ai" },
  { id: "google", name: "Gemini", env: "GEMINI_API_KEY", model: "google/gemini-4-argon", header: "x-goog-api-key", value: key,
    probe: "https://generativelanguage.googleapis.com/v1beta/models", denied: [400, 401, 403], unverified: [500], origin: "https://generativelanguage.googleapis.com" },
  { id: "xai", name: "Grok", env: "XAI_API_KEY", model: "xai/grok-4.7", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.x.ai/v1/models", denied: [400, 401, 403], unverified: [500], origin: "https://api.x.ai" },
  { id: "mistral", name: "Mistral", env: "MISTRAL_API_KEY", model: "mistral/mistral-large-4", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.mistral.ai/v1/models", denied: [401, 403], unverified: [400, 500], origin: "https://api.mistral.ai" },
  // 401 seul refuse une clé : Groq répond 403 à une bonne clé depuis un réseau qu'il bloque, et une clé restreinte peut ne pas lire le catalogue.
  // Le catalogue de Hugging Face est public : seule la description du compte vérifie sa clé.
  { id: "deepseek", name: "DeepSeek", env: "DEEPSEEK_API_KEY", model: "deepseek/deepseek-v4-pro", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.deepseek.com/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.deepseek.com" },
  { id: "groq", name: "Groq", env: "GROQ_API_KEY", model: "groq/openai/gpt-oss-120b", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.groq.com/openai/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.groq.com" },
  { id: "cerebras", name: "Cerebras", env: "CEREBRAS_API_KEY", model: "cerebras/gpt-oss-120b", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.cerebras.ai/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.cerebras.ai" },
  { id: "fireworks", name: "Fireworks", env: "FIREWORKS_API_KEY", model: "fireworks/accounts/fireworks/models/kimi-k3", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.fireworks.ai/inference/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.fireworks.ai" },
  { id: "huggingface", name: "Hugging Face", env: "HF_TOKEN", model: "huggingface/moonshotai/Kimi-K2.7-Code", header: "authorization", value: `Bearer ${key}`,
    probe: "https://huggingface.co/api/whoami-v2", denied: [401], unverified: [400, 403, 500], origin: "https://router.huggingface.co" },
  { id: "vercel-ai-gateway", name: "Vercel AI Gateway", env: "AI_GATEWAY_API_KEY", model: "vercel-ai-gateway/zai/glm-5.3", header: "authorization", value: `Bearer ${key}`,
    probe: "https://ai-gateway.vercel.sh/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://ai-gateway.vercel.sh" },
  { id: "moonshotai", name: "Moonshot AI", env: "MOONSHOT_API_KEY", model: "moonshotai/kimi-k2.7-code", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.moonshot.ai/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.moonshot.ai" },
  { id: "kimi-coding", name: "Kimi For Coding", env: "KIMI_API_KEY", model: "kimi-coding/kimi-for-coding", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.kimi.com/coding/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.kimi.com" },
  { id: "minimax", name: "MiniMax", env: "MINIMAX_API_KEY", model: "minimax/MiniMax-M3", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.minimax.io/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.minimax.io" },
  { id: "zai", name: "Z.AI", env: "ZAI_API_KEY", model: "zai/glm-5.3", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.z.ai/api/coding/paas/v4/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.z.ai" },
  { id: "xiaomi", name: "Xiaomi MiMo", env: "XIAOMI_API_KEY", model: "xiaomi/mimo-v2.6-pro", header: "authorization", value: `Bearer ${key}`,
    probe: "https://api.xiaomimimo.com/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://api.xiaomimimo.com" },
  { id: "opencode", name: "OpenCode Zen", env: "OPENCODE_ZEN_API_KEY", model: "opencode/kimi-k3.1-pro", header: "authorization", value: `Bearer ${key}`,
    probe: "https://opencode.ai/inference/openai/v1/models", denied: [401], unverified: [400, 403, 500], origin: "https://opencode.ai" },
] as const;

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
function folder(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "octave-fournisseurs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

for (const provider of PROVIDERS) {
  test(`${provider.name} : vérifier une clé n'interroge que ce fournisseur`, async t => {
    let status = 200;
    const requests = network(t, () => Response.json({ data: [] }, { status }));
    const access = createModelAccess({ [provider.env]: ` ${key} `, OPENAI_API_KEY: "test-openai", ANTHROPIC_API_KEY: "test-claude" });
    const model = access.resolve(provider.model);
    const expected = [[200, "verified"], ...provider.denied.map(code => [code, "denied"]), ...provider.unverified.map(code => [code, "unverified"])] as [number, string][];
    for (const [code, state] of expected) {
      status = code;
      const check = await access.verifyAccess(model, signal());
      assert.equal(check.state, state, `verifyAccess ${code}`);
      if (state === "denied") {
        assert.match(check.note!, new RegExp(`Access denied for ${provider.id}\\. Check ${provider.env}`));
        assert.ok(!check.note!.includes(key));
      }
      assert.equal(await access.probeKey(provider.id, ` ${key} `), state, `probeKey ${code}`);
    }
    assert.equal(requests.length, expected.length * 2);
    for (const request of requests) {
      assert.equal(request.method, "GET");
      assert.equal(request.url, provider.probe, "la clé ne passe jamais dans l'adresse");
      assert.equal(request.headers.get(provider.header), provider.value);
    }
  });

  test(`${provider.name} : une clé s'enregistre, ouvre ses modèles et se retire`, async t => {
    const directory = join(folder(t), "reglages"), secrets: string[] = [];
    const requests = network(t, () => new Response("{}", { status: 500 }));
    const access = createModelAccess({}, await createModelAuth(directory, values => secrets.push(...values)));
    await access.initialize();
    const connection = async () => (await access.providers()).find(item => item.id === provider.id);
    assert.deepEqual(await connection(), { id: provider.id, name: provider.name, method: "key", connection: "none" });
    assert.throws(() => access.resolve(provider.model), new RegExp(`${provider.env} is missing`));
    await access.setKey(provider.id, ` ${key}\n`);
    assert.equal((await connection())?.connection, "key");
    assert.equal(`${provider.id}/${access.resolve(provider.model).id}`, provider.model);
    assert.deepEqual([...new Set(access.list({ configuredOnly: true }).map(model => model.provider))], [provider.id]);
    assert.ok(access.list({ configuredOnly: true }).some(model => `${model.provider}/${model.id}` === SUGGESTED_MODELS[provider.id]), "le modèle proposé est au catalogue");
    assert.equal(JSON.parse(readFileSync(join(directory, "auth.json"), "utf8"))[provider.id].key, key);
    assert.ok(secrets.includes(key), "la clé est masquée dans le journal dès son enregistrement");
    await access.forget(provider.id);
    assert.equal((await connection())?.connection, "none");
    assert.throws(() => access.resolve(provider.model), new RegExp(`${provider.env} is missing`));
    const environment = createModelAccess({ [provider.env]: key });
    assert.equal((await environment.providers()).find(item => item.id === provider.id)?.connection, "environment");
    // Ni connexion par abonnement, ni accès sous le mode réservé à ChatGPT.
    await assert.rejects(access.login(provider.id, { signal: signal(), prompt: async () => key, notify() {} }), /Usage: \/login/);
    assert.throws(() => createModelAccess({}, { oauthOnly: true }).resolve(provider.model), /ChatGPT mode/);
    assert.deepEqual(requests, []);
  });

  test(`${provider.name} : un appel part chez ce fournisseur avec sa seule clé`, async t => {
    const requests = network(t, () => Response.json({ error: { message: "réponse d'essai", code: 400 } }, { status: 400 }));
    const access = createModelAccess({ [provider.env]: key, OPENAI_API_KEY: "test-openai", ANTHROPIC_API_KEY: "test-claude", OPENCODE_GO_API_KEY: "test-go" });
    const events = await access.stream(access.resolve(provider.model), normalizeContext({ messages: [{ role: "user", content: "bonjour", timestamp: 0 }] }), { maxRetries: 0 });
    assert.equal((await events.result()).stopReason, "error");
    assert.ok(requests.length > 0);
    for (const request of requests) {
      assert.equal(new URL(request.url).origin, provider.origin);
      assert.ok(!request.url.includes(key));
      assert.ok([...request.headers.values()].some(value => value === key || value === `Bearer ${key}`));
      assert.ok(![...request.headers.values()].some(value => /test-(openai|claude|go)/.test(value)));
    }
  });
}

test("OpenRouter : les variantes par lot restent hors des listes, mais un modèle nommé se résout", async () => {
  const access = createModelAccess({ OPENROUTER_API_KEY: key });
  const listed = [access.list(), access.list({ configuredOnly: true }), await access.availableWorkers!()];
  for (const models of listed) {
    assert.ok(models.some(model => model.id === "anthropic/claude-opus-5.6"));
    assert.ok(!models.some(model => model.id.endsWith(":batch")));
  }
  assert.equal(access.resolve("openrouter/anthropic/claude-opus-5.5:batch").id, "anthropic/claude-opus-5.5:batch");
});

test("Vercel AI Gateway : les variantes par lot restent hors des listes, mais un modèle nommé se résout", async () => {
  const access = createModelAccess({ AI_GATEWAY_API_KEY: key });
  for (const models of [access.list(), access.list({ configuredOnly: true }), await access.availableWorkers!()]) {
    const ids = models.filter(model => model.provider === "vercel-ai-gateway").map(model => model.id);
    assert.ok(ids.includes("anthropic/claude-opus-5.6"));
    assert.deepEqual(ids.filter(id => id.endsWith("-batch")), []);
  }
  assert.equal(access.resolve("vercel-ai-gateway/anthropic/claude-opus-5.6-batch").id, "anthropic/claude-opus-5.6-batch");
});

test("OpenCode Zen et OpenCode Go ont chacun leur clé : l'une n'ouvre pas l'autre", async t => {
  const connections = async (access: ReturnType<typeof createModelAccess>) => {
    await access.initialize();
    const states = await access.providers();
    return ["opencode-go", "opencode"].map(id => states.find(provider => provider.id === id)?.connection);
  };
  // Zen se paie à l'usage : une clé posée pour Go ne doit pas l'ouvrir en silence.
  for (const name of ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"] as const) assert.deepEqual(await connections(createModelAccess({ [name]: key })), ["environment", "none"], name);
  assert.deepEqual(await connections(createModelAccess({ OPENCODE_ZEN_API_KEY: key })), ["none", "environment"]);
  const saved = createModelAccess({}, await createModelAuth(join(folder(t), "reglages")));
  await saved.setKey("opencode", key);
  assert.deepEqual(await connections(saved), ["none", "key"]);
  assert.throws(() => saved.resolveClassifier(DEFAULT_DECISION_MODEL), /OPENCODE_GO_API_KEY or OPENCODE_API_KEY is missing/);
  assert.equal(saved.resolveClassifier("opencode/jev-1.14").provider, "opencode");
});

test("changer une clé de fournisseur signale les sessions ouvertes avec l'ancienne", t => {
  const settings = (environment: Record<string, string>) => launchSettings({ environment, envFile: join(folder(t), "absent"), flags: [] });
  for (const { env } of PROVIDERS) assert.notEqual(settings({ [env]: key }), settings({}), env);
});

test("OpenRouter : un identifiant à deux barres tient dans les réglages et les favoris", async t => {
  const root = folder(t), authDirectory = join(root, "reglages");
  network(t, () => Response.json({ data: {} }));
  const access = createModelAccess({ OPENROUTER_API_KEY: key }, await createModelAuth(authDirectory));
  await access.initialize();
  const selector = "openrouter/anthropic/claude-opus-5.6";
  const session = await AgentSession.start(access, selector, undefined, { cwd: root });
  try {
    const control = createEngineControl({ access, session: () => session, authDirectory, signal: signal() });
    await control.setDefault({ model: selector });
    await control.setFavorite!(selector, true);
    const settings = await control.settings();
    assert.deepEqual([settings.model, settings.available, settings.defaults.model, settings.favoriteModels], [selector, true, selector, [selector]]);
    assert.ok(settings.models.some(model => model.id === selector && model.provider === "openrouter" && model.connected));
    assert.deepEqual(settings.models.filter(model => model.suggested && model.connected).map(model => model.id), [SUGGESTED_MODELS.openrouter]);
  } finally { await session.close(); }
});

test("chaque modèle proposé passe les contrôles de la page : filtre des enfants, favori et nouvelle session", () => {
  const models = createModelAccess({}).list().map(model => `${model.provider}/${model.id}`);
  // OpenRouter nomme des variantes (`:free`) et des alias (`~anthropic/…-latest`).
  assert.ok(models.some(id => id.endsWith(":free")) && models.some(id => id.startsWith("openrouter/~")));
  const command = (value: object) => parseCommand(JSON.stringify({ id: "a", ...value })) as { type: string };
  const starts = (id: string) => { try { return choiceFlags([], { model: id }).includes(id); } catch { return false; } };
  assert.deepEqual(models.filter(id => command({ type: "set_favorite", model: id, favorite: true }).type !== "set_favorite"), []);
  assert.deepEqual(models.filter(id => !starts(id)), []);
  assert.equal(command({ type: "set_worker_filter", allow: models, crossProvider: true, expected: { allow: models, crossProvider: false } }).type, "set_worker_filter");
  for (const id of ["sans-fournisseur", "openrouter/", "openrouter/a b", "openrouter/a\nb"]) {
    assert.notEqual(command({ type: "set_favorite", model: id, favorite: true }).type, "set_favorite", id);
    assert.equal(starts(id), false, id);
  }
});

test("OpenRouter : un modèle de décision nommé répond avec la clé OpenRouter, sans changer le défaut", async t => {
  const requests = network(t, () => Response.json({ id: "decision-1", usage: { input_tokens: 42, output_tokens: 3 },
    answers: { nature: { type: "choice", choice: "bug", probabilities: { bug: 0.9, question: 0.1 }, confidence: 0.9 } } }));
  const access = createModelAccess({ OPENROUTER_API_KEY: key });
  const model = access.resolveClassifier("openrouter/typesafe/jev-1.14");
  const result = await access.classify(model, { state: { titre: "plantage" }, questions: { nature: { type: "choice", instructions: "Choisir", criteria: { bug: "un défaut", question: "une question" } } } });
  assert.equal(result.stopReason, "stop");
  assert.deepEqual(requests.map(request => [new URL(request.url).origin, request.headers.get("authorization")]), [["https://openrouter.ai", `Bearer ${key}`]]);
  assert.throws(() => access.resolveClassifier(DEFAULT_DECISION_MODEL), /OPENCODE_GO_API_KEY or OPENCODE_API_KEY is missing/);
});

/** Réponse en flux de l'API Chat Completions. */
function completion(delta: object, finish: string): Response {
  const chunk = (body: object) => `data: ${JSON.stringify({ id: "gen-essai", object: "chat.completion.chunk", created: 1, model: "deepseek/deepseek-v4.1-flash", ...body })}\n\n`;
  return new Response(chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] })
    + chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0123, is_byok: false } })
    + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}

test("un agent OpenRouter exécute Python et compte son usage", { timeout: 30_000 }, async t => {
  const payloads: { model: string; messages: { role: string; content?: unknown }[] }[] = [];
  const requests = network(t, async request => {
    const payload = await request.json() as typeof payloads[number];
    payloads.push(payload);
    return payload.messages.at(-1)?.role === "tool" ? completion({ content: "fini" }, "stop")
      : completion({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "python_repl", arguments: JSON.stringify({ code: "print(6 * 7)" }) } }] }, "tool_calls");
  });
  const access = createModelAccess({ OPENROUTER_API_KEY: key });
  const session = await AgentSession.start(access, SUGGESTED_MODELS.openrouter, undefined, { cwd: folder(t) });
  try { assert.equal(await session.runTurn("calcule"), "fini"); } finally { await session.close(); }
  assert.ok(requests.every(request => request.url === "https://openrouter.ai/api/v1/chat/completions" && request.headers.get("authorization") === `Bearer ${key}`));
  assert.deepEqual(payloads.map(payload => payload.model), ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash"]);
  assert.match(JSON.stringify(payloads[1]!.messages.at(-1)), /42/);
  const usage = access.providerUsage().providers.find(provider => provider.id === "openrouter")?.models[0];
  assert.deepEqual([usage?.model, usage?.calls, usage?.output], ["deepseek/deepseek-v4.1-flash", 2, 40]);
});
