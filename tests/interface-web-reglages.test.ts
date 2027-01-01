import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { sessionDefaults } from "../gui/server/home.ts";
import { OFFLINE, createEngineClient } from "../gui/src/protocol/client.ts";
import type { SocketLike } from "../gui/src/protocol/client.ts";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { fallbackModel, orderModels } from "../gui/src/components/providers/models.ts";
import { initialState, needsConnection, reduce } from "../gui/src/store/reducer.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { createEngineControl, selectProvider } from "../src/engine/control.ts";
import type { AuthInteraction, EngineControl, EngineSettings } from "../src/engine/control.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { createModelAccess, PROVIDERS, thinkingPolicy } from "../src/models.ts";
import { readPreferences, writePreferences } from "../src/preferences.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 30000 };
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(check: () => boolean): Promise<void> { for (let tries = 0; !check(); tries++) { if (tries > 400) throw new Error("Attente dépassée."); await tick(); } }

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  raw = "";
  send(json: string): void { this.raw += json; this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
  of<T extends EngineMessage["type"]>(type: T) { return this.frames.filter((frame): frame is Extract<EngineMessage, { type: T }> => frame.type === type); }
  ack(id: string) { return this.of("ack").find(frame => frame.id === id); }
}
function journal(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-reglages-"));
  const log = new SessionLog({ root, mode: "chat", model: "opencode-go/deepseek-v4.1-flash", environment: {} });
  t.after(() => { try { log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  return { root, log };
}
const settingsOf = (extra: Partial<EngineSettings> = {}): EngineSettings => ({ model: "openai/gpt-essai", effort: "max", effectiveEffort: "high", efforts: ["low", "high"],
  available: true, providers: [{ id: "openai", name: "ChatGPT", method: "oauth", connection: "oauth" }],
  models: [{ id: "openai/gpt-essai", name: "Essai", provider: "openai", connected: true, contextWindow: 1000 }], defaults: {}, storage: "~/.harness", ...extra });
function fakeControl(overrides: Partial<EngineControl> = {}): EngineControl & { state: EngineSettings; calls: string[] } {
  const control: EngineControl & { state: EngineSettings; calls: string[] } = { state: settingsOf(), calls: [] as string[],
    async settings(): Promise<EngineSettings> { return control.state; },
    async configure(change: { model?: string; effort?: string }) {
      control.calls.push(`configure ${JSON.stringify(change)}`);
      if (change.model === "inconnu") throw new AgentRunError("Unknown model in the Pi catalog: inconnu.");
      control.state = { ...control.state, ...(change.model ? { model: change.model } : {}), ...(change.effort ? { effort: change.effort } : {}) };
    },
    async activate(model) {
      if (!control.state.available) throw new AgentRunError("Model unavailable.");
      await control.configure({ model });
      await control.setDefault({ onboarded: true, ...(!control.state.defaults.model ? { model } : {}) });
    },
    async setDefault(change: { model?: string; effort?: string }) { control.state = { ...control.state, defaults: { ...control.state.defaults, ...change } }; },
    async login() {}, async logout() {}, async setKey() {}, ...overrides };
  return control;
}

test("Copilot respecte la liste du compte ; Go et Kimi conservent leurs modèles de forfait", timeout, async t => {
  const { root } = journal(t), directory = join(root, "auth"), auth = await createModelAuth(directory);
  const allow = (ids: string[]) => auth.credentials.modify("github-copilot", async () => ({ type: "oauth" as const,
    access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 3600000, availableModelIds: ids }));
  await allow(["gpt-6.3-astra", "gpt-6.2-sol"]);
  const access = createModelAccess({ OPENCODE_GO_API_KEY: "fixture-go", KIMI_API_KEY: "fixture-kimi" }, auth);
  await access.initialize();
  const model = access.resolve("opencode-go/deepseek-v4.1-flash");
  const session = { agent: { state: { model } }, thinking: thinkingPolicy(model) } as unknown as AgentSession;
  const control = createEngineControl({ access, session: () => session, authDirectory: directory, signal: new AbortController().signal, check: { state: "verified" } });
  const picks = async () => (await control.settings()).models.filter(m => m.connected && m.suggested && !m.excluded).map(m => m.id).sort();
  assert.deepEqual(await picks(), ["github-copilot/gpt-6.2-sol", "kimi-coding/kimi-for-coding", "opencode-go/deepseek-v4.1-flash"]);
  await allow(["gpt-6.3-astra", "gpt-6.1-sol"]);
  assert.equal((await picks())[0], "github-copilot/gpt-6.1-sol");
  await allow(["gpt-6.3-astra"]);
  assert.ok(!(await picks()).some(id => id.startsWith("github-copilot/")));
  await assert.rejects(selectProvider(control, "github-copilot", "oauth"), /choose a model/i);
});

test("première connexion OpenAI : Astra seulement sur confirmation du compte ChatGPT, jamais avec la clé", timeout, async t => {
  const { root } = journal(t);
  for (const mode of ["oauth", "key", "restricted", "error", "malformed", "scope", "saved", "override", "resumed", "changed"] as const) {
    const directory = join(root, mode), auth = await createModelAuth(directory);
    const oauth = { type: "oauth" as const, clientId: "fixture-client", access: "fixture-access", refresh: "fixture-refresh",
      expires: Date.now() + 3600000, scopes: mode === "scope" ? [] : ["chatgpt.tokens.use.direct"] };
    if (mode !== "key") await auth.credentials.modify("openai", async () => oauth);
    const requests: Request[] = [];
    const base = createModelAccess({ OPENAI_API_KEY: "fixture-key", OPENCODE_GO_API_KEY: "fixture-go" }, { ...auth, catalogFetch: async (input, init) => {
      requests.push(new Request(input, init));
      if (mode === "error") throw Error("offline");
      if (mode === "changed") await auth.credentials.modify("openai", async () => ({ ...oauth, clientId: "different", access: "other" }));
      return Response.json(mode === "malformed" ? { data: "gpt-6.3-astra" } : { object: "list", data: [
        { id: mode === "restricted" ? "gpt-6.3-astra-pro" : "gpt-6.3-astra", object: "model" }, { id: "gpt-6.2-sol", object: "model" }] });
    } });
    await base.initialize();
    const access = { ...base, async verifyAccess() { return { state: "verified" as const }; } };
    const original = mode === "resumed" ? "openai/gpt-5.1" : "opencode-go/deepseek-v4.1-flash";
    const session = await AgentSession.start(access, original, undefined, { cwd: root });
    try {
      if (mode === "resumed") writePreferences(directory, { model: "openai/gpt-6.3-astra" });
      if (mode === "saved") writePreferences(directory, { model: "openai/gpt-5.1", effort: "low" });
      const control = createEngineControl({ access, session: () => session, authDirectory: directory,
        defaultSelector: mode === "override" || mode === "resumed" ? original : undefined, signal: new AbortController().signal });
      await control.settings();
      assert.equal(requests.length, 0, "aucune sonde au démarrage");
      const choose = () => selectProvider(control, "openai", mode === "key" ? "environment" : "oauth");
      if (mode === "changed") await assert.rejects(choose, /changed/i);
      else await choose();
      const state = await control.settings();
      const expected = mode === "changed" || mode === "resumed" ? original : mode === "saved" ? "openai/gpt-5.1" : mode === "oauth" ? "openai/gpt-6.3-astra" : "openai/gpt-6.2-sol";
      assert.equal(state.model, expected, mode);
      if (mode === "oauth" || mode === "key") assert.deepEqual(state.models.filter(m => m.provider === "openai" && m.suggested).map(m => m.id), [expected]);
      if (mode === "saved") assert.equal(state.defaults.effort, "low");
      if (mode === "changed" || mode === "override") assert.equal(state.defaults.model, undefined);
      else assert.equal(state.defaults.model, mode === "resumed" ? "openai/gpt-6.3-astra" : expected);
      if (mode === "oauth") {
        const home = () => sessionDefaults({ settings: directory, environment: {} });
        assert.deepEqual(home(), { model: expected, effort: "medium" });
        writePreferences(directory, { effort: "max" });
        assert.equal(home().model, expected);
        await auth.credentials.modify("openai", async () => ({ ...oauth, clientId: "another" }));
        assert.equal(home().model, "openai/gpt-6.2-sol", "pas de transfert à un autre compte");
        await auth.credentials.delete("openai");
        assert.deepEqual(home(), { model: "openai/gpt-6.2-sol", effort: "max" }, "pas d’Astra automatique sur la clé");
        writePreferences(directory, { model: expected });
        assert.equal(home().model, expected, "choix explicite conservé");
      }
      assert.equal(requests.length, ["key", "scope", "saved", "override", "resumed"].includes(mode) ? 0 : 1, mode);
      for (const request of requests) {
        assert.equal(request.method, "GET");
        assert.equal(request.url, "https://api.openai.com/v1/models");
        assert.equal(request.redirect, "error");
        assert.equal(request.headers.get("authorization"), "Bearer fixture-access");
      }
    } finally { await session.close(); }
  }
});

test("deux onglets ne peuvent remplacer la clé pendant le premier choix de modèle", timeout, async t => {
  const { log } = journal(t);
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writes: string[] = [];
  const control = fakeControl({ async setKey(_provider, key) {
    writes.push(key);
    await gate;
    control.state.providers[0]!.connection = "key";
  } });
  control.state.providers[0]!.method = "key";
  control.state.providers[0]!.connection = "none";
  const a = new Peer(), b = new Peer();
  hub.bindControl(control);
  hub.attach(a); hub.attach(b);
  const verify = (tab: Peer, id: string) => hub.handle(tab, JSON.stringify({ type: "set_key", provider: "openai", id, key: id, onboard: true }));
  verify(a, "first");
  verify(b, "second");
  release();
  await until(() => !!a.ack("first") && !!b.ack("second"));
  assert.equal(a.ack("first")?.ok, true);
  assert.equal(b.ack("second")?.ok, false);
  assert.deepEqual(writes, ["first"]);
  assert.deepEqual(control.state.defaults, { onboarded: true, model: "openai/gpt-essai" });
});

test("la connexion refusée ou impossible à enregistrer ne change pas le modèle de session", timeout, async t => {
  const { root } = journal(t), directory = join(root, "reglages");
  const base = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only-go" });
  let denied = true;
  const access = { ...base, async verifyAccess(model: { provider: string }) {
    return { state: denied && model.provider === "openai" ? "denied" as const : "verified" as const };
  } };
  const session = await AgentSession.start(access, "opencode-go/deepseek-v4.1-flash", undefined, { cwd: root });
  t.after(() => session.close());
  const control = createEngineControl({ access, session: () => session, authDirectory: directory, signal: new AbortController().signal });
  const choose = () => selectProvider(control, "openai", "environment");
  const initial = (await control.settings()).model;
  await assert.rejects(choose);
  assert.equal((await control.settings()).model, initial);
  denied = false;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "preferences.json"), "[");
  await assert.rejects(choose);
  assert.equal((await control.settings()).model, initial);
  writeFileSync(join(directory, "preferences.json"), "{}");
  await choose();
  const chosen = (await control.settings()).model;
  assert.match(chosen, /^openai\//);
  assert.deepEqual(readPreferences(directory), { model: chosen, onboarded: true });
});

test("le premier accès choisit seulement chez le fournisseur demandé et respecte les préférences", async t => {
  const { log, root } = journal(t);
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  const control = fakeControl(), peer = new Peer();
  hub.bindControl(control);
  hub.attach(peer);
  const choose = async (id: string, connection = "oauth") => {
    hub.handle(peer, JSON.stringify({ type: "onboard", id, provider: "openai", connection }));
    await until(() => !!peer.ack(id));
    return peer.ack(id)?.ok;
  };
  const sample = control.state.models[0]!;
  control.state.model = "other/active";
  control.state.models = [{ ...sample, id: "other/active", provider: "other", suggested: true }];
  assert.equal(await choose("empty"), false);
  control.state.models.push({ ...sample, id: "openai/b" }, { ...sample, id: "openai/a" }, { ...sample, suggested: true, connected: false });
  assert.equal(await choose("changed", "key"), false);
  assert.equal(control.calls.length, 0);
  assert.equal(await choose("fallback"), true);
  assert.equal(control.state.model, "openai/a");
  assert.deepEqual(control.state.defaults, { model: "openai/a", onboarded: true });
  control.state.defaults = { model: "other/saved", effort: "low" };
  control.state.model = "other/active";
  control.state.models.push({ ...sample, id: "openai/z", suggested: true });
  assert.equal(await choose("suggested"), true);
  assert.equal(control.state.model, "openai/z");
  assert.deepEqual(control.state.defaults, { model: "other/saved", effort: "low", onboarded: true });
  control.state.defaults = { model: "openai/b" };
  assert.equal(await choose("saved"), true);
  assert.equal(control.state.model, "openai/b");
  control.state.available = false;
  control.state.defaults = {};
  assert.equal(await choose("expired"), false);
  assert.deepEqual(control.state.defaults, {});
  hub.handle(peer, JSON.stringify({ type: "onboard", id: "later", later: true }));
  await until(() => !!peer.ack("later"));
  assert.deepEqual(control.state.defaults, { onboarded: true });
  writePreferences(root, control.state.defaults);
  assert.deepEqual(readPreferences(root), { onboarded: true });
});

test("le moteur publie ses réglages et les met à jour après un changement", timeout, async t => {
  const { log } = journal(t);
  let release = () => {};
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fini"); }) }, log);
  const control = fakeControl();
  hub.bindControl(control);
  const peer = new Peer();
  hub.attach(peer);
  await until(() => peer.of("settings").length === 1);
  assert.deepEqual(peer.frames.map(frame => frame.type), ["hello", "event", "live", "settings"], "les réglages suivent le direct");
  assert.equal(peer.of("settings")[0]!.settings.model, "openai/gpt-essai");

  hub.handle(peer, JSON.stringify({ type: "configure", id: "a", model: "openai/gpt-autre" }));
  await until(() => peer.ack("a") !== undefined);
  assert.deepEqual(peer.ack("a"), { type: "ack", id: "a", ok: true });
  assert.equal(peer.of("settings").at(-1)!.settings.model, "openai/gpt-autre", "le changement est publié avant son accusé");
  const other = new Peer();
  hub.attach(other);
  hub.handle(peer, JSON.stringify({ type: "set_default", id: "d", effort: "high" }));
  await until(() => peer.ack("d") !== undefined);
  assert.equal(other.of("settings").at(-1)!.settings.defaults.effort, "high", "tous les clients reçoivent le nouvel état");

  hub.handle(peer, JSON.stringify({ type: "configure", id: "b", model: "inconnu" }));
  await until(() => peer.ack("b") !== undefined);
  assert.deepEqual(peer.ack("b"), { type: "ack", id: "b", ok: false, reason: "Unknown model in the Pi catalog: inconnu." });
  hub.handle(peer, JSON.stringify({ type: "configure", id: "vide" }));
  assert.equal(peer.ack("vide")?.ok, false, "une commande sans modèle ni effort est invalide");

  hub.handle(peer, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  await tick();
  hub.handle(peer, JSON.stringify({ type: "configure", id: "c", effort: "low" }));
  assert.deepEqual(peer.ack("c"), { type: "ack", id: "c", ok: false, reason: "Wait for the turn to finish before changing the model or effort." });
  assert.equal(control.calls.length, 2);
  release();
  await hub.waitForTurn();

  // Des réglages qui annoncent un modèle sans accès ferment les envois, puis les rouvrent.
  control.state = settingsOf({ available: false, reason: "Accès non configuré pour openai." });
  hub.handle(peer, JSON.stringify({ type: "settings", id: "e" }));
  await until(() => peer.ack("e") !== undefined);
  hub.handle(peer, JSON.stringify({ type: "send", id: "f", text: "encore" }));
  assert.deepEqual(peer.ack("f"), { type: "ack", id: "f", ok: false, reason: "Accès non configuré pour openai." });

  const bare = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  const old = new Peer();
  bare.attach(old);
  bare.handle(old, JSON.stringify({ type: "settings", id: "x" }));
  assert.deepEqual(old.ack("x"), { type: "ack", id: "x", ok: false, reason: "Settings are unavailable on this engine." });
  assert.deepEqual(old.frames.map(frame => frame.type), ["hello", "event", "live", "ack"]);
});

test("la page change l'advisor d'une vraie session et reçoit le nouveau réglage", timeout, async t => {
  const { root, log } = journal(t);
  const access = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only-go" }, { usage: { fetch: async () => new Response(null, { status: 503 }) } });
  // Aucun réseau : la vérification d'accès est remplacée.
  const offline = { ...access, async verifyAccess() { return { state: "verified" as const }; } };
  const session = await AgentSession.start(offline, "opencode-go/deepseek-v4.1-flash", undefined, { cwd: root });
  t.after(() => session.close());
  const hub = new EngineHub(session, log);
  hub.bindControl(createEngineControl({ access: offline, session: () => session, authDirectory: join(root, "reglages"), signal: new AbortController().signal }));
  const peer = new Peer();
  hub.attach(peer);
  await until(() => peer.of("settings").length === 1);
  assert.equal(peer.of("settings")[0]!.settings.advisor, "openai/gpt-6.3-astra");
  hub.handle(peer, JSON.stringify({ type: "configure", id: "a", advisor: "openai/gpt-4.1-mini" }));
  await until(() => peer.ack("a") !== undefined);
  assert.deepEqual(peer.ack("a"), { type: "ack", id: "a", ok: true });
  assert.equal(session.advisor, "openai/gpt-4.1-mini");
  assert.equal(peer.of("settings").at(-1)!.settings.advisor, "openai/gpt-4.1-mini");
  hub.handle(peer, JSON.stringify({ type: "configure", id: "b", advisor: "openai/nope" }));
  await until(() => peer.ack("b") !== undefined);
  assert.deepEqual(peer.ack("b"), { type: "ack", id: "b", ok: false, reason: "Unknown model in the Pi catalog: openai/nope. See --models." });
  hub.handle(peer, JSON.stringify({ type: "configure", id: "c", advisor: "off" }));
  await until(() => peer.ack("c") !== undefined);
  assert.equal(session.advisor, "off");
  // Le défaut ne vaut que pour les sessions suivantes : celle-ci garde son choix.
  const stored = () => readPreferences(join(root, "reglages")).advisor, last = () => parseFrame(JSON.stringify(peer.of("settings").at(-1)!)) as Extract<Frame, { type: "settings" }>;
  const byDefault = async (id: string, advisor: string) => {
    hub.handle(peer, JSON.stringify({ type: "set_default", id, advisor }));
    await until(() => peer.ack(id) !== undefined);
    return peer.ack(id);
  };
  assert.deepEqual(await byDefault("d", "gpt-4.1-mini"), { type: "ack", id: "d", ok: true });
  assert.equal(stored(), "openai/gpt-4.1-mini", "le sélecteur est enregistré avec son fournisseur");
  assert.deepEqual([session.advisor, last().settings.advisor, last().settings.defaults.advisor, last().settings.originalAdvisor], ["off", "off", "openai/gpt-4.1-mini", "openai/gpt-6.3-astra"]);
  assert.deepEqual(await byDefault("e", "openai/nope"), { type: "ack", id: "e", ok: false, reason: "Unknown model in the Pi catalog: openai/nope. See --models." });
  assert.equal(stored(), "openai/gpt-4.1-mini", "un modèle inconnu ne remplace rien");
  assert.equal((await byDefault("f", "off"))?.ok, true);
  assert.equal(stored(), "off");
  assert.equal((await byDefault("g", ""))?.ok, true);
  assert.equal(stored(), undefined, "une valeur vide rend le réglage d'origine");
});

test("des réglages lus lentement n'écrasent jamais de plus récents", timeout, async t => {
  const { root, log } = journal(t);
  const real = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only-go" });
  /** Lectures suspendues : chacune attend que le test la libère. */
  const slow = { denied: undefined as (() => void) | undefined, workers: undefined as (() => void) | undefined };
  let ready = false;
  const setup = { async status() { return [{ profile: "gondolin", ok: ready }]; }, async prepare() { ready = true; } };
  let holdWorkers = false;
  const access = { ...real,
    async verifyAccess(model: { provider: string }) {
      if (model.provider !== "opencode-go") return { state: "verified" as const };
      await new Promise<void>(resolve => { slow.denied = resolve; });
      return { state: "denied" as const, note: "Access denied for opencode-go." };
    },
    async availableWorkers() {
      if (holdWorkers) { holdWorkers = false; await new Promise<void>(resolve => { slow.workers = resolve; }); }
      return real.list({ configuredOnly: true });
    } };
  const session = { closed: false, agent: { state: { model: real.resolve("opencode-go/deepseek-v4.1-flash") } }, thinking: {}, async waitForResumeSave() {},
    configure({ model }: { model?: string }) { if (model) session.agent.state.model = real.resolve(model); } };
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return "fini"; } }, log);
  hub.bindControl(createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory: join(root, "reglages"), routingHome: root,
    signal: new AbortController().signal, setup: setup as never }));
  const peer = new Peer();
  hub.attach(peer);
  await until(() => slow.denied !== undefined);
  hub.handle(peer, JSON.stringify({ type: "configure", id: "a", model: "openai/gpt-4.1-mini" }));
  await until(() => peer.ack("a") !== undefined);
  slow.denied!();
  await until(() => peer.of("settings").length === 2);
  assert.deepEqual(peer.of("settings").map(({ settings }) => [settings.model, settings.available]), [["openai/gpt-4.1-mini", true], ["openai/gpt-4.1-mini", true]]);
  hub.handle(peer, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  assert.deepEqual(peer.ack("s"), { type: "ack", id: "s", ok: true }, "le refus de l'ancien modèle ne ferme pas les envois");
  await hub.waitForTurn();

  // Même règle pour ce qui ne passe pas par l'accès : la lecture lente rend les préférences du moment où elle finit.
  holdWorkers = true;
  hub.handle(peer, JSON.stringify({ type: "settings", id: "b" }));
  await until(() => slow.workers !== undefined);
  hub.handle(peer, JSON.stringify({ type: "set_favorite", id: "c", model: "openai/gpt-4.1-mini", favorite: true }));
  await until(() => peer.ack("c") !== undefined);
  slow.workers!();
  await until(() => peer.ack("b") !== undefined);
  assert.deepEqual(peer.of("settings").slice(-2).map(({ settings }) => settings.favoriteModels), [["openai/gpt-4.1-mini"], ["openai/gpt-4.1-mini"]]);

  // Une préparation de la sandbox finie pendant l'attente : la lecture d'avant ne la dit plus absente.
  holdWorkers = true;
  slow.workers = undefined;
  hub.handle(peer, JSON.stringify({ type: "settings", id: "e" }));
  await until(() => slow.workers !== undefined);
  hub.handle(peer, JSON.stringify({ type: "sandbox_prepare", id: "f" }));
  const count = peer.of("settings").length;
  await until(() => peer.of("settings").length > count);
  slow.workers!();
  await until(() => peer.ack("e") !== undefined);
  assert.deepEqual(peer.of("settings").slice(-2).map(({ settings }) => settings.sandbox?.checks[0]?.ok), [true, true]);
});

