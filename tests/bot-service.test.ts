import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import type { BotDetail, BotReply, BotRequest } from "../gui/bot-contract.ts";
import { modelAsk } from "../gui/server/bot-model.ts";
import { Bots, quiet, settingsChange } from "../gui/server/bots.ts";
import type { BotsOptions } from "../gui/server/bots.ts";
import { Inbound } from "../src/bot/inbound.ts";
import { Memory } from "../src/bot/memory.ts";
import { BotStore, DEFAULT_SETTINGS } from "../src/bot/store.ts";
import { EventInbox } from "../src/event-inbox.ts";
import { ExecutionStore } from "../src/execution-store.ts";

/** Dans `failures`, un moteur qui ne démarre plus jamais. */
const broken = "toujours";
const START = Date.parse("2026-12-23T10:00:00Z"), DAY = 86_400_000, limit = { timeout: 20_000 };
async function until(done: () => unknown, what: string) { for (const end = Date.now() + 8000; !await done(); await pause(5)) if (Date.now() > end) assert.fail(`Attente trop longue : ${what}`); }

/** Service sans vrai moteur : chaque lancement est noté, et l'essai décide quand un moteur sort. */
async function setup(t: TestContext, options: Partial<BotsOptions> = {}) {
  const settings = realpathSync(mkdtempSync(join(tmpdir(), "octave-bots-"))), clock = { now: START };
  const engines: { folder: string; flags: readonly string[]; directory: string; live: boolean; end(requested?: boolean): void | Promise<void> }[] = [], sent: { url: string; body: { text: string } }[] = [];
  const failures: string[] = [], stores: BotStore[] = [], opened: Bots[] = [];
  const launch: BotsOptions["launch"] = async (folder, flags, ended) => {
    const failure = failures.shift();
    if (failure) { if (failure !== broken) throw new Error(failure); failures.push(broken); throw new Error("Panne"); }
    const directory = flags[1]!, row = { folder, flags, directory, live: true, end(requested = false) { if (!row.live) return; row.live = false; ended(requested); } };
    engines.push(row);
    return { id: `m${engines.length}`, stop: async () => { await row.end(true); } };
  };
  const open = async () => {
    const bots = new Bots({ settings, launch, session: async () => { throw new Error("Aucune session dans cet essai."); }, now: () => clock.now, tickMs: 10, retryMs: [0, 0], watchMs: 200, ask: async () => ({ text: '{"summary":"","operations":[]}' }),
      fetch: (async (url: string, init: { body: string }) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response("ok"); }) as unknown as typeof fetch, ...options });
    await bots.start();
    opened.push(bots);
    const ask = <A extends BotRequest["action"]>(request: Extract<BotRequest, { action: A }> | BotRequest & { action: A }) => bots.request(request as BotRequest) as Promise<BotReply<A>>;
    return { bots, ask, close: async () => { await bots.close(); bots.release(); } };
  };
  t.after(async () => { for (const bots of opened) { await bots.close(); bots.release(); } for (const store of stores) try { store.close(); } catch { /* Déjà fermée par l'essai. */ } rmSync(settings, { recursive: true, force: true }); });
  const service = await open();
  /** Bot créé et démarré, avec la base vue du moteur et une vraie boîte d'événements. */
  const create = async (change: object = {}) => {
    const { bot } = await service.ask({ action: "create", settings: { name: "Nova", timezone: "Europe/Paris", ...change } });
    await until(async () => (await service.ask({ action: "get", bot: bot.id })).bot.state === "idle", "démarrage");
    const directory = join(settings, "bots", bot.id), store = new BotStore(directory, { now: () => clock.now }), session = crypto.randomUUID(), log = join(settings, "sessions", session);
    stores.push(store);
    mkdirSync(log, { recursive: true, mode: 0o700 });
    writeFileSync(join(log, "session.json"), JSON.stringify({ sessionId: session, cwd: directory }), { mode: 0o600 });
    const execution = await ExecutionStore.open(log);
    await execution.close();
    store.setMeta("inbox", execution.root);
    store.setMeta("session", session);
    return { id: bot.id, store, inbound: () => store.all<{ id: string; status: string; deposited: number; prompt: string }>("SELECT id, status, deposited, prompt FROM inbound ORDER BY at, id") };
  };
  const get = async (id: string): Promise<BotDetail> => (await service.ask({ action: "get", bot: id })).bot;
  return { settings, clock, engines, sent, failures, open, create, get, ...service };
}

test("le battement ne tourne que de la création du premier bot au retrait du dernier", async t => {
  const start = t.mock.method(globalThis, "setInterval"), stop = t.mock.method(globalThis, "clearInterval");
  const tickMs = 12_345;
  const live = () => start.mock.calls.filter(call => call.arguments[1] === tickMs && !stop.mock.calls.some(end => end.arguments[0] === call.result)).length;
  const { ask, close, open } = await setup(t, { tickMs });
  await ask({ action: "list" });
  assert.equal(live(), 0);
  const create = async (name: string) => (await ask({ action: "create", settings: { name } })).bot.id;
  const first = await create("Nova"), next = await create("Lune");
  assert.equal(live(), 1);
  await ask({ action: "remove", bot: first });
  assert.equal(live(), 1);
  await ask({ action: "remove", bot: next });
  assert.equal(live(), 0);
  await create("Soleil");
  assert.equal(live(), 1);
  await close();
  assert.equal(live(), 0);
  const reopened = await open();
  assert.equal(live(), 1);
  await reopened.close();
  assert.equal(live(), 0);
});

test("un bot créé démarre dans son dossier privé, s'arrête, repart avec sa conversation et se supprime", limit, async t => {
  const { settings, engines, ask, create, get } = await setup(t);
  const { id, store } = await create({ model: "openai/gpt-4.1-mini", effort: "low" });
  assert.deepEqual([engines[0]!.folder, engines[0]!.flags], [join(settings, "bots", id, "home"), ["--bot", join(settings, "bots", id), "--model", "openai/gpt-4.1-mini", "--effort", "low"]]);
  assert.equal((await ask({ action: "stop", bot: id })).bot.state, "stopped");
  assert.equal(engines[0]!.live, false);
  assert.equal((await ask({ action: "start", bot: id })).bot.state, "idle");
  assert.deepEqual(engines[1]!.flags.slice(-2), ["--resume", store.meta("session")]);
  store.setMeta("busy", "2026-12-23T10:00:00Z");
  assert.equal((await get(id)).state, "working");
  assert.deepEqual(await ask({ action: "open", bot: id }), { engine: "m2" });
  await ask({ action: "remove", bot: id });
  assert.equal(existsSync(join(settings, "bots", id)), false);
  await assert.rejects(ask({ action: "get", bot: id }), /does not exist/);
});

