import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { TestContext } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";

const SHELL = {
  OPENAI_CUSTOM_HEADERS: "X-Passerelle-O: jeton-o\nAuthorization: Bearer jeton-auth-o\nligne sans deux-points",
  ANTHROPIC_CUSTOM_HEADERS: "X-Passerelle-A: jeton-a\nx-api-key: jeton-auth-a",
  OPENAI_ORG_ID: "org-essai", OPENAI_PROJECT_ID: "proj-essai",
  GOOGLE_GENAI_USE_VERTEXAI: "true", GOOGLE_GENAI_USE_ENTERPRISE: "true",
};
const before = Object.keys(SHELL).map(name => [name, process.env[name]] as const);
after(() => { for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value; });

const keys = { OPENAI_API_KEY: "cle-openai-0123456789", ANTHROPIC_API_KEY: "cle-anthropic-0123456789", OPENCODE_API_KEY: "cle-opencode-0123456789",
  OPENROUTER_API_KEY: "cle-openrouter-0123456789", GEMINI_API_KEY: "cle-google-0123456789", XAI_API_KEY: "cle-xai-0123456789", MISTRAL_API_KEY: "cle-mistral-0123456789",
  DEEPSEEK_API_KEY: "cle-deepseek-0123456789", GROQ_API_KEY: "cle-groq-0123456789", CEREBRAS_API_KEY: "cle-cerebras-0123456789", FIREWORKS_API_KEY: "cle-fireworks-0123456789", HF_TOKEN: "cle-huggingface-0123456789", AI_GATEWAY_API_KEY: "cle-vercel-ai-gateway-0123456789", MOONSHOT_API_KEY: "cle-moonshotai-0123456789", KIMI_API_KEY: "cle-kimi-coding-0123456789", MINIMAX_API_KEY: "cle-minimax-0123456789", ZAI_API_KEY: "cle-zai-0123456789", XIAOMI_API_KEY: "cle-xiaomi-0123456789", OPENCODE_ZEN_API_KEY: "cle-opencode-zen-0123456789" };
const copilot = "tid=essai-copilot;proxy-ep=proxy.individual.githubcopilot.com;";
const own: Record<string, string> = { "opencode-go": keys.OPENCODE_API_KEY, openrouter: keys.OPENROUTER_API_KEY, google: keys.GEMINI_API_KEY,
  xai: keys.XAI_API_KEY, mistral: keys.MISTRAL_API_KEY, "github-copilot": copilot,
  deepseek: keys.DEEPSEEK_API_KEY, groq: keys.GROQ_API_KEY, cerebras: keys.CEREBRAS_API_KEY, fireworks: keys.FIREWORKS_API_KEY, huggingface: keys.HF_TOKEN, "vercel-ai-gateway": keys.AI_GATEWAY_API_KEY, moonshotai: keys.MOONSHOT_API_KEY, "kimi-coding": keys.KIMI_API_KEY, minimax: keys.MINIMAX_API_KEY, zai: keys.ZAI_API_KEY, xiaomi: keys.XIAOMI_API_KEY, opencode: keys.OPENCODE_ZEN_API_KEY };

/** Une connexion Copilot enregistrée, sans fichier. */
function copilotLogin(): CredentialStore {
  const login: Credential = { type: "oauth", access: copilot, refresh: "ghu_essai", expires: Date.now() + 3_600_000 };
  return { read: async provider => provider === "github-copilot" ? login : undefined, list: async () => [{ providerId: "github-copilot", type: "oauth" }],
    modify: async () => login, delete: async () => {} };
}

/** Un shell qui porte ces variables, vides si le test ne les donne pas, et un réseau simulé. `call` rend l'adresse et les en-têtes d'un appel au modèle. */
function shell(t: TestContext, variables: Partial<typeof SHELL> = SHELL) {
  for (const name of Object.keys(SHELL)) process.env[name] = "";
  Object.assign(process.env, variables);
  let sent: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    sent.push(new Request(input, init));
    return Response.json({ error: { message: "réponse d'essai" } }, { status: 400 });
  });
  const access = createModelAccess(keys, { credentials: copilotLogin() });
  const call = async (model: ReturnType<typeof access.resolve>, headers?: Record<string, string | null>) => {
    sent = [];
    const events = await access.stream(model, normalizeContext({ messages: [{ role: "user", content: "bonjour", timestamp: 0 }] }), { maxRetries: 0, ...(headers ? { headers } : {}) });
    const { stopReason, errorMessage } = await events.result();
    assert.equal(stopReason, "error");
    assert.equal(sent.length, 1, `${model.provider}/${model.id} : ${errorMessage}`);
    return { url: new URL(sent[0]!.url), headers: sent[0]!.headers };
  };
  return { access, call, openai: access.resolve("openai/gpt-6.2-sol"), claude: access.resolve("anthropic/claude-opus-5-6") };
}