test("une clé enregistrée débloque les envois sans entrer dans le journal", timeout, async t => {
  const { root, log } = journal(t);
  const authDirectory = join(root, "reglages");
  const key = "cle-d-essai-0123456789abcdef";
  const real = createModelAccess({}, await createModelAuth(authDirectory, values => log.addSecrets(values)));
  await real.initialize();
  // Aucun réseau : la vérification suit seulement la présence d'un accès.
  let denied = false;
  // Aucun réseau : la sonde de clé et la vérification d'accès sont remplacées.
  const access = { ...real, async probeKey(provider: string, value: string) { if (!["anthropic", "opencode-go"].includes(provider) || value.length < 12) return real.probeKey(provider, value); return denied || value.includes("refusee") ? "denied" as const : "verified" as const; },
    async verifyAccess() { return real.list({ configuredOnly: true }).some(model => model.provider === "opencode-go")
    ? { state: "verified" as const } : { state: "missing" as const, note: "Accès non configuré pour opencode-go." }; } };
  const model = real.resolve("opencode-go/deepseek-v4.1-flash", { requireAuth: false });
  const session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model, "max"), async waitForResumeSave() {}, configure() {},
    interrupt() {}, async runTurn() { return "ok"; } };
  const hub = new EngineHub(session, log, { unavailableReason: "Model access unavailable." });
  hub.bindControl(createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory, signal: new AbortController().signal }));
  const peer = new Peer();
  hub.attach(peer);
  await until(() => peer.of("settings").length === 1);
  const before = peer.of("settings")[0]!.settings;
  assert.deepEqual([before.available, before.reason, before.providers.map(provider => provider.connection)], [false, "Accès non configuré pour opencode-go.", PROVIDERS.map(() => "none")]);
  assert.equal(before.models.some(item => item.connected), false);
  hub.handle(peer, JSON.stringify({ type: "send", id: "s0", text: "bonjour" }));
  assert.equal(peer.ack("s0")?.ok, false);

  hub.handle(peer, JSON.stringify({ type: "set_key", id: "k0", provider: "openai", key }));
  await until(() => peer.ack("k0") !== undefined);
  assert.deepEqual(peer.ack("k0"), { type: "ack", id: "k0", ok: false, reason: "Only anthropic, opencode-go, openrouter, google, xai, mistral, deepseek, groq, cerebras, fireworks, huggingface, vercel-ai-gateway, moonshotai, kimi-coding, minimax, zai, xiaomi, and opencode accept a saved key." });
  hub.handle(peer, JSON.stringify({ type: "set_key", id: "k1", provider: "opencode-go", key: "trop court" }));
  await until(() => peer.ack("k1") !== undefined);
  assert.equal(peer.ack("k1")?.ok, false);
  // Une clé que le fournisseur refuse n'est pas gardée.
  denied = true;
  hub.handle(peer, JSON.stringify({ type: "set_key", id: "k2", provider: "opencode-go", key: "cle-refusee-0123456789abcdef" }));
  await until(() => peer.ack("k2") !== undefined);
  assert.deepEqual(peer.ack("k2"), { type: "ack", id: "k2", ok: false, reason: "The provider rejected the key. It was not saved." });
  assert.equal(JSON.parse(readFileSync(join(authDirectory, "auth.json"), "utf8"))["opencode-go"], undefined);
  hub.handle(peer, JSON.stringify({ type: "set_key", id: "k2c", provider: "anthropic", key: "cle-refusee-0123456789abcdef" }));
  await until(() => peer.ack("k2c") !== undefined);
  assert.deepEqual(peer.ack("k2c"), { type: "ack", id: "k2c", ok: false, reason: "The provider rejected the key. It was not saved. If the key is correct, check that it is scoped to one workspace." });
  assert.equal(JSON.parse(readFileSync(join(authDirectory, "auth.json"), "utf8")).anthropic, undefined);
  denied = false;
  hub.handle(peer, JSON.stringify({ type: "set_key", id: "k", provider: "opencode-go", key }));
  await until(() => peer.ack("k") !== undefined);
  assert.deepEqual(peer.ack("k"), { type: "ack", id: "k", ok: true });
  const stored = join(authDirectory, "auth.json");
  assert.equal(JSON.parse(readFileSync(stored, "utf8"))["opencode-go"].key, key);
  if (process.platform !== "win32") assert.deepEqual([statSync(stored).mode & 0o777, statSync(authDirectory).mode & 0o777], [0o600, 0o700]);
  const after = peer.of("settings").at(-1)!.settings;
  assert.deepEqual([after.available, after.providers.find(provider => provider.id === "opencode-go")?.connection], [true, "key"]);
  assert.ok(after.models.some(item => item.id === "opencode-go/deepseek-v4.1-flash" && item.connected));
  hub.handle(peer, JSON.stringify({ type: "send", id: "s1", text: "bonjour" }));
  assert.deepEqual(peer.ack("s1"), { type: "ack", id: "s1", ok: true });
  await hub.waitForTurn();
  assert.ok(!peer.raw.includes(key), "aucune trame ne rend la clé");
  assert.ok(!readFileSync(log.path, "utf8").includes(key), "le journal ne contient pas la clé");
  assert.equal(log.mask(`voici ${key}`).includes(key), false, "la clé est masquée dès son enregistrement");

  // Remplacer par une clé refusée garde l'ancienne.
  hub.handle(peer, JSON.stringify({ type: "set_key", id: "k3", provider: "opencode-go", key: "cle-refusee-0123456789abcdef" }));
  await until(() => peer.ack("k3") !== undefined);
  assert.equal(peer.ack("k3")?.ok, false);
  assert.equal(JSON.parse(readFileSync(stored, "utf8"))["opencode-go"].key, key, "la clé valide n'est pas perdue");
  await until(() => peer.of("settings").at(-1)!.settings.available);

  hub.handle(peer, JSON.stringify({ type: "logout", id: "o", provider: "opencode-go" }));
  await until(() => peer.ack("o") !== undefined);
  const removed = peer.of("settings").at(-1)!.settings;
  assert.deepEqual([removed.available, removed.providers.find(provider => provider.id === "opencode-go")?.connection], [false, "none"]);
  assert.equal(JSON.parse(readFileSync(stored, "utf8"))["opencode-go"], undefined);
});