test("un moteur qui tombe est relancé, puis laissé à la personne après plusieurs échecs", limit, async t => {
  const { engines, ask, create, get, failures } = await setup(t), { id } = await create();
  engines[0]!.end();
  await until(() => engines.length === 2, "relance");
  failures.push("Panne A", "Panne A", "Panne B", "Panne B");
  engines[1]!.end();
  await until(async () => /several times/.test((await get(id)).problem ?? ""), "abandon");
  assert.equal((await get(id)).state, "error");
  assert.equal((await ask({ action: "notifications" })).items[0]!.title, "Nova stopped");
  failures.length = 0;
  assert.equal((await ask({ action: "start", bot: id })).bot.state, "idle");
  // `octave service stop SESSION` arrête aussi un bot : il ne revient pas de lui-même.
  engines.at(-1)!.end(true);
  await pause(50);
  assert.equal((await get(id)).state, "stopped");
});

test("un bot qui ne démarre plus est abandonné, même longtemps après son dernier départ", limit, async t => {
  const { engines, clock, create, get, failures } = await setup(t), { id } = await create();
  // Un moteur qui a tenu rend ses essais au bot, une seule fois.
  clock.now += 3 * 3_600_000;
  failures.push(broken);
  engines[0]!.end();
  const start = Date.now();
  while (!/several times/.test((await get(id)).problem ?? "")) { clock.now += 3_600_000; assert.ok(Date.now() - start < 5000, "toujours relancé"); await pause(5); }
  assert.equal(engines.length, 1);
});

test("départs, arrêts et ouvertures qui se croisent finissent dans l'état demandé en dernier", limit, async t => {
  const gates: (() => void)[] = [], service = await setup(t), { settings, engines, ask, create, get } = service, { id, store } = await create();
  // Un moteur qui met du temps à sauvegarder.
  const slow = (at: number) => { const { end } = engines[at]!; let release!: () => void; const wait = new Promise<void>(done => { release = done; }); gates.push(release); engines[at]!.end = async requested => { await wait; await end(requested); }; return release; };
  let release = slow(0);
  const stopping = ask({ action: "stop", bot: id }), starting = ask({ action: "start", bot: id });
  await pause(30);
  release();
  await stopping;
  assert.equal((await starting).bot.state, "idle");
  assert.deepEqual([engines.length, engines[1]!.live], [2, true]);
  // Ouvrir pendant un arrêt rend le moteur suivant, jamais celui qui s'en va.
  release = slow(1);
  const leaving = ask({ action: "stop", bot: id }), opening = ask({ action: "open", bot: id }) as unknown as Promise<{ engine: string }>;
  await pause(30);
  release();
  await leaving;
  assert.equal((await opening).engine, "m3");
  // Arrêté pendant un changement de dossier : il ne repart pas.
  const project = join(settings, "projet");
  mkdirSync(project);
  release = slow(2);
  const moving = ask({ action: "update", bot: id, change: { folder: project } });
  await pause(30);
  // La page rouvre un bot qui se dit au repos : pendant qu'il s'en va, il ne le dit plus.
  assert.equal((await get(id)).state, "starting");
  const last = ask({ action: "stop", bot: id });
  await pause(5);
  assert.equal((await get(id)).state, "stopped");
  release();
  await Promise.all([moving, last]);
  await pause(30);
  assert.deepEqual([(await get(id)).state, engines.length], ["stopped", 3]);
  // Vivant mais sans accès au modèle : « démarrer » relance un moteur, qui relit les clés.
  await ask({ action: "start", bot: id });
  store.setMeta("problem", "Access denied.");
  assert.equal((await get(id)).state, "error");
  await ask({ action: "start", bot: id });
  assert.equal(engines.length, 5);
});

test("la base d'un bot en panne n'atteint ni le service ni les autres bots", limit, async t => {
  const { engines, ask, create, get } = await setup(t), a = await create(), b = await create({ name: "Vega" }), caught: unknown[] = [];
  const note = (error: unknown) => caught.push(error);
  process.on("unhandledRejection", note);
  t.after(() => process.off("unhandledRejection", note));
  assert.equal((await ask({ action: "list" })).bots.length, 2);
  a.store.run("DROP TABLE notifications");
  a.store.run("ALTER TABLE meta RENAME TO ailleurs");
  engines[0]!.end();
  await pause(100);
  assert.deepEqual(caught, []);
  const { bots } = await ask({ action: "list" });
  assert.deepEqual(bots.map(bot => [bot.name, bot.state]).sort(), [["Nova", "error"], ["Vega", "idle"]]);
  assert.equal((await get(b.id)).state, "idle");
});

test("une base abîmée ne prive les autres bots ni de leur départ, ni de leurs hooks, ni de leurs notifications", limit, async t => {
  const { settings, engines, open, create, close } = await setup(t), a = await create({ name: "Abîmé" }), b = await create({ name: "Sain" }), c = { id: "b_00000000000c" };
  await close();
  a.store.run("ALTER TABLE meta RENAME TO ailleurs"); a.store.run("ALTER TABLE automations RENAME TO perdues"); a.store.run("ALTER TABLE notifications RENAME TO egarees");
  mkdirSync(join(settings, "bots", c.id), { mode: 0o700 });
  writeFileSync(join(settings, "bots", c.id, "bot.db"), "pas une base", { mode: 0o600 });
  const before = engines.length, { ask } = await open();
  await until(() => engines.length === before + 1, "relance du bot sain");
  const { automation, secret } = await ask({ action: "automation", bot: b.id, draft: { name: "CI", instruction: "Lis", enabled: true, trigger: { type: "hook" } } });
  const url = automation.trigger.type === "hook" ? automation.trigger.url : assert.fail();
  assert.equal((await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, body: "Panne" })).status, 202);
  await ask({ action: "automation-do", bot: b.id, id: automation.id, do: "run" });
  b.store.notify("message", "Bonjour", "Texte");
  assert.equal((await ask({ action: "notifications" })).items[0]!.title, "Bonjour");
  await ask({ action: "read" });
  assert.equal(b.store.get<{ read: number }>("SELECT read FROM notifications")!.read, 1);
  assert.deepEqual((await ask({ action: "watch", revision: 1 })).bots.map(bot => [bot.id, bot.unreadable === true]).sort(), [[a.id, true], [b.id, false], [c.id, true]].sort());
  await assert.rejects(ask({ action: "get", bot: c.id }), /data cannot be read/);
  for (const { id } of [a, c]) await ask({ action: "remove", bot: id });
  assert.deepEqual([(await ask({ action: "list" })).bots.map(bot => bot.id), readdirSync(join(settings, "bots")).filter(name => name.startsWith("b_"))], [[b.id], [b.id]]);
});