test("les en-têtes du shell pour OpenAI et Anthropic ne partent chez aucun autre fournisseur, qui reçoit sa propre clé", async t => {
  const { access, call } = shell(t);
  // Un modèle par protocole : c'est le protocole, pas le fournisseur, qui choisit la bibliothèque appelée.
  const protocols = new Map(access.list().filter(model => Object.hasOwn(own, model.provider)).map(model => [`${model.provider} ${model.api}`, model]));
  assert.deepEqual([...new Set([...protocols.values()].map(model => model.provider))].sort(), Object.keys(own).sort());
  for (const [name, model] of protocols) {
    const { headers } = await call(model), lines = [...headers].map(([header, value]) => `${header}: ${value}`);
    assert.deepEqual(lines.filter(line => /jeton-|org-essai|proj-essai/.test(line)), [], name);
    assert.ok(lines.some(line => line.endsWith(own[model.provider]!)), `${name} : ${lines.map(line => line.split(":")[0]).join(", ")}`);
  }
});

test("OpenAI et Anthropic gardent les en-têtes que le shell leur destine, et rien de l'autre", async t => {
  const { call, openai, claude } = shell(t);
  // Deux appels : le premier a retiré les variables du processus.
  for (let turn = 0; turn < 2; turn++) {
    const sol = (await call(openai)).headers;
    assert.deepEqual(["x-passerelle-o", "authorization", "openai-organization", "openai-project", "x-passerelle-a"].map(name => sol.get(name)), ["jeton-o", "Bearer jeton-auth-o", "org-essai", "proj-essai", null]);
    const opus = (await call(claude)).headers;
    assert.deepEqual(["x-passerelle-a", "x-api-key", "x-passerelle-o", "openai-organization"].map(name => opus.get(name)), ["jeton-a", "jeton-auth-a", null, null]);
  }
  assert.equal(process.env.OPENAI_CUSTOM_HEADERS, undefined);
  // Un accès créé ensuite les garde aussi, sans qu'on lui passe ces variables.
  const events = await createModelAccess({ OPENAI_API_KEY: keys.OPENAI_API_KEY }).stream(openai, normalizeContext({ messages: [{ role: "user", content: "bonjour", timestamp: 0 }] }), { maxRetries: 0,
    fetch: async (_input, init) => { assert.equal(new Headers(init?.headers).get("openai-project"), "proj-essai"); return Response.json({ error: { message: "relais de l'appel" } }, { status: 400 }); } });
  assert.match((await events.result()).errorMessage ?? "", /relais de l'appel/);
});

test("le shell remplace les en-têtes des bibliothèques, pas ceux de Pi ni ceux de l'appel", async t => {
  const usual = shell(t, {}), pi = await usual.call(usual.claude);
  assert.ok(pi.headers.get("anthropic-beta"));
  const { call, openai, claude } = shell(t, { OPENAI_CUSTOM_HEADERS: "Accept: application/essai\nX-Double: premier\nX-Double: second\nUser-Agent: essai",
    ANTHROPIC_CUSTOM_HEADERS: "anthropic-version: 2099-01-01\nanthropic-beta: essai-2026" });
  const opus = (await call(claude)).headers;
  assert.deepEqual([opus.get("anthropic-version"), opus.get("anthropic-beta")], ["2099-01-01", pi.headers.get("anthropic-beta")]);
  const sol = (await call(openai)).headers;
  assert.deepEqual([sol.get("accept"), sol.get("x-double")], ["application/essai", "second"]);
  assert.notEqual(sol.get("user-agent"), "essai");
  assert.equal((await call(openai, { "X-Double": "appel" })).headers.get("x-double"), "appel");
  assert.equal((await call(openai, { "X-Double": null })).headers.get("x-double"), null);
});

test("un en-tête impossible arrête l'appel de son seul fournisseur, sans citer sa valeur", async t => {
  const { call, openai, claude } = shell(t, { OPENAI_CUSTOM_HEADERS: "X-Passerelle-O: jeton-\rprive" });
  await assert.rejects(call(openai), { message: "OPENAI_CUSTOM_HEADERS does not contain a valid HTTP header." });
  await call(claude);
});

test("sans ces variables, chaque appel garde ses en-têtes habituels", async t => {
  const { access, call, openai } = shell(t, {});
  const { headers } = await call(openai);
  assert.deepEqual([headers.get("authorization"), headers.get("openai-organization"), headers.get("x-passerelle-o")], [`Bearer ${keys.OPENAI_API_KEY}`, null, null]);
  // Sans rien à ajouter, le transport choisi par l'appelant reste le sien.
  let relayed = 0;
  const events = await access.stream(openai, normalizeContext({ messages: [{ role: "user", content: "bonjour", timestamp: 0 }] }), { maxRetries: 0,
    fetch: async () => { relayed++; return Response.json({ error: { message: "relais de l'appel" } }, { status: 400 }); } });
  await events.result();
  assert.equal(relayed, 1);
});

test("Gemini garde l'adresse de l'API Gemini quand le shell choisit Vertex AI", async t => {
  const { access, call } = shell(t);
  const { url, headers } = await call(access.resolve("google/gemini-4-argon"));
  assert.match(url.href, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-4-argon:/);
  assert.equal(headers.get("x-goog-api-key"), keys.GEMINI_API_KEY);
});