test("une connexion par navigateur relaie son lien puis aboutit ou s'annule", timeout, async t => {
  const { log } = journal(t);
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  let interaction: AuthInteraction | undefined, typed: string | undefined;
  hub.bindControl(fakeControl({ async login(provider, current) {
    interaction = current;
    current.notify({ state: "url", url: `https://auth.exemple.test/${provider}` });
    if (provider === "openai-codex") { typed = await current.prompt("Select login method", [{ id: "browser", label: "Browser login" }]); return; }
    typed = await current.prompt("Colle l'adresse de retour");
  } }));
  const peer = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "login", id: "l", provider: "openai" }));
  assert.deepEqual(peer.ack("l"), { type: "ack", id: "l", ok: true }, "l'accusé confirme le lancement, pas l'aboutissement");
  await until(() => peer.of("auth").length === 2);
  assert.deepEqual(peer.of("auth"), [{ type: "auth", provider: "openai", state: "url", url: "https://auth.exemple.test/openai" },
    { type: "auth", provider: "openai", state: "prompt", message: "Colle l'adresse de retour" }]);
  hub.handle(peer, JSON.stringify({ type: "login", id: "l2", provider: "openai-codex" }));
  assert.deepEqual(peer.ack("l2"), { type: "ack", id: "l2", ok: false, reason: "Sign-in is already in progress." });
  // Un client qui arrive en cours de connexion revoit le lien et la saisie attendue : il peut suivre ou annuler.
  const late = new Peer();
  hub.attach(late);
  assert.deepEqual(late.of("auth").map(frame => frame.state), ["url", "prompt"]);
  hub.handle(peer, JSON.stringify({ type: "login_input", id: "i", text: "http://localhost:1455/retour" }));
  assert.equal(peer.ack("i")?.ok, true);
  await until(() => peer.of("auth").at(-1)?.state === "done");
  assert.equal(typed, "http://localhost:1455/retour");
  hub.handle(peer, JSON.stringify({ type: "login_input", id: "i2", text: "trop tard" }));
  assert.deepEqual(peer.ack("i2"), { type: "ack", id: "i2", ok: false, reason: "No input expected." });
  await until(() => peer.of("settings").length === 2);

  hub.handle(peer, JSON.stringify({ type: "login", id: "m", provider: "openai" }));
  await until(() => peer.of("auth").at(-1)?.state === "prompt");
  hub.handle(peer, JSON.stringify({ type: "login_cancel", id: "c" }));
  assert.equal(peer.ack("c")?.ok, true);
  await until(() => peer.of("auth").at(-1)?.state === "failed");
  assert.deepEqual(peer.of("auth").at(-1), { type: "auth", provider: "openai", state: "failed", reason: "Sign-in canceled." });
  assert.equal(interaction?.signal.aborted, true);
  // Un fournisseur qui fait choisir la méthode : les options arrivent jusqu'au client, qui répond par leur identifiant.
  hub.handle(peer, JSON.stringify({ type: "login", id: "n", provider: "openai-codex" }));
  assert.equal(peer.ack("n")?.ok, true, "une nouvelle connexion redevient possible");
  await until(() => peer.of("auth").at(-1)?.provider === "openai-codex");
  assert.deepEqual(peer.of("auth").at(-1), { type: "auth", provider: "openai-codex", state: "prompt", message: "Select login method", options: [{ id: "browser", label: "Browser login" }] });
  assert.deepEqual(parseFrame(JSON.stringify(peer.of("auth").at(-1))), peer.of("auth").at(-1));
  hub.handle(peer, JSON.stringify({ type: "login_input", id: "i3", text: "browser" }));
  await until(() => peer.of("auth").at(-1)?.state === "done");
  assert.equal(typed, "browser");
  hub.close("Fin de l’essai.");

  // La vraie passerelle vers Pi : son lien, son code d'appareil et son choix de méthode sont traduits pour le client.
  const seen: unknown[] = [];
  const gateway = createEngineControl({ authDirectory: "/tmp/inutile", signal: new AbortController().signal, session: () => undefined,
    access: { ...createModelAccess({}), async login(provider, pi) {
      pi.notify({ type: "auth_url", url: `https://auth.exemple.test/${provider}` });
      pi.notify({ type: "device_code", verificationUri: "https://auth.exemple.test/code", userCode: "AB-12" } as never);
      seen.push(await pi.prompt({ type: "select", message: "Méthode", options: [{ id: "browser", label: "Navigateur", description: "ignorée" }] }));
    } } });
  await gateway.login("openai-codex", { signal: new AbortController().signal, notify: notice => { seen.push(notice); },
    prompt: async (message, options) => { seen.push([message, options]); return "browser"; } });
  assert.deepEqual(seen, [{ state: "url", url: "https://auth.exemple.test/openai-codex" }, { state: "code", url: "https://auth.exemple.test/code", code: "AB-12" },
    ["Méthode", [{ id: "browser", label: "Navigateur" }]], "browser"]);

  // Une connexion qui échoue pendant que le fournisseur attend encore une saisie : la saisie est abandonnée,
  // sinon le serveur de retour du fournisseur garderait son port et le moteur ne s'arrêterait pas.
  let abandoned: unknown;
  const stuck = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  stuck.bindControl(fakeControl({ async login(_provider, current) {
    void current.prompt("Colle l'adresse de retour").catch(error => { abandoned = error; });
    throw new Error("arrêt du moteur");
  } }));
  const last = new Peer();
  stuck.attach(last);
  stuck.handle(last, JSON.stringify({ type: "login", id: "z", provider: "openai" }));
  await until(() => last.of("auth").at(-1)?.state === "failed");
  await until(() => abandoned !== undefined);
  assert.ok(abandoned instanceof AgentRunError);
});