test("un bot réparé pendant que le service tourne reçoit de nouveau ses hooks, à la même adresse", limit, async t => {
  const { settings, open, create, ask: first, close } = await setup(t), { id, store } = await create();
  const { automation, secret } = await first({ action: "automation", bot: id, draft: { name: "CI", instruction: "Lis", enabled: true, trigger: { type: "hook" } } });
  const url = automation.trigger.type === "hook" ? automation.trigger.url : assert.fail(), path = join(settings, "bots", id, "bot.db");
  await close();
  store.close();
  const sound = readFileSync(path);
  writeFileSync(path, "pas une base");
  const { ask } = await open();
  await assert.rejects(ask({ action: "get", bot: id }), /data cannot be read/);
  writeFileSync(path, sound);
  await until(async () => { const { trigger } = (await ask({ action: "get", bot: id })).bot.automations[0]!; return trigger.type === "hook" && trigger.url === url; }, "adresse du hook");
  assert.equal((await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, body: "Panne" })).status, 202);
});

test("un bot arrêté puis redémarré pendant son départ finit avec un moteur", limit, async t => {
  let hold: Promise<void> | undefined, release = () => {};
  const live = new Set<string>(), kit = await setup(t, { launch: async (_folder, flags, _ended) => { const id = `m${Math.random()}`; await hold; live.add(id); return { id, stop: async () => { live.delete(id); } }; } });
  const { ask, create, get } = kit, { id } = await create();
  for (const action of ["start", "open"] as const) {
    await ask({ action: "stop", bot: id });
    hold = new Promise(done => { release = done; });
    const first = ask({ action: "start", bot: id });
    await pause(20);
    const stopping = ask({ action: "stop", bot: id }), again = ask({ action, bot: id } as BotRequest & { action: "start" | "open" });
    await pause(20);
    release(); hold = undefined;
    await Promise.all([first, stopping, again]);
    assert.deepEqual([(await get(id)).state, live.size], ["idle", 1], action);
  }
});

test("un bot qu'on supprime pendant un envoi lent ne peut plus être relancé", limit, async t => {
  let answer = () => {};
  const { engines, ask, create } = await setup(t, { fetch: (() => new Promise(done => { answer = () => done(new Response("ok")); })) as unknown as typeof fetch }), { id, store } = await create();
  const { channel } = await ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/x", enabled: true }), at = store.iso();
  store.insert("outbound", { id: "o1", at, channel: channel.id, channel_name: "Équipe", text: "Bonjour", status: "waiting", decided_at: at, changed_at: at });
  await until(() => store.get("SELECT 1 FROM outbound WHERE status = 'sending'"), "envoi");
  const removing = ask({ action: "remove", bot: id });
  await pause(20);
  await assert.rejects(ask({ action: "start", bot: id }), /being deleted/);
  answer();
  await removing;
  assert.deepEqual(engines.filter(engine => engine.live), []);
});

