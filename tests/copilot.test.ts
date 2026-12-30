import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import type { AuthEvent } from "@earendil-works/pi-ai";
import { createEngineControl } from "../src/engine/control.ts";
import type { AuthNotice } from "../src/engine/control.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { createModelAccess, SUGGESTED_MODELS } from "../src/models.ts";
import type { AgentSession } from "../src/session.ts";

const github = "ghu_jeton-github-d-essai-0123456789", api = "https://api.individual.githubcopilot.com";
const copilot = (id: number) => `tid=essai-${id};proxy-ep=proxy.individual.githubcopilot.com;`;
const signal = () => new AbortController().signal;
const later = () => Math.floor(Date.now() / 1000) + 3600;

interface Github { requests: Request[]; tokens: number; expires: number; status: number; refusal: string }
/** GitHub et Copilot simulés : aucun compte réel, aucune requête sortante. Le compte ouvre deux modèles de chat et un modèle de décision. */
function network(t: TestContext): Github {
  const state: Github = { requests: [], tokens: 0, expires: later(), status: 200, refusal: "Bad credentials" };
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    state.requests.push(request.clone());
    switch (request.url) {
      case "https://github.com/login/device/code":
        return Response.json({ device_code: "appareil-essai", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 1, expires_in: 900 });
      case "https://github.com/login/oauth/access_token": return Response.json({ access_token: github });
      case "https://api.github.com/copilot_internal/v2/token":
        if (state.status !== 200) return new Response(state.refusal, { status: state.status, statusText: "Unauthorized" });
        return Response.json({ token: copilot(++state.tokens), expires_at: state.expires });
      case `${api}/models`:
        return Response.json({ data: [
          { id: "gpt-6.2-sol", model_picker_enabled: true, policy: { state: "enabled" }, capabilities: { type: "chat", supports: { tool_calls: true } } },
          { id: "claude-sonnet-5.5", model_picker_enabled: true, policy: { state: "enabled" }, capabilities: { type: "chat", supports: { tool_calls: true } } },
          { id: "gpt-6-luna-decisions", capabilities: { type: "decisions" } }] });
      default: return Response.json({ error: { message: "réponse d'essai" } }, { status: 400 });
    }
  });
  return state;
}
function folder(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "octave-copilot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "reglages");
}
async function connected(t: TestContext, directory = folder(t), onSecrets?: (values: readonly string[]) => void) {
  const access = createModelAccess({}, await createModelAuth(directory, onSecrets));
  await access.initialize();
  const events: AuthEvent[] = [];
  await access.login("github-copilot", { signal: signal(), notify: event => { events.push(event); },
    prompt: async prompt => assert.fail(`aucune saisie attendue : ${prompt.message}`) });
  return { access, events, directory };
}

test("Copilot se connecte par un code GitHub, sans demander de domaine, et n'ouvre que les modèles du compte", async t => {
  const state = network(t), secrets: string[] = [];
  const { access, events, directory } = await connected(t, undefined, values => secrets.push(...values));
  assert.deepEqual(events.map(event => event.type === "device_code" ? [event.verificationUri, event.userCode] : event.type), [["https://github.com/login/device", "ABCD-1234"]]);
  assert.deepEqual((await access.providers()).find(provider => provider.id === "github-copilot"), { id: "github-copilot", name: "GitHub Copilot", method: "oauth", connection: "oauth" });
  const open = ["claude-sonnet-5.5", "gpt-6.2-sol"];
  assert.deepEqual(access.list({ configuredOnly: true }).map(model => model.id).sort(), open);
  assert.deepEqual((await access.availableWorkers!()).map(model => model.id).sort(), open);
  assert.deepEqual((await access.listClassifiers({ configuredOnly: true })).map(model => model.id), ["gpt-6-luna-decisions"]);
  assert.ok(access.list().filter(model => model.provider === "github-copilot").length > open.length, "le catalogue local reste complet");
  assert.equal(access.resolve(SUGGESTED_MODELS["github-copilot"]).provider, "github-copilot");
  // Les jetons sont des secrets ; les noms de modèles que Pi range à côté n'en sont pas, sinon le journal les masquerait partout.
  assert.ok(secrets.includes(github) && secrets.includes(copilot(1)));
  assert.ok(!secrets.some(value => /^(claude|gpt)-/.test(value)), secrets.join(", "));

  // Une autre session relit la même connexion sur disque.
  const restarted = createModelAccess({}, await createModelAuth(directory));
  await restarted.initialize();
  assert.deepEqual(restarted.list({ configuredOnly: true }).map(model => model.id).sort(), open);
  await access.forget("github-copilot");
  assert.deepEqual(access.list({ configuredOnly: true }), []);
  assert.throws(() => access.resolve("github-copilot/gpt-6.2-sol"), /GitHub Copilot is not connected.*\/login github-copilot/);
  assert.equal(JSON.parse(readFileSync(join(directory, "auth.json"), "utf8"))["github-copilot"], undefined);
  assert.ok(state.requests.every(request => ["https://github.com", "https://api.github.com", api].includes(new URL(request.url).origin)));
});