test("le modèle préféré vaut pour les sessions suivantes", { timeout: 60000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-preferences-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "reglages");
  assert.deepEqual(readPreferences(directory), {});
  assert.deepEqual(writePreferences(directory, { model: "openai/gpt-4.1-mini", effort: "high" }), { model: "openai/gpt-4.1-mini", effort: "high" });
  assert.deepEqual(writePreferences(directory, { effort: "" }), { model: "openai/gpt-4.1-mini" }, "une valeur vide retire la préférence");
  if (process.platform !== "win32") assert.equal(statSync(join(directory, "preferences.json")).mode & 0o777, 0o600);
  const access = createModelAccess({});
  const control = createEngineControl({ access, session: () => undefined, authDirectory: directory, signal: new AbortController().signal });
  await assert.rejects(control.setDefault({ model: "openai/modele-inexistant" }), AgentRunError);
  await assert.rejects(control.setDefault({ effort: "extrême" }), /Invalid effort/);
  await control.setDefault({ model: "gpt-4.1", effort: "low" });
  assert.deepEqual(readPreferences(directory), { model: "openai/gpt-4.1", effort: "low" });

  // Un vrai moteur, sans réseau ni modèle appelé : son journal dit quel modèle la session a retenu.
  const start = async (prepare: () => void) => {
    prepare();
    const cwd = mkdtempSync(join(root, "projet-"));
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "--serve"], { cwd, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, HARNESS_AUTH_DIR: directory, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "", PI_MODEL: "" } });
    let out = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", () => {});
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Moteur muet.")), 40000);
        child.stdout.on("data", () => { if (/Connection file: .+\n/.test(out)) { clearTimeout(timer); resolve(); } });
        child.on("exit", () => { clearTimeout(timer); reject(new Error("Moteur arrêté avant d'écouter.")); });
      });
      const path = /Connection file: (.+)\n/.exec(out)![1]!;
      return JSON.parse(readFileSync(join(path, "..", "events.jsonl"), "utf8").split("\n")[0]!).data.model as string;
    } finally {
      child.kill("SIGTERM");
      await new Promise(resolve => child.once("exit", resolve));
    }
  };
  assert.equal(await start(() => {}), "openai/gpt-4.1");
  assert.equal(await start(() => writeFileSync(join(directory, "preferences.json"), JSON.stringify({ model: "openai/modele-disparu" }))), "opencode-go/deepseek-v4.1-flash");
  assert.equal(await start(() => writeFileSync(join(directory, "preferences.json"), "{illisible")), "opencode-go/deepseek-v4.1-flash");
  mkdirSync(directory, { recursive: true }); chmodSync(directory, 0o700);
});