test("un verrou tenu par le moteur n'arrête pas le service, et l'issue d'un envoi n'y est pas perdue", limit, async t => {
  let lock = () => {}, sends = 0;
  const { ask, create } = await setup(t, { fetch: (async () => { sends++; lock(); return new Response("ok"); }) as unknown as typeof fetch }), { id, store } = await create();
  store.run("BEGIN IMMEDIATE");
  const start = Date.now();
  await pause(60);
  await ask({ action: "list" });
  assert.ok(Date.now() - start < 400, "sans rien à écrire, le battement n'attend pas le verrou");
  await assert.rejects(ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/x", enabled: true }), /This bot is busy/);
  store.run("ROLLBACK");
  const { channel } = await ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/x", enabled: true }), at = store.iso();
  lock = () => store.run("BEGIN IMMEDIATE");
  store.insert("outbound", { id: "o1", at, channel: channel.id, channel_name: "Équipe", text: "Bonjour", status: "waiting", decided_at: at, changed_at: at });
  await until(() => sends === 1, "envoi");
  await pause(700);
  store.run("ROLLBACK");
  await until(() => store.get<{ status: string }>("SELECT status FROM outbound")!.status === "sent", "issue écrite");
  assert.equal(sends, 1);
});

test("une session du bot antérieure à sa dernière reprise lui appartient encore", limit, async t => {
  const { settings, bots, create } = await setup(t), { id, store } = await create(), first = store.meta("session")!, second = crypto.randomUUID(), other = crypto.randomUUID();
  for (const [session, from] of [[second, first], [other, undefined]] as const) {
    mkdirSync(join(settings, "sessions", session), { mode: 0o700 });
    writeFileSync(join(settings, "sessions", session, "session.json"), JSON.stringify({ sessionId: session, cwd: join(settings, "bots", id), ...(from ? { resumedFrom: from } : {}) }), { mode: 0o600 });
  }
  store.setMeta("session", second);
  assert.deepEqual([first, second, first.slice(0, 13), `${second}@complete`, other, ""].map(session => bots.owner(session)), [id, id, id, id, undefined, undefined]);
});

test("un dossier absent un moment ne fait pas oublier la conversation, une session supprimée si", limit, async t => {
  const { settings, ask, create, engines } = await setup(t), { id, store } = await create(), session = store.meta("session");
  await ask({ action: "stop", bot: id });
  store.setMeta("wanted", undefined);
  renameSync(join(settings, "sessions"), join(settings, "debranche"));
  await pause(60);
  assert.equal(store.meta("session"), session);
  renameSync(join(settings, "debranche"), join(settings, "sessions"));
  rmSync(join(settings, "sessions", session!), { recursive: true });
  await until(() => store.meta("session") === undefined, "oubli");
  void engines;
});

test("des redémarrages sans un mot ne font pas perdre la conversation", limit, async t => {
  const { settings, engines, ask, create } = await setup(t), { id, store } = await create(), spoken = store.meta("session")!, logs = join(settings, "sessions");
  mkdirSync(join(logs, spoken, "resume"), { mode: 0o700 });
  writeFileSync(join(logs, spoken, "resume", "current.json"), "{}", { mode: 0o600 });
  // Deux reprises où personne n'a parlé : elles n'ont rien enregistré.
  for (let silent = 0, from = spoken; silent < 2; silent++) {
    const next = crypto.randomUUID();
    mkdirSync(join(logs, next), { mode: 0o700 });
    writeFileSync(join(logs, next, "session.json"), JSON.stringify({ sessionId: next, cwd: join(settings, "bots", id), resumedFrom: from }), { mode: 0o600 });
    store.setMeta("session", from = next);
  }
  await ask({ action: "stop", bot: id });
  await ask({ action: "start", bot: id });
  assert.deepEqual(engines.at(-1)!.flags.slice(-2), ["--resume", spoken]);
});

test("une conversation impossible à reprendre laisse sa place à une nouvelle, la mémoire reste", limit, async t => {
  const { engines, failures, ask, create } = await setup(t), { id, store } = await create();
  await ask({ action: "remember", bot: id, text: "Aime le thé", subject: "personne", kind: "preference" });
  await ask({ action: "stop", bot: id });
  store.insert("exchanges", { at: store.iso(), origin: "owner", label: "Conversation", session: "s", request: "Bonjour", reply: "Bonjour", status: "done" });
  failures.push("Engine stopped: Cannot resume. Missing file or directory.");
  assert.equal((await ask({ action: "start", bot: id })).bot.state, "idle");
  assert.equal(engines.at(-1)!.flags.includes("--resume"), false);
  assert.equal((await ask({ action: "memory", bot: id })).total, 1);
  assert.equal((await ask({ action: "notifications", bot: id })).items[0]!.title, "New conversation");
});

test("un moteur qui n'a pas fini de sauvegarder ne fait pas perdre la conversation", limit, async t => {
  const { engines, create, failures, open, close } = await setup(t), { id, store } = await create();
  await close();
  failures.push("Engine stopped: Session lineage already in use or resume registry inaccessible.");
  const again = await open();
  await until(() => engines.length === 2, "second essai");
  assert.deepEqual(engines[1]!.flags.slice(-2), ["--resume", store.meta("session")]);
  assert.deepEqual((await again.ask({ action: "notifications", bot: id })).items, []);
});

test("couper ou rendre les sessions relance le bot, changer leur nombre non", limit, async t => {
  const { engines, ask, create } = await setup(t), { id } = await create();
  await ask({ action: "update", bot: id, change: { sessions: 5 } });
  await pause(50);
  assert.equal(engines.length, 1);
  // Sa consigne et ses fonctions Python sont lues au départ du moteur : sans relance, il croirait encore pouvoir en ouvrir.
  await ask({ action: "update", bot: id, change: { sessions: 0 } });
  await until(() => engines.length === 2, "relance sans sessions");
  assert.ok(engines[1]!.flags.includes("--resume"));
  await ask({ action: "update", bot: id, change: { sessions: 2 } });
  await until(() => engines.length === 3, "relance avec sessions");
});

test("changer de dossier ouvre une autre conversation, changer de modèle attend la fin du tour", limit, async t => {
  const { settings, engines, ask, create, get } = await setup(t), { id, store } = await create();
  store.setMeta("busy", "x");
  await ask({ action: "update", bot: id, change: { model: "openai/gpt-4.1" } });
  await pause(50);
  assert.equal(engines.length, 1);
  store.setMeta("busy", undefined);
  await until(() => engines.length === 2, "relance avec le modèle");
  assert.ok(engines[1]!.flags.includes("openai/gpt-4.1") && engines[1]!.flags.includes("--resume"));
  await until(async () => (await get(id)).state === "idle", "repos");
  const project = join(settings, "projet"), before = store.meta("inbox")!;
  mkdirSync(project);
  new Inbound(store).receive({ id: "h1", source: "CI", origin: "hook", ref: "a", prompt: "Texte", trust: "external" });
  await until(() => new EventInbox(before, () => {}).pending().length === 1, "dépôt");
  await ask({ action: "update", bot: id, change: { folder: project } });
  await until(() => engines.length === 3, "relance dans le dossier");
  assert.deepEqual([engines[2]!.folder, engines[2]!.flags.includes("--resume")], [project, false]);
  // L'événement qui attendait suit la conversation : l'ancienne, rouverte plus tard, ne le traitera pas une seconde fois.
  assert.deepEqual([new EventInbox(before, () => {}).pending(), store.get<{ status: string; deposited: number }>("SELECT status, deposited FROM inbound")!].map(item => ({ ...item })), [{}, { status: "waiting", deposited: 0 }]);
  // Revenir au choix d'Octave nomme ce modèle : sans cela, la reprise garderait l'ancien.
  await until(async () => (await get(id)).state === "idle", "repos");
  writeFileSync(join(settings, "preferences.json"), JSON.stringify({ model: "openai/gpt-4.1-mini" }), { mode: 0o600 });
  await ask({ action: "update", bot: id, change: { model: "" } });
  await until(() => engines.length === 4, "relance avec le modèle d'Octave");
  assert.ok(engines[3]!.flags.includes("openai/gpt-4.1-mini"));
  assert.equal((await get(id)).model, "openai/gpt-4.1-mini");
  await assert.rejects(ask({ action: "update", bot: id, change: { folder: "/nulle/part" } }), /Folder not found/);
});

test("le service retrouve ses bots au redémarrage, sauf ceux que la personne a arrêtés", limit, async t => {
  const { settings, engines, ask, create, open, close } = await setup(t), first = await create(), second = await create({ name: "Écho" });
  await ask({ action: "stop", bot: second.id });
  first.store.insert("outbound", { id: "o_1", at: "2026-12-23T10:00:00Z", channel: "c", channel_name: "Équipe", text: "Bonjour", status: "sending", changed_at: "2026-12-23T10:00:00Z" });
  mkdirSync(join(settings, "bots", "b_000000000000"), { mode: 0o700 });
  await close();
  const before = engines.length, again = await open(), { bots } = await again.ask({ action: "list" });
  await until(() => engines.length === before + 1, "relance du premier");
  assert.deepEqual(bots.map(bot => [bot.name, bot.unreadable]).sort(), [["Bot", true], ["Nova", undefined], ["Écho", undefined]], "un bot illisible reste dans la liste");
  assert.equal((await again.ask({ action: "get", bot: second.id })).bot.state, "stopped");
  const [item] = (await again.ask({ action: "activity", bot: first.id })).items;
  assert.ok(item!.type === "out" && item!.status === "unknown", "un envoi coupé ne repart pas");
});

test("les crons sonnent une fois, même après une longue absence, et attendent un bot arrêté", limit, async t => {
  const { clock, ask, create } = await setup(t), { id, inbound } = await create();
  const { automation } = await ask({ action: "automation", bot: id, draft: { name: "Matin", instruction: "Fais le point", enabled: true, trigger: { type: "cron", expression: "0 9 * * *", timezone: "Europe/Paris" } } });
  assert.equal(automation.nextAt, "2026-12-24T08:00:00.000Z");
  await ask({ action: "stop", bot: id });
  clock.now += 3 * DAY;
  await pause(40);
  assert.deepEqual(inbound(), []);
  await ask({ action: "start", bot: id });
  await until(() => inbound()[0]?.deposited, "dépôt");
  await pause(40);
  assert.equal(inbound().length, 1);
  assert.match(inbound()[0]!.prompt, /^\[3 planned occurrences were missed[^]*\nFais le point$/);
  await ask({ action: "automation-do", bot: id, id: automation.id, do: "run" });
  assert.equal(inbound().length, 2);
  const once = await ask({ action: "automation", bot: id, draft: { name: "Une fois", instruction: "Rappelle", enabled: true, trigger: { type: "once", at: new Date(clock.now + 1000).toISOString() } } });
  clock.now += 2000;
  await until(() => inbound().length === 3, "date unique");
  assert.equal((await ask({ action: "get", bot: id })).bot.automations.find(row => row.id === once.automation.id)!.enabled, false);
  await assert.rejects(ask({ action: "automation", bot: id, draft: { name: "x", instruction: "y", enabled: true, trigger: { type: "cron", expression: "* * *", timezone: "Europe/Paris" } } }), /five fields/);
});

test("un hook n'entre qu'avec son secret, jamais depuis une page web, et garde son adresse au redémarrage", limit, async t => {
  const { ask, create, open, close, settings } = await setup(t), { id, inbound, store } = await create();
  const { automation, secret } = await ask({ action: "automation", bot: id, draft: { name: "CI", instruction: "Résume", enabled: true, trigger: { type: "hook" } } });
  const url = automation.trigger.type === "hook" ? automation.trigger.url : assert.fail();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/hooks\/a_[0-9a-f]{10}$/);
  assert.equal(store.meta("port"), new URL(url).port, "retenue dès qu'elle est montrée, même si le service meurt aussitôt");
  const call = (headers: Record<string, string> = {}, body = "Panne", at = url) => fetch(at, { method: "POST", headers: { Authorization: `Bearer ${secret}`, ...headers }, body }).then(async response => [response.status, await response.json()]);
  assert.deepEqual(await call({ "Idempotency-Key": "1" }), [202, { status: "accepted" }]);
  assert.deepEqual(await call({ "Idempotency-Key": "1" }), [202, { status: "duplicate" }]);
  assert.equal((await call({ Authorization: "Bearer faux" }))[0], 401);
  assert.equal((await call({ Origin: "https://exemple.test" }))[0], 403);
  assert.equal((await call({}, "Panne", url.replace(/a_.*/, "a_0000000000")))[0], 401);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await call({}, "x".repeat(300_000)).catch(() => [413]))[0], 413);
  assert.equal(inbound().length, 1);
  assert.doesNotMatch(JSON.stringify(store.all("SELECT * FROM automations")), new RegExp(secret!));
  const fresh = await ask({ action: "automation-secret", bot: id, id: automation.id });
  assert.equal((await call())[0], 401);
  assert.equal((await call({ Authorization: `Bearer ${fresh.secret}` }))[0], 202);
  for (let i = 0; i < 60; i++) assert.equal((await call({ Authorization: "Bearer faux" }))[0], 401);
  // Deux appels sont déjà entrés. Ceux qui n'avaient pas le secret n'ont pris la place de personne.
  const entered = async (count: number) => { for (let i = 0; i < count; i++) { assert.equal((await call({ Authorization: `Bearer ${fresh.secret}` }))[0], 202, `appel ${i}`); store.run("UPDATE inbound SET status = 'answered'"); } };
  await entered(58);
  assert.deepEqual(await call({ Authorization: `Bearer ${fresh.secret}` }), [429, { error: "Too many calls. Try again in a minute." }]);
  await close();
  const again = await open(), [row] = (await again.ask({ action: "get", bot: id })).bot.automations;
  assert.deepEqual(row!.trigger, { type: "hook", url });
  await again.close();
  // Le port est pris pendant l'arrêt : la personne apprend que l'adresse a changé.
  const other = createServer((_, response) => { response.end(); });
  t.after(() => { other.close(); other.closeAllConnections(); });
  await new Promise<void>(done => { other.listen(Number(new URL(url).port), "127.0.0.1", done); });
  const moved = await open(), { bot } = await moved.ask({ action: "get", bot: id });
  assert.notDeepEqual(bot.automations[0]!.trigger, { type: "hook", url });
  await until(async () => (await moved.ask({ action: "notifications", bot: id })).items.length, "adresse changée");
  const [notice, ...others] = (await moved.ask({ action: "notifications", bot: id })).items;
  assert.equal(others.length, 0);
  assert.deepEqual([notice!.title, notice!.target, notice!.text.includes("CI")], ["Hook address changed", { view: "automations" }, true]);
  // Le port enregistré est perdu avec son fichier : même message.
  await moved.close();
  rmSync(join(settings, "bots", "gateway.json"));
  const lost = await open();
  await until(async () => (await lost.ask({ action: "notifications", bot: id })).items.length === 2, "adresse perdue");
});