test("Copilot : un appel part chez GitHub avec le jeton de Copilot, jamais celui de GitHub", async t => {
  const state = network(t);
  const { access } = await connected(t);
  state.requests.length = 0;
  const events = await access.stream(access.resolve("github-copilot/gpt-6.2-sol"), normalizeContext({ messages: [{ role: "user", content: "bonjour", timestamp: 0 }] }), { maxRetries: 0 });
  assert.equal((await events.result()).stopReason, "error");
  assert.ok(state.requests.length > 0);
  for (const request of state.requests) {
    assert.equal(new URL(request.url).origin, api);
    assert.equal(request.headers.get("authorization"), `Bearer ${copilot(1)}`);
  }
});

test("Copilot : un accès retiré par GitHub se dit au contrôle, une panne reste non vérifiée", async t => {
  const state = network(t);
  state.expires = 0;
  const { access } = await connected(t);
  const model = access.resolve("github-copilot/gpt-6.2-sol");
  for (const status of [401, 403]) {
    state.status = status;
    assert.deepEqual(await access.verifyAccess(model, signal()), { state: "denied", note: "Access denied for github-copilot. Run /login github-copilot again." });
  }
  Object.assign(state, { status: 403, refusal: "API rate limit exceeded for user" });
  assert.deepEqual(await access.verifyAccess(model, signal()), { state: "unverified" }, "trop d'appels n'est pas un refus");
  state.status = 500;
  assert.deepEqual(await access.verifyAccess(model, signal()), { state: "unverified" });
  Object.assign(state, { status: 200, expires: later() });
  assert.deepEqual(await access.verifyAccess(model, signal()), { state: "verified" });
});

test("Copilot reste fermé au mode ChatGPT et n'accepte ni clé ni jeton d'environnement", async t => {
  const state = network(t);
  const { directory } = await connected(t);
  const chatGPT = createModelAccess({}, await createModelAuth(directory, undefined, { oauthOnly: true }));
  await chatGPT.initialize();
  assert.deepEqual(chatGPT.list({ configuredOnly: true }), []);
  assert.deepEqual([chatGPT.logins, createModelAccess({}).logins], [["openai", "openai-codex"], ["openai", "openai-codex", "github-copilot", "ollama"]]);
  assert.throws(() => chatGPT.resolve("github-copilot/gpt-6.2-sol"), /ChatGPT mode/);
  const count = state.requests.length;
  await assert.rejects(chatGPT.login("github-copilot", { signal: signal(), notify() {}, prompt: async () => "" }), /Usage: \/login \[openai\|openai-codex\]/);
  await assert.rejects(chatGPT.setKey("github-copilot", "cle-d-essai-0123456789"), /accept a saved key/);
  const environment = createModelAccess({ COPILOT_GITHUB_TOKEN: "jeton-essai-0123456789" } as Parameters<typeof createModelAccess>[0]);
  await environment.initialize();
  assert.throws(() => environment.resolve("github-copilot/gpt-6.2-sol"), /GitHub Copilot is not connected/);
  assert.equal(state.requests.length, count);
});