test("un accès manquant au lancement ne revient que par un réglage de ce moteur", timeout, async t => {
  // La clé enregistrée depuis une autre session : ce moteur la verrait, mais ses tours la refuseraient encore. De même pour un modèle demandé et inconnu.
  const { root } = journal(t), access = { ...createModelAccess({ OPENCODE_GO_API_KEY: "test-only" }), async verifyAccess() { return { state: "verified" as const }; } };
  const model = access.resolve("opencode-go/deepseek-v4.1-flash"), session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model), async waitForResumeSave() {}, configure() {} };
  const control = createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory: join(root, "reglages"), signal: new AbortController().signal,
    check: { state: "missing", note: "Unknown model: ollama/disparu." } });
  for (let i = 0; i < 2; i++) assert.deepEqual([(await control.settings()).available, (await control.settings()).reason], [false, "Unknown model: ollama/disparu."]);
  await control.configure({ model: "opencode-go/deepseek-v4.1-flash" });
  assert.equal((await control.settings()).available, true, "un choix de la personne lève le refus");
});

test("l'interface propose la connexion quand aucun fournisseur n'est connecté", () => {
  const state = initialState();
  const frame = (settings: unknown) => parseFrame(JSON.stringify({ type: "settings", settings }))!;
  reduce(state, { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "opencode-go/deepseek-v4.1-flash", activity: "idle" });
  assert.equal(needsConnection(state), false, "sans réglages publiés, la page ne propose rien");
  reduce(state, frame(settingsOf({ model: "opencode-go/deepseek-v4.1-flash", available: false, reason: "Accès non configuré.",
    providers: [{ id: "openai", name: "ChatGPT", method: "oauth", connection: "none" }, { id: "opencode-go", name: "OpenCode Go", method: "key", connection: "none" }] })));
  assert.equal(needsConnection(state), true);
  assert.deepEqual([state.settings?.available, state.settings?.reason], [false, "Accès non configuré."]);
  reduce(state, parseFrame(JSON.stringify({ type: "auth", provider: "openai", state: "url", url: "https://auth.exemple.test/" }))!);
  assert.deepEqual(state.auth.openai, { state: "url", url: "https://auth.exemple.test/" });
  reduce(state, parseFrame(JSON.stringify({ type: "auth", provider: "openai", state: "prompt", message: "Paste the URL" }))!);
  assert.deepEqual(state.auth.openai, { url: "https://auth.exemple.test/", state: "prompt", message: "Paste the URL" }, "le lien reste affichable pendant la saisie");
  assert.equal(parseFrame(JSON.stringify({ type: "auth", provider: "openai", state: "url", url: "javascript:alert(1)" })), undefined, "seul un lien http(s) est gardé");
  reduce(state, frame(settingsOf({ model: "openai/gpt-essai", effort: "max", effectiveEffort: "high" })));
  assert.equal(needsConnection(state), false);
  assert.deepEqual([state.session?.model, state.session?.effort, state.agents.main?.model], ["openai/gpt-essai", "high", "openai/gpt-essai"]);
  // Une reconnexion oublie l'étape de connexion suivie, pas les réglages.
  reduce(state, { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "openai/gpt-essai", activity: "idle" });
  assert.deepEqual([state.auth, state.settings?.model], [{}, "openai/gpt-essai"]);
  assert.equal(parseFrame(JSON.stringify({ type: "settings", settings: { model: 3 } })), undefined);
  assert.equal(state.dropped, 0);
});

test("la page ne publie que le booléen d’activation de Discover", () => {
  const read = (discovery: unknown) => {
    const frame = parseFrame(JSON.stringify({ type: "settings", settings: { ...settingsOf(), discovery } }));
    assert.ok(frame?.type === "settings");
    return frame.settings.discovery;
  };
  assert.deepEqual(read({ enabled: true, path: "/private" }), { enabled: true });
  assert.deepEqual(read({ enabled: false }), { enabled: false });
  assert.equal(read({ enabled: "false" }), undefined);
  assert.equal(read(undefined), undefined);
});

test("l'interface envoie ses réglages seulement en direct", async () => {
  type Listener = (event: { data?: unknown }) => void;
  const listeners = new Map<string, Listener[]>(), sent: Record<string, unknown>[] = [];
  const socket: Omit<SocketLike, "readyState"> & { readyState: number; emit(type: string, data?: unknown): void } = { readyState: 0,
    addEventListener(type: string, listener: Listener) { listeners.set(type, [...listeners.get(type) ?? [], listener]); },
    send(data: string) { sent.push(JSON.parse(data)); }, close() { this.readyState = 3; this.emit("close"); },
    emit(type: string, data?: unknown) { for (const listener of listeners.get(type) ?? []) listener({ data: data === undefined ? undefined : JSON.stringify(data) }); } };
  const frames: Frame[] = [];
  const timers: number[] = [];
  const client = createEngineClient({ url: "ws://127.0.0.1:4000/", token: "jeton", createSocket: () => socket, onFrame: frame => { frames.push(frame); }, onStatus() {},
    setTimer: (_, delay) => timers.push(delay), clearTimer() {} });
  client.start();
  assert.deepEqual(await client.request({ type: "configure", model: "openai/gpt-essai" }), { ok: false, reason: OFFLINE });
  socket.readyState = 1; socket.emit("open");
  socket.emit("message", { type: "hello", protocol: 1, schemaVersion: 1, sessionId: "s1", model: "m", activity: "idle" });
  socket.emit("message", { type: "live", seq: 0 });
  const pending = client.request({ type: "configure", model: "openai/gpt-essai" });
  assert.deepEqual(sent, [{ type: "configure", id: "c1", model: "openai/gpt-essai" }]);
  socket.emit("message", { type: "settings", settings: settingsOf() });
  socket.emit("message", { type: "ack", id: "c1", ok: true });
  assert.deepEqual(await pending, { ok: true });
  assert.equal(frames.some(frame => frame.type === "settings"), true);
  const refused = client.request({ type: "set_key", provider: "opencode-go", key: "x" });
  socket.emit("message", { type: "ack", id: "c2", ok: false, reason: "Invalid API key." });
  assert.deepEqual(await refused, { ok: false, reason: "Invalid API key." });
  assert.equal(timers.at(-1), 10_000);
  const install = client.request({ type: "set_discovery", enabled: true });
  assert.deepEqual(sent.at(-1), { type: "set_discovery", enabled: true, id: "c3" });
  assert.ok(timers.at(-1)! > 25 * 60_000, "la page attend la fin du téléchargement du modèle");
  socket.emit("message", { type: "ack", id: "c3", ok: true });
  assert.deepEqual(await install, { ok: true });
  socket.close();
  assert.deepEqual(await client.request({ type: "set_discovery", enabled: false }), { ok: false, reason: OFFLINE });
  assert.deepEqual(await client.request({ type: "logout", provider: "openai" }), { ok: false, reason: OFFLINE });
  assert.equal(sent.length, 3, "rien n'est mis en attente ni renvoyé");
  client.close();
});