test("un texte de hook étrange n'arrête ni les suivants ni les envois, et un secret n'est pas affiché", limit, async t => {
  const { ask, create } = await setup(t), { id, inbound } = await create();
  const { automation, secret } = await ask({ action: "automation", bot: id, draft: { name: "CI", instruction: "Lis", enabled: true, trigger: { type: "hook" } } });
  const url = (automation.trigger as { url: string }).url, send = (body: string) => fetch(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, body }).then(reply => reply.status);
  for (const body of ["\0", "début\0fin", "password=hunter2abc"]) assert.equal(await send(body), 202);
  await until(() => inbound().every(row => row.deposited), "dépôt");
  assert.deepEqual(inbound().map(row => row.prompt).sort(), ["[Empty event]", "débutfin", "password=hunter2abc"]);
  assert.doesNotMatch(JSON.stringify(await ask({ action: "activity", bot: id })), /hunter2abc/);
  // Le dernier hook parti, plus rien n'écoute ; un nouveau reprend la même adresse.
  await ask({ action: "automation-do", bot: id, id: automation.id, do: "remove" });
  await assert.rejects(send("trop tard"));
  const again = await ask({ action: "automation", bot: id, draft: { name: "CI", instruction: "Lis", enabled: true, trigger: { type: "hook" } } });
  assert.equal(new URL((again.automation.trigger as { url: string }).url).port, new URL(url).port);
});