test("Copilot : changer de compte GitHub depuis une autre session change la version de l'accès", async t => {
  network(t);
  const directory = folder(t), { access } = await connected(t, directory);
  const auth = await createModelAuth(directory), before = access.credentialVersion!("github-copilot");
  await auth.credentials.modify("github-copilot", async current => ({ ...current!, access: "jeton-renouvele-0123456789" }) as typeof current);
  assert.equal(access.credentialVersion!("github-copilot"), before, "un jeton renouvelé garde le même compte");
  await auth.credentials.modify("github-copilot", async current => ({ ...current!, refresh: "ghu_autre-compte-0123456789" }) as typeof current);
  assert.notEqual(access.credentialVersion!("github-copilot"), before);
});

test("Copilot : une session ouverte suit les modèles du compte quand la connexion enregistrée change", async t => {
  network(t);
  const directory = folder(t), { access } = await connected(t, directory);
  const auth = await createModelAuth(directory);
  // Pi réécrit cette liste à chaque renouvellement du jeton, ici ou dans une autre session.
  await auth.credentials.modify("github-copilot", async current => ({ ...current!, availableModelIds: ["gpt-6.2-sol", "claude-haiku-5.5"] }) as typeof current);
  const open = ["claude-haiku-5.5", "gpt-6.2-sol"];
  assert.deepEqual((await access.availableWorkers!()).map(model => model.id).sort(), open);
  assert.deepEqual(access.list({ configuredOnly: true }).map(model => model.id).sort(), open);
  await auth.credentials.delete("github-copilot");
  assert.deepEqual(access.list({ configuredOnly: true }), [], "une connexion retirée ailleurs n'ouvre plus rien");
});

test("Copilot : annuler juste après l'enregistrement ne laisse pas une connexion sans modèle", async t => {
  network(t);
  const directory = folder(t), auth = await createModelAuth(directory), stop = new AbortController();
  const access = createModelAccess({}, { ...auth, credentials: { ...auth.credentials, async modify(...args) {
    const saved = await auth.credentials.modify(...args);
    stop.abort();
    return saved;
  } } });
  await access.initialize();
  await access.login("github-copilot", { signal: stop.signal, notify() {}, prompt: async () => "" }).catch(error => { if (!stop.signal.aborted) throw error; });
  assert.equal(stop.signal.aborted, true);
  assert.equal((await access.providers()).find(provider => provider.id === "github-copilot")?.connection, "oauth");
  assert.deepEqual(access.list({ configuredOnly: true }).map(model => model.id).sort(), ["claude-sonnet-5.5", "gpt-6.2-sol"]);
});

test("la page reçoit le code GitHub et ne propose que les modèles du compte", async t => {
  network(t);
  const authDirectory = folder(t);
  const access = createModelAccess({}, await createModelAuth(authDirectory));
  await access.initialize();
  const model = access.resolve("github-copilot/gpt-6.2-sol", { requireAuth: false });
  const session = { closed: false, agent: { state: { model } }, thinking: {} };
  const control = createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory, signal: signal() });
  const notices: AuthNotice[] = [];
  await control.login("github-copilot", { signal: signal(), notify: notice => { notices.push(notice); }, prompt: async message => assert.fail(message) });
  assert.deepEqual(notices, [{ state: "code", url: "https://github.com/login/device", code: "ABCD-1234" }]);
  const settings = await control.settings();
  assert.equal(settings.available, true);
  assert.deepEqual(settings.models.filter(item => item.connected).map(item => item.id).sort(), ["github-copilot/claude-sonnet-5.5", "github-copilot/gpt-6.2-sol"]);
  assert.deepEqual(settings.models.filter(item => item.connected && item.suggested).map(item => item.id), ["github-copilot/gpt-6.2-sol"]);
});