test("ChatGPT se connecte par une seule entrée", timeout, async t => {
  const { root } = journal(t);
  const authDirectory = join(root, "reglages");
  const real = createModelAccess({}, await createModelAuth(authDirectory));
  await real.initialize();
  const access = { ...real, async verifyAccess() { return { state: "verified" as const }; } };
  const model = real.resolve("opencode-go/deepseek-v4.1-flash", { requireAuth: false });
  const session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model, "max") };
  const control = createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory, signal: new AbortController().signal });
  const settings = await control.settings();
  assert.deepEqual(settings.providers.map(provider => [provider.id, provider.name, provider.method]), [["openai", "ChatGPT", "oauth"], ["anthropic", "Claude", "key"], ["opencode-go", "OpenCode Go", "key"],
    ["openrouter", "OpenRouter", "key"], ["google", "Gemini", "key"], ["xai", "Grok", "key"], ["mistral", "Mistral", "key"],
    ["github-copilot", "GitHub Copilot", "oauth"], ["ollama", "Ollama", "local"],
    ["deepseek", "DeepSeek", "key"], ["groq", "Groq", "key"], ["cerebras", "Cerebras", "key"], ["fireworks", "Fireworks", "key"], ["huggingface", "Hugging Face", "key"], ["vercel-ai-gateway", "Vercel AI Gateway", "key"], ["moonshotai", "Moonshot AI", "key"], ["kimi-coding", "Kimi For Coding", "key"], ["minimax", "MiniMax", "key"], ["zai", "Z.AI", "key"], ["xiaomi", "Xiaomi MiMo", "key"], ["opencode", "OpenCode Zen", "key"]]);
  assert.deepEqual([...new Set(settings.models.map(item => item.provider))].sort(), ["anthropic", "cerebras", "deepseek", "fireworks", "github-copilot", "google", "groq", "huggingface", "kimi-coding", "minimax", "mistral", "moonshotai", "openai", "opencode", "opencode-go", "openrouter", "vercel-ai-gateway", "xai", "xiaomi", "zai"]);
  // Une session reprise sur un modèle openai-codex reste résolue par le moteur.
  assert.equal(real.resolve("openai-codex/gpt-5.6-sol", { requireAuth: false }).provider, "openai-codex");
});

test("le moteur propose un modèle par fournisseur et dit si les décisions typées ont un accès", timeout, async t => {
  const { root } = journal(t);
  const model = createModelAccess().resolve("opencode-go/deepseek-v4.1-flash", { requireAuth: false });
  const session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model, "max") };
  const read = (environment: Parameters<typeof createModelAccess>[0]) => createEngineControl({
    access: { ...createModelAccess(environment), async verifyAccess() { return { state: "verified" as const }; } },
    session: () => session as unknown as AgentSession, authDirectory: join(root, "reglages"), signal: new AbortController().signal }).settings();
  const bare = await read({});
  // Un seul modèle proposé par fournisseur, celui que la ligne de commande prend déjà sans choix ou avec --chatgpt.
  assert.deepEqual(bare.models.filter(item => item.suggested).map(item => item.id).sort(), ["anthropic/claude-opus-5-6", "cerebras/gpt-oss-120b", "deepseek/deepseek-v4-pro", "fireworks/accounts/fireworks/models/kimi-k3", "github-copilot/gpt-6.2-sol", "google/gemini-4-argon", "groq/openai/gpt-oss-120b", "huggingface/moonshotai/Kimi-K2.7-Code", "kimi-coding/kimi-for-coding", "minimax/MiniMax-M3", "mistral/mistral-large-4", "moonshotai/kimi-k2.7-code", "openai/gpt-6.2-sol", "opencode-go/deepseek-v4.1-flash", "opencode/kimi-k3.1-pro", "openrouter/deepseek/deepseek-v4.1-flash", "vercel-ai-gateway/zai/glm-5.3", "xai/grok-4.7", "xiaomi/mimo-v2.6-pro", "zai/glm-5.3"]);
  assert.deepEqual(bare.decisions, { model: "opencode-go/jev-1.14", name: bare.decisions?.name, available: false });
  assert.ok(bare.decisions?.name);
  assert.equal((await read({ OPENCODE_GO_API_KEY: "test-only" })).decisions?.available, true);
});

test("un modèle refusé n'est jamais remplacé par un modèle du même fournisseur", () => {
  const models = [["anthropic", "refuse"], ["anthropic", "autre"], ["openai", "essai"]].map(([provider, name]) =>
    ({ id: `${provider}/${name}`, name: name!, provider: provider!, connected: true, contextWindow: 1 }));
  const settings = { model: "anthropic/refuse", available: false, models } as unknown as Parameters<typeof fallbackModel>[0];
  assert.equal(fallbackModel(settings)?.id, "openai/essai");
  assert.equal(fallbackModel({ ...settings, models: models.slice(0, 2) }), undefined, "sa connexion est à réparer");
});

test("HF_TOKEN trouvé dans le shell n'est pas un choix de fournisseur : l'accueil s'ouvre et un autre accès passe avant", () => {
  // Cette variable sert souvent à télécharger des modèles. Les autres clés de l'environnement gardent leur rang.
  const models = [["huggingface", "kimi", true], ["anthropic", "claude", true], ["ollama", "local", false]].map(([provider, name, suggested]) =>
    ({ id: `${String(provider)}/${String(name)}`, name: String(name), provider: String(provider), contextWindow: 1, ...(suggested ? { suggested: true } : {}) }));
  const settings = (connections: Record<string, string>, model = "opencode-go/absent") => ({ ...settingsOf({ model, available: false }),
    models: models.map(item => ({ ...item, connected: item.provider in connections })),
    providers: models.map(item => ({ id: item.provider, name: item.provider, method: "key", connection: connections[item.provider] ?? "none" })) }) as unknown as Parameters<typeof fallbackModel>[0];
  const offered = (connections: Record<string, string>) => fallbackModel(settings(connections))?.id;
  assert.equal(offered({ huggingface: "environment", ollama: "local" }), "ollama/local");
  assert.equal(offered({ huggingface: "environment", anthropic: "environment" }), "anthropic/claude");
  assert.equal(offered({ huggingface: "environment" }), "huggingface/kimi", "à défaut, elle convient");
  assert.equal(offered({ huggingface: "key", ollama: "local" }), "huggingface/kimi", "une clé collée dans Octave est un choix");
  assert.equal(offered({ anthropic: "environment", ollama: "local" }), "anthropic/claude");

  const welcome = (connections: Record<string, string>, model?: string, defaults = {}) => {
    const state = initialState();
    reduce(state, parseFrame(JSON.stringify({ type: "settings", settings: { ...settings(connections, model), defaults } }))!);
    return needsConnection(state);
  };
  assert.equal(welcome({}), true);
  assert.equal(welcome({ huggingface: "environment" }), true);
  assert.equal(welcome({ huggingface: "environment" }, "huggingface/kimi"), false, "son modèle est choisi : rien à proposer, même s'il refuse la clé");
  assert.equal(welcome({ huggingface: "environment" }, undefined, { model: "huggingface/kimi" }), false, "une session reprise garde son modèle, mais le défaut enregistré est un choix");
  const given: Record<string, string>[] = [{ huggingface: "key" }, { anthropic: "environment" }, { huggingface: "environment", ollama: "local" }];
  for (const connections of given) assert.equal(welcome(connections), false, JSON.stringify(connections));
});