test("un arrêt pendant les envois laisse les suivants en attente", limit, async t => {
  const { ask, create, close, open, sent } = await setup(t, { fetch: ((_: string, { signal }: { signal: AbortSignal }) => new Promise((_done, fail) => { signal.addEventListener("abort", () => fail(new Error("coupé")), { once: true }); })) as unknown as typeof fetch });
  const { id, store } = await create(), { channel } = await ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/x", enabled: true }), at = store.iso();
  for (const name of ["o1", "o2", "o3"]) store.insert("outbound", { id: name, at, channel: channel.id, channel_name: "Équipe", text: name, status: "waiting", decided_at: at, changed_at: at });
  await until(() => store.get("SELECT 1 FROM outbound WHERE status = 'sending'"), "envoi");
  await close();
  assert.deepEqual(store.all<{ status: string }>("SELECT status FROM outbound ORDER BY id").map(row => row.status), ["unknown", "waiting", "waiting"]);
  void open; void sent;
});

test("les rappels déjà sonnés ne bouchent pas la liste des automatisations", limit, async t => {
  const { create, clock } = await setup(t), { store } = await create(), inbound = new Inbound(store);
  for (let index = 0; index < 70; index++) {
    inbound.save({ name: `Rappel ${index}`, instruction: "x", enabled: true, trigger: { type: "once", at: new Date(clock.now + 1000).toISOString() } }, "agent");
    clock.now += 2000;
    inbound.tick();
  }
  assert.equal(inbound.rows().length, 70);
  clock.now += 8 * DAY;
  inbound.save({ name: "Suivant", instruction: "x", enabled: true, trigger: { type: "cron", expression: "0 9 * * *", timezone: "UTC" } }, "agent");
  assert.equal(inbound.rows().length, 1);
});

test("une demande mal formée est refusée clairement, et la limite tient quand tout arrive ensemble", limit, async t => {
  const { settings, ask, create } = await setup(t), { id } = await create({ notifications: { quiet: { from: "22:00", to: "07:00" } } });
  for (const request of [{ action: "update", bot: id, change: null }, { action: "update", bot: id, change: 5 }, { action: "update", bot: id }, { action: "update", bot: id, change: { consolidation: null } }, { action: "automation", bot: id, draft: null },
    { action: "automation", bot: id, draft: { name: "x", instruction: "x", trigger: [] } }, { action: "goal", bot: id, definition: "x" }, { action: "create" }, { action: "read", ids: 5 }, { action: "read", ids: [5] }])
    await assert.rejects(ask(request as never), /Invalid request\.$/);
  // JSON perd un champ `undefined` : seul `null` retire les heures calmes.
  const { bot } = await ask({ action: "update", bot: id, change: { notifications: { quiet: null } } as never });
  assert.equal(bot.settings.notifications.quiet, undefined);
  const many = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => ask({ action: "create", settings: { name: `Lot ${index}`, folder: settings } })));
  assert.deepEqual([many.filter(item => item.status === "fulfilled").length, (await ask({ action: "list" })).bots.length], [7, 8]);
});

test("un envoi attend l'accord, part une seule fois, et un refus ne part jamais", limit, async t => {
  const { ask, create, sent, engines, get } = await setup(t), { id, store } = await create();
  const { channel } = await ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/a", enabled: true });
  const { Outbox } = await import("../src/bot/outbox.ts"), outbox = new Outbox(store);
  const yes = outbox.send("Version prête", "équipe"), no = outbox.send("Brouillon", channel.id);
  assert.equal((await get(id)).waiting, 2);
  assert.deepEqual((await get(id)).outbox.map(item => item.id).sort(), [yes.id, no.id].sort());
  await pause(40);
  assert.equal(sent.length, 0);
  await ask({ action: "decide", bot: id, id: yes.id, approve: true });
  await ask({ action: "decide", bot: id, id: no.id, approve: false });
  await until(() => outbox.row(yes.id).status === "sent", "envoi");
  await pause(40);
  assert.deepEqual((await get(id)).outbox, []);
  assert.deepEqual(sent.map(row => [row.url, row.body.text]), [["https://exemple.test/a", "Version prête"]]);
  await assert.rejects(ask({ action: "decide", bot: id, id: no.id, approve: true }), /already been decided/);
  await ask({ action: "update", bot: id, change: { outbox: "allow" } });
  assert.ok(outbox.send("Direct", "Équipe").decided_at);
  await until(() => sent.length === 2, "envoi direct");
  assert.throws(() => outbox.send("token: abcdef123456 password=hunter2", "Équipe"), /refuse passwords/);
  await assert.rejects(ask({ action: "channel", bot: id, name: "équipe", url: "https://exemple.test/b", enabled: true }), /already has this name/);
  await assert.rejects(ask({ action: "channel", bot: id, name: "Local", url: "file:///etc/passwd", enabled: true }), /http or https/);
  assert.equal(engines.length, 1);
});

test("un envoi que l'arrêt du service coupe avant son départ repart au démarrage suivant", limit, async t => {
  const { Unsent } = await import("../src/connectors/request.ts"), { Outbox } = await import("../src/bot/outbox.ts");
  const calls: string[] = [], stopping = [() => new Unsent("ABORTED"), () => new DOMException("Arrêté.", "AbortError")];
  const request = (_url: string, { signal, body }: { signal: AbortSignal; body: string }) => {
    calls.push((JSON.parse(body) as { text: string }).text);
    const failure = stopping[calls.length - 1];
    return failure ? new Promise((_done, fail) => signal.addEventListener("abort", () => fail(failure()))) : Promise.resolve(new Response("ok"));
  };
  const { ask, create, close, open } = await setup(t, { fetch: request as unknown as typeof fetch }), { id, store } = await create({ outbox: "allow" });
  await ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/a", enabled: true });
  const outbox = new Outbox(store), first = outbox.send("Pas parti", "Équipe").id;
  await until(() => calls.length === 1, "premier envoi");
  await close();
  assert.equal(outbox.row(first).status, "waiting");
  const again = await open();
  await until(() => calls.length === 2, "envoi repris");
  await again.close();
  // Celui-ci était parti : il ne repart pas.
  assert.equal(outbox.row(first).status, "unknown");
  await open();
  const second = outbox.send("Suivant", "Équipe").id;
  await until(() => outbox.row(second).status === "sent", "suivant");
  assert.deepEqual(calls, ["Pas parti", "Pas parti", "Suivant"]);
});