test("les modèles se présentent par fournisseur, le modèle proposé puis par version décroissante", () => {
  const suggested = ["openai/gpt-6.2-sol", "anthropic/claude-opus-5-6", "opencode-go/deepseek-v4.1-flash"];
  // Identifiants et ordre du catalogue de Pi : les plus anciens y passent souvent devant.
  const catalog = ["anthropic/claude-fable-5", "anthropic/claude-fable-5-2", "anthropic/claude-haiku-4-5-20251001", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-6",
    "openai/chat-latest", "openai/gpt-4.1", "openai/gpt-4o-2024-08-06", "openai/gpt-6.2-sol", "openai/gpt-6.3-astra",
    "opencode-go/claude-haiku-5-5", "opencode-go/minimax-m4", "opencode-go/qwen3.8-max", "opencode-go/deepseek-v4.1-flash", "opencode-go/gpt-5.6-luna", "opencode-go/gpt-6-luna"]
    .map(id => ({ id, name: id, provider: id.split("/")[0]!, connected: true, contextWindow: 1, suggested: suggested.includes(id) }));
  assert.deepEqual(orderModels(catalog, ["openai", "anthropic", "opencode-go"]).map(model => model.id), [
    "openai/gpt-6.2-sol", "openai/gpt-6.3-astra", "openai/gpt-4.1", "openai/gpt-4o-2024-08-06", "openai/chat-latest",
    "anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-6", "anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5", "anthropic/claude-fable-5-2", "anthropic/claude-fable-5", "anthropic/claude-haiku-4-5-20251001",
    // Plusieurs marques : le numéro ne dit pas laquelle est la plus récente, il tient seulement les vieux modèles à l'écart.
    "opencode-go/deepseek-v4.1-flash", "opencode-go/gpt-6-luna", "opencode-go/gpt-5.6-luna", "opencode-go/claude-haiku-5-5", "opencode-go/minimax-m4", "opencode-go/qwen3.8-max"]);
});

test("la préférence de sandbox persiste et écarte les profils inconnus", t => {
  const { root } = journal(t);
  for (const childSandbox of ["local", "gondolin"] as const) {
    writePreferences(root, { childSandbox });
    writePreferences(root, { effort: "high" });
    assert.equal(readPreferences(root).childSandbox, childSandbox);
  }
  writeFileSync(join(root, "preferences.json"), JSON.stringify({ childSandbox: "autre", effort: "low" }));
  assert.deepEqual(readPreferences(root), { effort: "low" });
});

test("enregistrer une préférence garde les clés inconnues et refuse d'écraser un fichier illisible", async t => {
  const { root } = journal(t), path = join(root, "preferences.json"), stored = () => JSON.parse(readFileSync(path, "utf8")) as unknown;
  // Un moteur gardé des semaines par le service ne connaît ni les clés ni les valeurs ajoutées depuis.
  writeFileSync(path, JSON.stringify({ reglageFutur: { a: 1 }, childSandbox: "profil-futur", model: "openai/gpt-4.1", effort: "low" }));
  assert.deepEqual(writePreferences(root, { effort: "", advisor: "off" }), { model: "openai/gpt-4.1", advisor: "off" });
  assert.deepEqual(stored(), { reglageFutur: { a: 1 }, childSandbox: "profil-futur", model: "openai/gpt-4.1", advisor: "off" });

  const control = createEngineControl({ access: createModelAccess({}), session: () => undefined, authDirectory: root, signal: new AbortController().signal });
  for (const text of ['{ "favoriteModels": ["a/b"], "compactAt": 100000, }', "[]", "null"]) {
    writeFileSync(path, text);
    assert.deepEqual(readPreferences(root), {}, "un fichier illisible n'empêche pas un lancement");
    await assert.rejects(control.setDefault({ effort: "low" }), /Could not save settings\. Check that preferences\.json/);
    assert.equal(readFileSync(path, "utf8"), text, "le fichier de la personne reste tel quel");
  }
  writeFileSync(path, "");
  assert.deepEqual(writePreferences(root, { effort: "low" }), { effort: "low" }, "un fichier vide n'a rien à perdre");
});

test("l’ancien profil gondolin-rw, enregistré ou imposé, devient la VM unique", async t => {
  const { sandboxAtStartup } = await import("../src/child-sandbox.ts");
  const { root } = journal(t);
  writeFileSync(join(root, "preferences.json"), JSON.stringify({ childSandbox: "gondolin-rw", effort: "low" }));
  assert.deepEqual(readPreferences(root), { childSandbox: "gondolin", effort: "low" });
  assert.deepEqual(sandboxAtStartup(undefined, readPreferences(root).childSandbox), { session: "gondolin" });
  assert.deepEqual(sandboxAtStartup("gondolin-rw", "local"), { session: "gondolin", override: "gondolin" });
});

test("la page lit gondolin-rw d’un moteur lancé avant la VM unique comme la VM", () => {
  const settings = parseFrame(JSON.stringify({ type: "settings", settings: { ...settingsOf(),
    sandbox: { session: "gondolin-rw", default: "gondolin-rw", override: "gondolin-rw", checks: [] } } }));
  assert.deepEqual(settings?.type === "settings" && settings.settings.sandbox, { session: "gondolin", default: "gondolin", override: "gondolin", checks: [] });
  const result = parseFrame(JSON.stringify({ type: "sandbox_result", request: "t", profile: "gondolin-rw", result: { ok: true, launchMs: 1, readyMs: 2 } }));
  assert.equal(result?.type === "sandbox_result" && result.profile, "gondolin");
  const testing = parseFrame(JSON.stringify({ type: "sandbox_testing", request: "t", profile: "gondolin-rw" }));
  assert.equal(testing?.type === "sandbox_testing" && testing.profile, "gondolin");
});

test("le profil au démarrage suit la variable puis la préférence puis le profil local", async () => {
  const { sandboxAtStartup } = await import("../src/child-sandbox.ts");
  assert.deepEqual(sandboxAtStartup(undefined, undefined), { session: "local" });
  assert.deepEqual(sandboxAtStartup(undefined, "gondolin"), { session: "gondolin" });
  assert.deepEqual(sandboxAtStartup("local", "gondolin"), { session: "local", override: "local" });
  // Une ligne `OCTAVE_CHILD_SANDBOX=` d'un .env vaut une variable absente : le moteur démarre.
  assert.deepEqual(sandboxAtStartup("", "gondolin"), { session: "gondolin" });
  assert.throws(() => sandboxAtStartup("autre", "gondolin"), /OCTAVE_CHILD_SANDBOX/);
});

test("le moteur vérifie, prépare et teste hors du tour et du journal, sans changer le profil actif", timeout, async t => {
  const { root, log } = journal(t);
  const access = { ...createModelAccess({}), async providers() { return []; }, async verifyAccess() { return { state: "verified" as const }; } };
  const model = access.resolve("openai/gpt-4.1", { requireAuth: false });
  const session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model, "max"), interrupt() {}, async runTurn() { return "fini"; } };
  const hub = new EngineHub(session, log);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let checks = 0;
  hub.bindControl(createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory: root,
    signal: new AbortController().signal, sandbox: { session: "local", override: "local" }, setup: {
      async status() { checks++; return []; },
      async prepare(_signal, notify) { notify("progression privée"); await waiting; },
      async test(profile) { return { ok: false, error: "échec privé " + profile }; },
    } }));
  const peer = new Peer();
  hub.attach(peer);
  const send = (type: string, extra = {}) => hub.handle(peer, JSON.stringify({ type, id: type, ...extra }));
  // Le choix « en écriture » d'une version précédente s'affiche comme la VM unique.
  writeFileSync(join(root, "preferences.json"), JSON.stringify({ childSandbox: "gondolin-rw" }));
  hub.handle(peer, JSON.stringify({ type: "settings", id: "ancien" }));
  await until(() => !!peer.ack("ancien"));
  assert.equal(peer.of("settings").at(-1)?.settings.sandbox?.default, "gondolin");
  hub.handle(peer, JSON.stringify({ type: "set_default", id: "rw", childSandbox: "gondolin-rw" }));
  await until(() => !!peer.ack("rw"));
  assert.equal(peer.ack("rw")?.ok, false, "la page ne propose plus que local et gondolin");
  send("set_default", { childSandbox: "gondolin" });
  await until(() => !!peer.ack("set_default"));
  assert.equal(peer.ack("set_default")?.ok, true);
  assert.deepEqual(peer.of("settings").at(-1)?.settings.sandbox, { session: "local", override: "local", default: "gondolin", checks: [] });
  assert.equal(readPreferences(root).childSandbox, "gondolin");
  const before = checks;
  send("sandbox_prepare");
  send("settings");
  await until(() => !!peer.ack("settings"));
  assert.ok(checks > before);
  assert.ok(peer.raw.includes("progression privée"));
  assert.equal(peer.ack("sandbox_prepare")?.ok, true);
  release();
  await until(() => peer.of("sandbox_progress").at(-1)?.state === "done");
  // Le test attend la fin de la préparation : il essaierait sinon une VM à moitié installée.
  send("sandbox_test", { profile: "gondolin" });
  await until(() => !!peer.of("sandbox_result").length);
  assert.ok(peer.raw.includes("échec privé gondolin"));
  for (const frame of [...peer.of("sandbox_progress"), ...peer.of("sandbox_result")]) assert.deepEqual(parseFrame(JSON.stringify(frame)), frame);
  assert.doesNotMatch(readFileSync(log.path, "utf8"), /progression privée|échec privé/);
  send("set_default", { id: "invalide", childSandbox: "autre", effort: "high" });
  assert.equal(peer.ack("invalide")?.ok, false);
});

test("le moteur accuse immédiatement les opérations longues de sandbox et permet d’annuler la préparation", timeout, async t => {
  const { log } = journal(t);
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return "fini"; } }, log);
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  hub.bindControl(fakeControl({ setup: {
    async prepare(signal, notify) {
      notify("Installation…");
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));
      throw new Error("Setup canceled.");
    },
    async test() { await waiting; return { ok: true, launchMs: 2000, readyMs: 11000 }; },
  } }));
  const peer = new Peer(), other = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "sandbox_prepare", id: "p" }));
  assert.equal(peer.ack("p")?.ok, true);
  hub.attach(other);
  assert.equal(other.of("sandbox_progress").at(-1)?.message, "Installation…");
  hub.handle(other, JSON.stringify({ type: "sandbox_prepare", id: "p2" }));
  assert.equal(other.ack("p2")?.ok, false);
  hub.handle(other, JSON.stringify({ type: "sandbox_test", id: "pendant", profile: "gondolin" }));
  assert.equal(other.ack("pendant")?.ok, false, "pas de VM pendant une préparation");
  hub.handle(other, JSON.stringify({ type: "sandbox_cancel", id: "c" }));
  assert.equal(other.ack("c")?.ok, true);
  await until(() => peer.of("sandbox_progress").at(-1)?.state === "failed");
  const canceled = peer.of("sandbox_progress").at(-1)!;
  assert.deepEqual([canceled.message, canceled.canceled], ["Setup canceled.", true], "une page distingue une annulation d'une panne");
  assert.deepEqual(parseFrame(JSON.stringify(canceled)), canceled);
  hub.handle(peer, JSON.stringify({ type: "sandbox_test", id: "t", profile: "gondolin" }));
  assert.equal(peer.ack("t")?.ok, true);
  hub.handle(other, JSON.stringify({ type: "sandbox_test", id: "t2", profile: "local" }));
  assert.equal(other.ack("t2")?.ok, false, "un seul test à la fois");
  hub.handle(other, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  await hub.waitForTurn();
  assert.ok(other.ack("s")?.ok);
  assert.equal(peer.of("sandbox_result").length, 0);
  finish();
  await until(() => peer.of("sandbox_result").length === 1);
  assert.equal(other.of("sandbox_result").length, 0);
  const state = initialState();
  for (const frame of peer.frames) {
    const parsed = parseFrame(JSON.stringify(frame));
    if (parsed) reduce(state, parsed);
    if (frame.type === "sandbox_testing") assert.equal(state.testing?.request, "t");
  }
  assert.equal(state.testing, undefined);
  assert.deepEqual(state.sandboxTest?.result, { ok: true, launchMs: 2000, readyMs: 11000 });
  // La préparation lancée depuis un autre onglet n'efface pas le résultat affiché ici.
  reduce(state, { type: "sandbox_progress", state: "running", message: "Alpine image…" });
  assert.deepEqual(state.sandboxTest?.result, { ok: true, launchMs: 2000, readyMs: 11000 });
  hub.handle(other, JSON.stringify({ type: "sandbox_test", id: "t3", profile: "local" }));
  assert.equal(other.ack("t3")?.ok, true, "le test fini libère le suivant");
});

test("le filtre global des workers traverse le moteur, persiste et refuse un sélecteur inconnu", timeout, async t => {
  const {root,log} = journal(t);
  const real = createModelAccess({ OPENCODE_GO_API_KEY: "fixture" });
  const access = { ...real, async verifyAccess() { return { state: "verified" as const }; } };
  const model = real.resolve("opencode-go/deepseek-v4.1-flash");
  const session = { closed:false, agent:{state:{model}}, thinking:thinkingPolicy(model,"max") };
  const control = () => createEngineControl({ access, session: () => session as unknown as AgentSession,
    authDirectory:join(root,"settings"), routingHome:root, signal:new AbortController().signal });
  const hub = new EngineHub({closed:false, interrupt(){}, async runTurn(){ return ""; }}, log);
  hub.bindControl(control());
  const peer = new Peer();
  hub.attach(peer);
  await until(()=>peer.of("settings").length>0);
  const initial = peer.of("settings")[0]!.settings.workerFilter!;
  assert.equal(initial.allow,null);
  assert.ok(initial.available.includes("opencode-go/hy4"));
  const allow = ["opencode-go/gpt-6-luna"];
  const command = {type:"set_worker_filter",id:"save",allow,crossProvider:true,expected:{allow:null,crossProvider:false}};
  hub.handle(peer,JSON.stringify(command));
  await until(()=>!!peer.ack("save"));
  assert.equal(peer.ack("save")?.ok,true);
  assert.deepEqual(peer.of("settings").at(-1)?.settings.workerFilter?.allow,allow);
  hub.handle(peer,JSON.stringify({...command,id:"stale",allow:null,crossProvider:false}));
  await until(()=>!!peer.ack("stale"));
  assert.equal(peer.ack("stale")?.ok,false);
  hub.handle(peer,JSON.stringify({...command,id:"refuse",allow:["other/nonexistent"],expected:{allow,crossProvider:true}}));
  await until(()=>!!peer.ack("refuse"));
  assert.equal(peer.ack("refuse")?.ok,false);
  const actual = (await control().settings()).workerFilter!;
  assert.deepEqual(actual.allow,allow);
  assert.equal(actual.crossProvider,true);
  assert.equal(statSync(join(root,".octave","routing.json")).mode & 0o777,0o600);
  hub.detach(peer);
});

test("un routing.json illisible ne cache pas les réglages et ne refuse pas un changement appliqué", timeout, async t => {
  const { root, log } = journal(t);
  const real = createModelAccess({ OPENCODE_GO_API_KEY: "fixture" });
  const access = { ...real, async verifyAccess() { return { state: "verified" as const }; } };
  const model = real.resolve("opencode-go/deepseek-v4.1-flash");
  const session = { closed: false, agent: { state: { model } }, thinking: thinkingPolicy(model, "max"), async waitForResumeSave() {},
    configure({ effort }: { effort?: string }) { if (effort) session.thinking = thinkingPolicy(model, effort as "low"); } };
  mkdirSync(join(root, ".octave"), { mode: 0o700 });
  writeFileSync(join(root, ".octave", "routing.json"), '{ "crossProvider": true, }');
  const control = createEngineControl({ access, session: () => session as unknown as AgentSession, authDirectory: join(root, "settings"), routingHome: root, signal: new AbortController().signal });
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  hub.bindControl(control);
  const peer = new Peer();
  hub.attach(peer);
  await until(() => peer.of("settings").length === 1);
  assert.equal(peer.of("settings")[0]!.settings.workerFilter, undefined);
  hub.handle(peer, JSON.stringify({ type: "configure", id: "a", effort: "low" }));
  await until(() => peer.ack("a") !== undefined);
  assert.deepEqual([peer.ack("a"), peer.of("settings").at(-1)!.settings.effort], [{ type: "ack", id: "a", ok: true }, "low"]);
  // Le fichier reste à réparer : l'enregistrer d'ici l'écraserait.
  hub.handle(peer, JSON.stringify({ type: "set_worker_filter", id: "b", allow: null, crossProvider: false, expected: { allow: null, crossProvider: false } }));
  await until(() => peer.ack("b") !== undefined);
  assert.match(JSON.stringify(peer.ack("b")), /Invalid or unreadable worker routing config/);
});

test("une publication en échec ne transforme pas un changement appliqué en refus", timeout, async t => {
  const { log } = journal(t);
  const control = fakeControl({ async settings() { throw new Error("lecture impossible"); } });
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  hub.bindControl(control);
  const peer = new Peer();
  hub.attach(peer);
  hub.handle(peer, JSON.stringify({ type: "configure", id: "a", effort: "low" }));
  await until(() => peer.ack("a") !== undefined);
  assert.equal(control.state.effort, "low");
  assert.deepEqual(peer.ack("a"), { type: "ack", id: "a", ok: true });
  // Demander les réglages, en revanche, échoue bien.
  hub.handle(peer, JSON.stringify({ type: "settings", id: "b" }));
  await until(() => peer.ack("b") !== undefined);
  assert.deepEqual(peer.ack("b"), { type: "ack", id: "b", ok: false, reason: "Could not read settings." });
});