test("un envoi coupé reste inconnu, un envoi refusé par la destination échoue, une redirection n'est pas suivie", limit, async t => {
  const answers = [() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "EHOSTUNREACH", syscall: "read" } }); }, () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED", syscall: "connect" } }); },
    () => new Response(null, { status: 302, headers: { Location: "https://ailleurs.test" } }), () => new Response("non", { status: 404 })];
  const { ask, create } = await setup(t, { fetch: (async () => answers.shift()!()) as unknown as typeof fetch }), { id, store } = await create({ outbox: "allow" });
  await ask({ action: "channel", bot: id, name: "Équipe", url: "https://exemple.test/a?cle=privee", enabled: true });
  const { Outbox } = await import("../src/bot/outbox.ts"), outbox = new Outbox(store), rows: string[] = [];
  for (let i = 0; i < 4; i++) {
    const { id: message } = outbox.send(`Message ${i}`, "Équipe");
    await until(() => !["waiting", "sending"].includes(outbox.row(message).status), "issue");
    rows.push(`${outbox.row(message).status}: ${outbox.row(message).error}`);
  }
  assert.deepEqual(rows, ["unknown: The connection was cut. Check the destination before sending it again.", "failed: Could not reach the destination (ECONNREFUSED).",
    "failed: The destination answered HTTP 302.", "failed: The destination answered HTTP 404."]);
  assert.doesNotMatch(JSON.stringify(store.all("SELECT * FROM notifications")), /privee/);
});

test("un objectif se réveille pour ses étapes, compte ses tours et s'arrête quand plus rien n'avance", limit, async t => {
  const { clock, ask, create, get } = await setup(t), { id, store, inbound } = await create();
  const { Goals } = await import("../src/bot/goals.ts"), agent = new Goals(store);
  const proposed = agent.propose({ title: "Publier la v2", doneWhen: "La v2 est en ligne", review: "daily", budget: 1 });
  assert.throws(() => agent.evidence(proposed.id, "Fait"), /Only the owner/);
  assert.equal((await get(id)).waiting, 1);
  await ask({ action: "goal-status", bot: id, id: proposed.id, do: "accept" });
  const step = (minutes: number) => agent.next(proposed.id, "Relire", new Date(clock.now + minutes * 60_000).toISOString());
  step(10);
  clock.now += 11 * 60_000;
  await until(() => inbound().length === 1, "étape");
  assert.match(inbound()[0]!.prompt, /Step: Relire[^]*Turn 1 of 1/);
  step(10);
  clock.now += 11 * 60_000;
  await until(() => agent.view(proposed.id).log[0]!.text.includes("turns allowed"), "budget épuisé");
  assert.equal(inbound().length, 1);
  agent.evidence(proposed.id, "Brouillon écrit", "docs/v2.md");
  for (let day = 1; day <= 4; day++) {
    clock.now += DAY + 1000;
    await until(() => inbound().filter(row => row.id.includes(":review:")).length === Math.min(day, 3), `revue ${day}`);
    for (const row of inbound()) new Inbound(store).settle(row.id, "answered");
  }
  await until(() => agent.view(proposed.id).status === "waiting", "blocage");
  const stuck = agent.view(proposed.id);
  assert.deepEqual([stuck.stalled, stuck.waitingFor, stuck.nextReviewAt], [3, "a decision from the owner", undefined]);
  assert.match((await ask({ action: "notifications" })).items[0]!.title, /^Stuck/);
  await ask({ action: "goal-status", bot: id, id: proposed.id, do: "resume" });
  agent.claim(proposed.id, "https://exemple.test/v2 répond");
  assert.equal((await ask({ action: "goal-status", bot: id, id: proposed.id, do: "accept" })).goal.status, "done");
});

test("la consolidation passe la nuit, une fois, et rattrape une nuit manquée", limit, async t => {
  const calls: string[] = [];
  const { clock, ask, create, get } = await setup(t, { ask: async (model, _instructions, input) => {
    calls.push(model);
    const { exchanges } = JSON.parse(input) as { exchanges: { id: string }[] };
    return { text: JSON.stringify({ summary: "Un goût noté.", operations: [{ op: "add", text: "Boit du thé", about: "personne", kind: "preference", sources: [exchanges[0]!.id] }] }), cost: 0.02 };
  } }), { id, store } = await create({ consolidation: { model: "openai/gpt-4.1-nano", weekly: false, monthly: false } });
  store.insert("exchanges", { at: store.iso(), origin: "owner", label: "Conversation", session: "s", request: "Je bois du thé", reply: "Noté", status: "done" });
  await pause(40);
  assert.equal(calls.length, 0);
  store.setMeta("busy", "x");
  clock.now += 2 * DAY;
  await pause(40);
  assert.equal(calls.length, 0, "pas pendant un tour");
  store.setMeta("busy", undefined);
  await until(async () => (await get(id)).passes[0]?.status === "done", "passage");
  await pause(40);
  assert.deepEqual(calls, ["openai/gpt-4.1-nano"]);
  const [pass] = (await get(id)).passes;
  assert.deepEqual([pass!.kind, pass!.summary, pass!.cost, pass!.undoable], ["night", "Un goût noté.", 0.02, true]);
  assert.equal((await ask({ action: "undo", bot: id, pass: pass!.id })).pass.status, "undone");
  assert.equal((await ask({ action: "consolidate", bot: id, kind: "week" })).pass.status, "running");
  await until(async () => (await get(id)).passes[0]?.status === "nothing", "passage à la main");
});

test("la page suit les changements, reçoit chaque notification une fois, et les types coupés restent muets", limit, async t => {
  const { ask, create, clock } = await setup(t), { id, store } = await create({ notifications: { desktop: true, muted: ["goal"], quiet: { from: "22:00", to: "08:00" } } });
  const { revision } = await ask({ action: "list" });
  const waiting = ask({ action: "watch", revision });
  store.notify("goal", "Coupé", "");
  store.notify("message", "Bonjour", "Texte", { view: "activity" });
  const reply = await waiting;
  assert.ok(reply.revision > revision);
  assert.deepEqual(reply.fresh.map(item => [item.title, item.bot, item.desktop, item.target]), [["Bonjour", id, true, { view: "activity" }]]);
  assert.equal(reply.bots[0]!.unread, 1);
  assert.deepEqual((await ask({ action: "watch", revision: reply.revision })).fresh, [], "rien de neuf : réponse après le délai");
  clock.now = Date.parse("2026-12-23T22:30:00Z");
  store.notify("message", "La nuit", "");
  const night = await ask({ action: "watch", revision: reply.revision });
  assert.deepEqual(night.fresh.map(item => [item.title, item.desktop]), [["La nuit", false]]);
  await ask({ action: "read", bot: id });
  assert.deepEqual([(await ask({ action: "list" })).bots[0]!.unread, (await ask({ action: "watch", revision: 0 })).fresh], [0, []]);
  assert.equal((await ask({ action: "notifications", bot: id })).items.length, 3);
});

test("une page en arrière-plan lit sans attendre", limit, async t => {
  const { ask, create } = await setup(t, { watchMs: 60_000 });
  await create();
  const { revision } = await ask({ action: "list" });
  assert.equal((await ask({ action: "watch", revision, wait: false })).revision, revision);
});

test("deux bots ne portent pas le même nom", limit, async t => {
  const { ask, create } = await setup(t), { id } = await create(), taken = { message: "A bot is already named nova." };
  await assert.rejects(ask({ action: "create", settings: { name: " nova " } }), taken);
  const both = await Promise.allSettled([1, 2].map(() => ask({ action: "create", settings: { name: "Vega" } })));
  assert.deepEqual(both.map(item => item.status).sort(), ["fulfilled", "rejected"]);
  const vega = (await ask({ action: "list" })).bots.find(bot => bot.name === "Vega")!.id;
  await assert.rejects(ask({ action: "update", bot: vega, change: { name: "nova" } }), taken);
  assert.equal((await ask({ action: "update", bot: id, change: { name: "NOVA" } })).bot.name, "NOVA", "le sien, écrit autrement");
  await ask({ action: "remove", bot: id });
  assert.equal((await ask({ action: "update", bot: vega, change: { name: "nova" } })).bot.name, "nova");
});

test("la personne garde la main sur sa mémoire depuis la page", limit, async t => {
  const { ask, create, get } = await setup(t), { id, store } = await create(), memory = new Memory(store);
  const noted = memory.note({ text: "Travaille le matin", subject: "personne", kind: "preference", essential: true }, { trust: "agent", author: "agent", label: "Conversation" });
  assert.deepEqual((await get(id)).proposals.map(fact => fact.id), [noted.id]);
  const { fact } = await ask({ action: "fact", bot: id, id: noted.id, do: "accept" });
  assert.deepEqual([fact!.essential, fact!.trust], ["yes", "owner"]);
  const changed = await ask({ action: "remember", bot: id, id: noted.id, text: "Travaille le soir", subject: "personne", kind: "preference" });
  assert.deepEqual([changed.fact.essential, changed.fact.source.label], ["yes", "Written by you"]);
  const view = await ask({ action: "memory", bot: id, query: "travaille" });
  assert.deepEqual([view.facts.map(item => item.id), view.total, view.subjects], [[changed.fact.id], 1, [{ subject: "personne", facts: 1 }]]);
  assert.equal((await ask({ action: "page", bot: id, subject: "personne" })).body, "- Travaille le soir");
  assert.deepEqual((await ask({ action: "memory", bot: id, essential: true })).facts.map(item => item.id), [changed.fact.id]);
  assert.equal((await ask({ action: "fact", bot: id, id: changed.fact.id, do: "demote" })).fact!.essential, "no");
  assert.equal((await ask({ action: "memory", bot: id, essential: true })).total, 0);
  assert.equal((await ask({ action: "fact", bot: id, id: changed.fact.id, do: "promote" })).fact!.essential, "yes");
  const { fact: latest, before, merged } = await ask({ action: "trace", bot: id, id: changed.fact.id });
  assert.deepEqual([latest.text, before.map(item => item.text), merged], ["Travaille le soir", ["Travaille le matin"], []]);
  await ask({ action: "fact", bot: id, id: noted.id, do: "erase" });
  assert.equal((await ask({ action: "memory", bot: id, status: "superseded" })).total, 0);
});

test("les réglages reçus d'une page sont vérifiés un par un", () => {
  const known = { name: "Nova", ...DEFAULT_SETTINGS };
  const next = settingsChange(known, { consolidation: { ...known.consolidation, time: "04:30" }, notifications: { desktop: false, muted: ["goal", "goal"], quiet: { from: "22:00", to: "07:00" } } });
  assert.deepEqual([next.consolidation.time, next.notifications.muted, next.name], ["04:30", ["goal"], "Nova"]);
  for (const [change, reason] of [[{ name: " " }, /name/], [{ soul: "x".repeat(8001) }, /8000/], [{ model: "--serve" }, /Invalid model/], [{ effort: "énorme" }, /Invalid effort/], [{ timezone: "Mars/Base" }, /time zone/],
    [{ recall: 99 }, /Recall/], [{ consolidation: { time: "25:00" } }, /03:00/], [{ notifications: { muted: ["tout"] } }, /notification type/], [{ outbox: "toujours" }, /outbox/]] as const)
    assert.throws(() => settingsChange(known, change as never), reason);
  const settings = { ...known, timezone: "Europe/Paris", notifications: { desktop: true, muted: [], quiet: { from: "22:00", to: "07:00" } } };
  assert.deepEqual(["2026-12-23T20:59:00Z", "2026-12-23T21:00:00Z", "2026-12-24T05:59:00Z", "2026-12-24T06:00:00Z"].map(at => quiet(settings, Date.parse(at))), [false, true, true, false]);
});

test("l'appel de consolidation part sans outil, avec les clés du fichier d'Octave", limit, async t => {
  const settings = mkdtempSync(join(tmpdir(), "octave-bots-modele-")), envFile = join(settings, ".env.local"), bodies: { model: string; tools?: unknown; messages: { role: string; content: unknown }[] }[] = [], keys: (string | null)[] = [];
  t.after(() => rmSync(settings, { recursive: true, force: true }));
  writeFileSync(envFile, "OPENCODE_API_KEY=cle-du-fichier\n");
  let status = 200;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    keys.push(new Headers(init.headers).get("authorization"));
    if (status !== 200) return new Response('{"error":{"message":"demande privée refusée"}}', { status });
    bodies.push(JSON.parse(String(init.body)));
    return new Response(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: "{}" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const ask = modelAsk({ settings, envFile, environment: {} }), reply = await ask("opencode-go/deepseek-v4.1-flash", "Consigne", "Entrée");
  assert.equal(reply.text, "{}");
  assert.equal(keys.at(-1), "Bearer cle-du-fichier");
  assert.deepEqual([bodies[0]!.tools, bodies[0]!.messages.map(message => message.role)], [undefined, ["system", "user"]]);
  status = 401;
  await assert.rejects(ask("opencode-go/deepseek-v4.1-flash", "Consigne", "Entrée"), error => /refused or failed/.test((error as Error).message) && !/privée/.test((error as Error).message));
  await assert.rejects(ask("anthropic/claude-sonnet-5", "Consigne", "Entrée"));
});
