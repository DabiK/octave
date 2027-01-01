import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import type { BotDetail, BotReply, BotRequest } from "../gui/bot-contract.ts";
import { Bots } from "../gui/server/bots.ts";
import type { BotsOptions } from "../gui/server/bots.ts";
import { maskCredentialPatterns } from "../src/secrets.ts";
import { AgentRunError } from "../src/agent-run.ts";
import { Goals } from "../src/bot/goals.ts";
import { HOOK_SOURCE, Inbound } from "../src/bot/inbound.ts";
import { BotRuntime } from "../src/bot/runtime.ts";
import { Links } from "../src/bot/links.ts";
import type { InboundRow } from "../src/bot/inbound.ts";
import { Memory } from "../src/bot/memory.ts";
import { Outbox } from "../src/bot/outbox.ts";
import type { OutboundRow } from "../src/bot/outbox.ts";
import { BotSessions } from "../src/bot/sessions.ts";
import { BotStore } from "../src/bot/store.ts";
import { ConnectorError, splitText, unreached } from "../src/connectors/contract.ts";
import type { Connector, Listening } from "../src/connectors/contract.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import { engineCommand, type EngineControl } from "../src/engine/command.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import { paired } from "../src/chat-bots.ts";
import { discord } from "../src/connectors/discord.ts";
import { CONNECTORS } from "../src/connectors/index.ts";
import { telegram } from "../src/connectors/telegram.ts";
import { whatsapp } from "../src/connectors/whatsapp.ts";
import { TOKEN } from "./fixtures/telegram.ts";
import { accounts, bot as phone, nextSocket, self, type Socket } from "./fixtures/baileys.ts";
import { AUTRE, CAMILLE, CLE, messagerie } from "./fixtures/messagerie.ts";

const limit = { timeout: 20_000 };
async function until(done: () => unknown, what: string) { for (const end = Date.now() + 5000; !await done(); await pause(3)) if (Date.now() > end) assert.fail(`Attente trop longue : ${what}`); }

/** Le service avec une messagerie en mémoire et de faux moteurs, qui notent les commandes reçues. */
async function setup(t: TestContext, options: Partial<BotsOptions> = {}, max?: number) {
  const settings = realpathSync(mkdtempSync(join(tmpdir(), "octave-messageries-"))), wire = messagerie({ max }), clock = { ahead: 0 }, traces: string[] = [], posted: string[] = [];
  const commands: EngineControl[] = [], opened: Bots[] = [], stores: BotStore[] = [], refusals: string[] = [];
  const answer = (command: EngineControl): EngineMessage[] => {
    commands.push(command);
    const refusal = command.type === "configure" || command.type === "compact" ? refusals.shift() : undefined;
    if (refusal) throw new AgentRunError(refusal);
    if (command.type === "settings") return [{ type: "settings", settings: { model: "essai/a", effort: "medium", efforts: ["low", "medium", "high"], favoriteModels: ["essai/b"],
      models: [{ id: "essai/a", name: "Modèle A", connected: true }, { id: "autre/c", name: "Modèle C", connected: false }, { id: "essai/d", name: "Modèle D", connected: true }, { id: "essai/b", name: "Modèle B", connected: true }] } }] as unknown as EngineMessage[];
    if (command.type === "context") return [{ type: "context", context: { percent: 12.4 } }] as unknown as EngineMessage[];
    return [];
  };
  let engines = 0;
  const open = async () => {
    const bots = new Bots({ settings, now: () => Date.now() + clock.ahead, tickMs: 5, retryMs: [0, 0], watchMs: 200, connectors: [wire.connector], trace: line => traces.push(line), ask: async () => ({ text: '{"summary":"","operations":[]}' }), session: () => assert.fail("aucune session attendue"),
      launch: async (_folder, _flags, ended) => { engines++; let live = true; return { id: `m${engines}`, stop: async () => { if (live) { live = false; ended(true); } }, command: async command => answer(command) }; },
      fetch: (async (url: string, init: { body: string }) => { posted.push(`${url} ${(JSON.parse(init.body) as { text: string }).text}`); return new Response("ok"); }) as unknown as typeof fetch, ...options });
    await bots.start();
    opened.push(bots);
    const ask = <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => bots.request(request) as Promise<BotReply<A>>;
    return { ask, close: async () => { await bots.close(); bots.release(); } };
  };
  t.after(async () => { for (const bots of opened) { await bots.close(); bots.release(); } for (const store of stores) store.close(); rmSync(settings, { recursive: true, force: true }); });
  const service = await open();
  const create = async (name = "Nova") => {
    const { bot: { id } } = await service.ask({ action: "create", settings: { name, timezone: "Europe/Paris" } });
    await until(async () => (await service.ask({ action: "get", bot: id })).bot.state === "idle", "démarrage");
    const directory = join(settings, "bots", id), store = new BotStore(directory, { now: () => Date.now() + clock.ahead }), session = crypto.randomUUID(), log = join(settings, "sessions", session);
    stores.push(store);
    mkdirSync(log, { recursive: true, mode: 0o700 });
    writeFileSync(join(log, "session.json"), JSON.stringify({ sessionId: session, cwd: directory }), { mode: 0o600 });
    const execution = await ExecutionStore.open(log);
    await execution.close();
    store.setMeta("inbox", execution.root);
    store.setMeta("session", session);
    return { id, store, inbound: new Inbound(store), outbox: new Outbox(store), rows: () => store.all<InboundRow>("SELECT * FROM inbound ORDER BY rowid"), out: () => store.all<OutboundRow>("SELECT * FROM outbound ORDER BY rowid") };
  };
  const get = async (id: string): Promise<BotDetail> => (await service.ask({ action: "get", bot: id })).bot;
  const link = (bot: string, key = CLE) => service.ask({ action: "link", bot, type: "essai", credentials: { key } });
  const says = (pattern: RegExp) => until(() => wire.texts().some(text => pattern.test(text)), `message ${pattern}`);
  /** Bot dont Camille a déjà envoyé le code. */
  const linked = async (name?: string) => {
    const bot = await create(name), { invite, link: made } = await link(bot.id);
    wire.write(invite!.code);
    await says(/You are connected to/);
    wire.sent.length = 0;
    return { ...bot, link: made.id };
  };
  return { settings, wire, clock, traces, posted, commands, refusals, engines: () => engines, open, create, get, link, says, linked, ...service };
}

test("un compte se relie avec un code à usage unique, et personne d'autre n'est écouté", limit, async t => {
  const { wire, create, link, says, get, traces } = await setup(t), bot = await create();
  const { link: made, invite } = await link(bot.id);
  assert.deepEqual([made.account, made.person, made.pairing], ["@nova", undefined, true]);
  assert.match(invite!.code, /^[A-HJ-NP-Z2-9]{10}$/);
  wire.write("Bonjour");
  await says(/^This bot only answers its owner\./);
  // Une commande ne passe pas avant l'association.
  wire.write("!status");
  await until(() => wire.sent.length === 2, "second rappel");
  wire.write(` ${invite!.code.toLowerCase()} `);
  await says(/^You are connected to Nova\..*!help lists the/s);
  await until(async () => (await get(bot.id)).links[0]!.state === "online", "en ligne");
  assert.deepEqual((await get(bot.id)).links.map(({ person, pairing }) => [person, pairing]), [["@camille", undefined]]);
  assert.deepEqual([wire.published.includes("model"), wire.published.includes("yes")], [true, false]);
  assert.equal(bot.rows().length, 0, "le code n'est pas un message");
  // Le code est mort, et le même nom ne suffit pas.
  const before = wire.sent.length;
  wire.write(invite!.code, { from: AUTRE });
  wire.write("!stop", { from: AUTRE });
  wire.write("Je suis Camille", { from: AUTRE });
  wire.write("Dans un groupe", { direct: false, address: { conversation: "groupe" } });
  wire.write("Le vrai message");
  await until(() => bot.rows().length === 1, "message reçu");
  assert.deepEqual([bot.rows()[0]!.prompt, wire.sent.length], ["Le vrai message", before]);
  assert.doesNotMatch(traces.join("\n"), /Camille|vrai message|c-7001/);
});

test("cinq mauvais codes ou dix minutes éteignent un code, et un nouveau peut relier quelqu'un d'autre", limit, async t => {
  const { wire, create, link, ask, says, get, clock } = await setup(t), bot = await create(), { link: made, invite } = await link(bot.id);
  for (let index = 0; index < 5; index++) wire.write("AAAAAAAAAA", { from: AUTRE });
  await says(/^Too many wrong codes\./);
  wire.write(invite!.code);
  await pause(40);
  assert.equal((await get(bot.id)).links[0]!.person, undefined);
  const late = await ask({ action: "link-invite", bot: bot.id, id: made.id });
  clock.ahead = 11 * 60_000;
  wire.write(late.invite.code);
  await pause(40);
  assert.deepEqual((await get(bot.id)).links.map(({ person, pairing }) => [person, pairing]), [[undefined, undefined]]);
  const good = await ask({ action: "link-invite", bot: bot.id, id: made.id });
  wire.write(good.invite.code);
  await says(/You are connected/);
  // La personne reliée garde la main tant que le nouveau code n'est pas reçu.
  const next = await ask({ action: "link-invite", bot: bot.id, id: made.id });
  wire.write("Encore moi");
  await until(() => bot.rows().length === 1, "message de la première personne");
  wire.write(next.invite.code, { from: AUTRE });
  await until(() => wire.sent.at(-1)?.to.conversation === "c-7002", "seconde personne");
  wire.write("Et maintenant ?");
  await pause(40);
  assert.equal(bot.rows().length, 1, "la première n'est plus écoutée");
});

test("un message reçu garde son adresse, compte une fois, et reprend au bon endroit après un redémarrage", limit, async t => {
  const { wire, linked, close, open } = await setup(t), bot = await linked();
  wire.write("Regarde les paiements", { id: "fixe", address: { conversation: "c-7001", thread: "f1" }, attachments: ["photo"] });
  wire.write("Regarde les paiements", { id: "fixe" });
  await until(() => bot.rows().length === 1, "message reçu");
  const [row] = bot.rows();
  assert.deepEqual([row!.origin, row!.ref, JSON.parse(row!.address!), row!.trust], ["channel", bot.link, { conversation: "c-7001", thread: "f1" }, "agent"]);
  assert.match(row!.prompt, /^Regarde les paiements\n\n\[Attached, not read: photo\]$/);
  await close();
  wire.write("Pendant l'arrêt", { attachments: [] });
  await open();
  await until(() => bot.rows().length === 2, "message de l'arrêt");
  assert.equal(bot.rows()[1]!.prompt, "Pendant l'arrêt");
  wire.write("", { attachments: ["voice message"] });
  await until(() => wire.texts().includes("I can only read text here for now, not a voice message."), "message illisible");
});

test("une réponse repart d'où la demande est venue, en morceaux, sans jamais doubler un envoi", limit, async t => {
  const { wire, linked, says } = await setup(t, {}, 120), bot = await linked();
  const receive = async (id: string) => { const n = bot.rows().length; wire.write("Question", { id, address: { conversation: "c-7001", thread: id } }); await until(() => bot.rows().length === n + 1, id); return bot.rows().at(-1)!.id; };
  const first = await receive("f1");
  await receive("f2");
  // Le deuxième morceau attend son tour : le premier n'est pas renvoyé.
  wire.failures.send.push({ error: new ConnectorError("retry", "Slow down.", 1) });
  bot.inbound.settle(first, "answered", `${"a".repeat(100)}\n\n${"b".repeat(100)}\n\n${"c".repeat(100)}`);
  await says(/^c+$/);
  assert.deepEqual(wire.sent.map(item => [item.text[0], item.to.thread]), [["a", "f1"], ["b", "f1"], ["c", "f1"]]);
  assert.equal(bot.out().at(-1)!.status, "sent");
  // Coupé après l'envoi : l'issue est inconnue, donc rien ne repart.
  wire.failures.send.push({ error: new ConnectorError("unknown", "Cut."), after: true });
  const second = await receive("f3");
  bot.inbound.settle(second, "answered", "Une seule fois");
  await until(() => bot.out().some(row => row.status === "unknown"), "issue inconnue");
  await pause(60);
  assert.equal(wire.texts().filter(text => text === "Une seule fois").length, 1);
  // Un tour raté le dit là où la question a été posée.
  bot.inbound.settle(await receive("f4"), "failed");
  await says(/^I could not finish this request/);
  assert.equal(wire.sent.findLast(item => /could not finish/.test(item.text))?.to.thread, "f4");
});

test("une réponse qui n'est pas partie repart aussitôt, puis au rythme d'une vraie panne", limit, async t => {
  const { wire, linked, says, traces, clock, get } = await setup(t), bot = await linked();
  const lost = () => ({ error: new ConnectorError("retry", "Could not reach Essai (ECONNRESET).", undefined, "ECONNRESET") });
  const answer = async (text: string) => { const n = bot.rows().length; wire.write("Question"); await until(() => bot.rows().length === n + 1, "question"); bot.inbound.settle(bot.rows().at(-1)!.id, "answered", text); };
  wire.failures.send.push(lost());
  const asked = performance.now();
  await answer("Première");
  await says(/^Première$/);
  assert.ok(performance.now() - asked < 2500, "bien avant les cinq secondes d'une vraie panne");
  assert.deepEqual([wire.texts().filter(text => text === "Première").length, bot.out().at(-1)!.status], [1, "sent"]);
  assert.ok(traces.some(line => line.endsWith("essai send retry (ECONNRESET)")), "le journal dit quelle panne");
  // Rien n'est annoncé comme perdu.
  assert.equal(bot.store.get("SELECT 1 FROM notifications WHERE kind = 'error'"), undefined);
  wire.failures.send.push(lost(), lost());
  await answer("Seconde");
  await until(() => !wire.failures.send.length, "deux essais perdus");
  await pause(700);
  assert.equal(wire.texts().includes("Seconde"), false);
  clock.ahead += 5000;
  await says(/^Seconde$/);
  // Une demande d'écoute perdue ne fait pas passer la messagerie pour coupée ; deux de suite, si.
  const seen: string[] = [], watch = async (failures: number) => { seen.length = 0; const n = wire.calls.listen; for (let i = 0; i < failures; i++) wire.failures.listen.push(lost().error); while (wire.calls.listen < n + failures) { seen.push((await get(bot.id)).links[0]!.state); await pause(1); } };
  await watch(1);
  assert.deepEqual([...new Set(seen)], ["online"]);
  await watch(40);
  assert.ok(seen.includes("offline"));
  // La messagerie demande d'attendre : rien n'est écouté pendant ce temps, et cela se voit dès la première fois.
  await until(async () => (await get(bot.id)).links[0]!.state === "online", "rattrapage");
  wire.failures.listen.push(new ConnectorError("retry", "Slow down.", 400));
  await until(async () => (await get(bot.id)).links[0]!.state === "offline", "écoute freinée");
});

test("une bulle montre que le bot réfléchit, et la réponse attend celle qui est en route, ou l'annule", limit, async t => {
  const { wire, linked, says, clock, ask } = await setup(t), bot = await linked();
  const receive = async (id: string) => { const n = bot.rows().length; wire.write("Question", { id }); await until(() => bot.rows().length === n + 1, id); return bot.rows().at(-1)!.id; };
  const first = await receive("b1");
  await pause(40);
  assert.equal(wire.waits.length, 0, "pas lu, le bot ne réfléchit pas encore");
  bot.inbound.settle(first, "working");
  for (const n of [1, 2, 3]) { await until(() => wire.waits.length === n, `signe ${n}`); await pause(30); assert.equal(wire.waits.length, n, "pas plus d'un toutes les trois secondes"); clock.ahead += 3000; }
  await until(() => wire.waits.length === 4, "signe 4");
  const { bubble } = wire.waits[0]!;
  assert.ok(Number.isSafeInteger(bubble) && bubble > 0 && bubble < 2 ** 31);
  assert.deepEqual(wire.waits.map(item => [item.to.conversation, item.bubble === bubble, item.step]), [["c-7001", true, 0], ["c-7001", true, 1], ["c-7001", true, 2], ["c-7001", true, 3]]);
  // Un message en cours de route la remplace : une autre s'ouvre aussitôt.
  bot.outbox.send("J'avance", "essai");
  await says(/^J'avance$/);
  await until(() => wire.waits.length === 5, "nouvelle bulle");
  assert.deepEqual([wire.waits[4]!.bubble > bubble, wire.waits[4]!.step], [true, 0]);
  // Un signe encore en route quand la réponse est prête : elle l'attend, sinon il s'afficherait après elle.
  let arrive = () => {};
  wire.slow.typing = new Promise(done => { arrive = done; });
  clock.ahead += 3000;
  await until(() => wire.waits.length === 6, "signe en route");
  bot.inbound.settle(first, "answered", "Voilà");
  await pause(60);
  assert.deepEqual([wire.texts().includes("Voilà"), bot.out().at(-1)!.status, wire.waits[5]!.signal.aborted], [false, "waiting", false]);
  arrive();
  await says(/^Voilà$/);
  clock.ahead += 3000;
  await pause(60);
  assert.equal(wire.waits.length, 6, "plus rien après la réponse");
  // Un signe qui n'aboutit pas s'arrête avant la réponse, et ne retient pas chacun de ses morceaux.
  wire.slow.typing = new Promise(() => {});
  const second = await receive("b2");
  bot.inbound.settle(second, "working");
  await until(() => wire.waits.length === 7, "signe perdu");
  assert.ok(wire.waits[6]!.bubble > wire.waits[5]!.bubble);
  const from = performance.now();
  bot.inbound.settle(second, "answered", `${"a".repeat(3995)}\n\n${"b".repeat(3995)}\n\nQuand même`);
  await says(/^Quand même$/);
  assert.ok(performance.now() - from < 3500, "une seule attente pour trois morceaux");
  assert.equal(wire.waits[6]!.signal.aborted, true);
  delete wire.slow.typing;
  // La messagerie demande de ralentir : les signes l'écoutent.
  wire.slow.refusal = new ConnectorError("retry", "Slow down.", 60_000);
  const third = await receive("b3");
  bot.inbound.settle(third, "working");
  await until(() => wire.waits.length === 8, "signe refusé");
  delete wire.slow.refusal;
  clock.ahead += 30_000;
  await pause(60);
  assert.equal(wire.waits.length, 8);
  clock.ahead += 31_000;
  await until(() => wire.waits.length === 9, "signes repris");
  // Arrêté, le bot ne réfléchit plus, même si sa demande n'est pas encore close.
  await ask({ action: "stop", bot: bot.id });
  bot.store.run("UPDATE inbound SET status = 'working' WHERE id = ?", third);
  const shown = wire.waits.length;
  clock.ahead += 3000;
  await pause(60);
  assert.equal(wire.waits.length, shown);
});

test("une réponse prête pendant qu'une bulle est en route n'est ni perdue à l'arrêt, ni envoyée à la personne remplacée", limit, async t => {
  const { wire, linked, open, close, says } = await setup(t), bot = await linked();
  const thinking = async (id: string, from = CAMILLE) => {
    const rows = bot.rows().length, signs = wire.waits.length;
    wire.write("Question", { id, from });
    await until(() => bot.rows().length === rows + 1, id);
    const row = bot.rows().at(-1)!.id;
    wire.slow.typing = new Promise(() => {});
    bot.inbound.settle(row, "working");
    await until(() => wire.waits.length > signs, "bulle en route");
    return row;
  };
  bot.inbound.settle(await thinking("p1"), "answered", "Gardée");
  await pause(40);
  await close();
  assert.deepEqual([bot.out().at(-1)!.status, wire.texts().includes("Gardée")], ["waiting", false]);
  delete wire.slow.typing;
  const { ask } = await open();
  await says(/^Gardée$/);
  await until(async () => (await ask({ action: "get", bot: bot.id })).bot.links[0]!.state === "online", "relié");
  bot.inbound.settle(await thinking("p2"), "answered", "Pour Camille seule");
  await pause(40);
  const { invite } = await ask({ action: "link-invite", bot: bot.id, id: bot.link });
  wire.write(invite.code, { from: AUTRE });
  await until(() => bot.out().some(row => row.text === "Pour Camille seule" && row.status === "failed"), "personne remplacée");
  await says(/You are connected to/);
  assert.equal(wire.texts().includes("Pour Camille seule"), false);
});

test("le service sait lui-même qu'une demande n'était pas partie, vers une messagerie comme vers un webhook", limit, async t => {
  let cuts = 0;
  const server = createServer(socket => { socket.on("error", () => {}); socket.once("data", () => { cuts++; socket.resetAndDestroy(); }); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.close(); });
  const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`, wire = messagerie(), codes: unknown[] = [];
  const connector: Connector = { ...wire.connector, async send(line, to, message) {
    if (codes.length) return wire.connector.send(line, to, message);
    await line.fetch(url, { method: "POST", body: "{}" }).catch((error: unknown) => { codes.push(unreached(error)); throw new ConnectorError(unreached(error) ? "retry" : "unknown", "Cut."); });
  } };
  const { ask, create } = await setup(t, { connectors: [connector], fetch: undefined }), bot = await create();
  const { invite } = await ask({ action: "link", bot: bot.id, type: "essai", credentials: { key: CLE } });
  wire.write(invite!.code);
  await until(() => wire.texts().some(text => /You are connected to/.test(text)), "message reparti");
  assert.deepEqual([codes, cuts], [["ECONNRESET"], 1]);
  await ask({ action: "update", bot: bot.id, change: { outbox: "allow" } });
  await ask({ action: "channel", bot: bot.id, name: "Équipe", url, enabled: true });
  const { id } = bot.outbox.send("Bonjour", "Équipe");
  await until(() => bot.outbox.row(id).status === "failed", "webhook coupé");
  assert.equal(bot.outbox.row(id).error, "Could not reach the destination (ECONNRESET).");
});

test("les commandes agissent sur Octave sans ouvrir de tour, et leurs choix se confirment", limit, async t => {
  const { wire, linked, says, commands, refusals } = await setup(t), bot = await linked();
  const send = async (text: string, answer: RegExp) => { wire.sent.length = 0; wire.write(text); await says(answer); };
  await send("!help", /!model: See or change the model/);
  assert.doesNotMatch(wire.texts().join("\n"), /\/model|!yes/);
  await send("!status", /\*\*Nova\*\* is ready\.[^]*Context: 12% used/);
  await send("!inconnue", /^Unknown command\. !help lists them\.$/);
  await send("!model", /^The model is essai\/a\./);
  // Les favoris d'abord ; ni le modèle en cours, ni ceux sans accès.
  assert.deepEqual(wire.sent[0]!.choices!.map(choice => choice.label), ["Modèle B", "Modèle D"]);
  assert.ok(wire.sent[0]!.choices!.every(choice => choice.id.length <= 64 && !choice.id.includes("essai")));
  wire.press("Modèle B", AUTRE);
  await pause(30);
  assert.equal(commands.some(command => command.type === "configure"), false, "un autre compte ne choisit rien");
  const old = wire.press("Modèle B");
  await says(/^Nova now uses Modèle B\.$/);
  assert.deepEqual(commands.at(-1), { type: "configure", model: "essai/b" });
  assert.equal(wire.settled.length, 1);
  await send("!model modèle", /^3 models match modèle\.$/);
  refusals.push("Wait for the end of the turn.");
  await send("!effort high", /^Wait for the end of the turn\.$/);
  await send("!effort max", /^This model accepts: low, medium, high\.$/);
  await send("!compact garde les chiffres", /^The conversation will be summarized/);
  assert.deepEqual(commands.at(-1), { type: "compact", instructions: "garde les chiffres" });
  await send("!stop", /^Nothing is running\.$/);
  bot.store.setMeta("busy", new Date().toISOString());
  await send("!stop", /^Stopping\./);
  assert.deepEqual(commands.at(-1), { type: "interrupt" });
  bot.store.setMeta("busy", undefined);
  assert.equal(bot.rows().length, 0, "aucune commande n'est devenue un message");
  // Un bouton oublié est refusé, sans rien faire.
  wire.sent.length = 0;
  bot.store.run("DELETE FROM choices");
  wire.pressId(old);
  await says(/^This button is too old\./);
  // Du texte qui commence comme une commande sans en être une reste un message.
  wire.write("! attention");
  await until(() => bot.rows().length === 1, "message ordinaire");
});

test("une nouvelle conversation se confirme, garde la mémoire et laisse passer ce qui attendait", limit, async t => {
  const { wire, linked, says, get, engines } = await setup(t), bot = await linked(), memory = new Memory(bot.store);
  memory.note({ text: "Le port est 8080", subject: "service" }, { trust: "owner", author: "owner", label: "Vous" });
  wire.write("Écrit avant");
  await until(() => bot.rows()[0]?.deposited === 1, "message remis à l'ancienne conversation");
  wire.write("!new");
  await says(/^Start a new conversation\?/);
  assert.equal(engines(), 1);
  wire.press("Start a new one");
  await says(/^New conversation\. What do you need\?$/);
  assert.deepEqual([engines(), (await get(bot.id)).sessionId, memory.view({}).total], [2, undefined, 1]);
  assert.deepEqual(bot.rows().map(row => [row.prompt, row.status, row.deposited]), [["Écrit avant", "waiting", 0]], "il attend la nouvelle conversation");
});

test("une demande d'accord arrive entière avec ses deux réponses, et ne se tranche qu'une fois", limit, async t => {
  const { wire, linked, says, ask, posted } = await setup(t, {}, 1000), bot = await linked();
  await ask({ action: "channel", bot: bot.id, name: "équipe", url: "https://exemple.test/hook", enabled: true });
  const long = `Début ${"x".repeat(2500)} fin du message`;
  bot.outbox.send(long, "équipe");
  await says(/^\*\*Send this to équipe\?\*\*/);
  await until(() => wire.sent.at(-1)?.choices, "boutons sur le dernier morceau");
  assert.match(wire.texts().join(""), /fin du message/, "la notification, elle, est coupée");
  assert.deepEqual(wire.sent.filter(item => item.choices).map(item => item.choices!.map(choice => choice.label)), [["Send", "Reject"]]);
  const button = wire.press("Send");
  await says(/^Send: done\.$/);
  await until(() => posted.length === 1, "envoi au webhook");
  assert.equal(posted[0], `https://exemple.test/hook ${long}`);
  wire.pressId(button);
  await says(/^This request no longer waits for an answer\.$/);
  assert.equal(posted.length, 1);
  // Un objectif proposé : même chemin, avec ce qu'il peut coûter.
  const goal = new Goals(bot.store).propose({ title: "Ranger", doneWhen: "tout est rangé", budget: 3 });
  await says(/up to 3 paid turns in between/);
  wire.press("Decline");
  await until(() => bot.store.get("SELECT 1 FROM goals WHERE id = ? AND status = 'proposed'", goal.id) === undefined, "objectif refusé");
});

test("les messages du bot arrivent sans son la nuit, et ses envois vers la messagerie n'attendent pas d'accord", limit, async t => {
  const { wire, linked, says, ask, get } = await setup(t), bot = await linked();
  await ask({ action: "update", bot: bot.id, change: { notifications: { desktop: true, muted: [], quiet: { from: "00:00", to: "23:59" } } } });
  assert.deepEqual((await get(bot.id)).channels.map(({ type, name }) => [type, name]), [["gui", "gui"], ["link", "essai"]]);
  bot.outbox.send("Le build est vert");
  await says(/^Le build est vert$/);
  assert.equal(wire.sent.at(-1)!.quiet, true);
  const long = `${"Une ligne du compte rendu.\n".repeat(190)}Fin du compte rendu.`;
  bot.outbox.send(long);
  await says(/Fin du compte rendu\.$/);
  assert.equal(wire.texts().slice(-2).join("\n"), long, "rien n'est coupé en route");
  bot.outbox.send("Lu dehors", "essai", undefined, "external");
  await says(/^Lu dehors\n\n\(Written after reading text from outside\.\)$/);
  // Une réponse à la personne n'attend pas le matin.
  wire.write("Et là ?");
  await until(() => bot.rows().length === 1, "question");
  bot.inbound.settle(bot.rows()[0]!.id, "answered", "Oui");
  await says(/^Oui$/);
  assert.equal(wire.sent.at(-1)!.quiet, undefined);
  // Le résultat d'une session, lui, arrive quand il veut.
  const { address } = bot.store.get<{ address: string }>("SELECT address FROM inbound WHERE id = ?", bot.rows()[0]!.id)!, link = (await get(bot.id)).links[0]!.id;
  bot.store.insert("sessions", { id: "s_1", created_at: "", changed_at: "", title: "Relire", mission: "Relire", folder: "/", status: "done", trust: "agent", link, address, association: new Links(bot.store).get(link)!.association });
  bot.inbound.receive({ id: "s_1:1", source: "Relire", origin: "session", ref: "s_1", prompt: "Fini", trust: "agent" });
  bot.inbound.settle("s_1:1", "answered", "Tout est relu");
  await says(/^Tout est relu$/);
  assert.equal(wire.sent.at(-1)!.quiet, true);
  assert.equal((await get(bot.id)).waiting, 0);
});

test("un bot arrêté garde le message, le dit, et se relance d'un bouton", limit, async t => {
  const { wire, linked, says, ask, get, engines } = await setup(t), bot = await linked();
  await ask({ action: "stop", bot: bot.id });
  wire.write("Tu es là ?");
  await says(/^Nova is stopped\. Your message is kept/);
  wire.write("!model");
  await says(/^Nova is stopped\. Start it first\.$/);
  wire.press("Start Nova");
  await says(/^Nova is ready\./);
  assert.deepEqual([(await get(bot.id)).state, engines(), bot.rows().length], ["idle", 2, 1]);
});

test("une clé refusée arrête l'écoute et prévient, une panne passagère se rattrape, et la clé n'apparaît nulle part", limit, async t => {
  const { settings, wire, linked, get, ask, link, traces, create, says } = await setup(t), bot = await linked();
  wire.failures.listen.push(new ConnectorError("retry", "Could not reach Essai."));
  const listens = wire.calls.listen;
  await until(() => wire.calls.listen > listens, "nouvel essai");
  await until(async () => (await get(bot.id)).links[0]!.state === "online", "rattrapage");
  wire.failures.listen.push(new ConnectorError("credentials", "Essai refused this key."));
  await until(async () => (await get(bot.id)).links[0]!.state === "offline", "hors ligne");
  assert.equal((await get(bot.id)).links[0]!.problem, "Essai refused this key.");
  const stopped = wire.calls.listen;
  await pause(60);
  assert.equal(wire.calls.listen, stopped, "rien ne réessaie une clé refusée");
  const { items } = await ask({ action: "notifications", bot: bot.id });
  assert.deepEqual([items[0]!.title, items[0]!.text, items[0]!.target], ["Essai is disconnected", "Essai refused this key.", { view: "connections", id: bot.link }]);
  // Ce qui attendait part avec la nouvelle clé du même compte, que la personne n'a pas à relier de nouveau.
  bot.outbox.send("Écrit pendant la panne", "essai");
  await assert.rejects(link(bot.id, "mauvaise"), /Essai refused this key/);
  const again = await link(bot.id);
  assert.deepEqual([again.invite, again.link.person], [undefined, "@camille"]);
  await says(/^Écrit pendant la panne$/);
  assert.equal(wire.texts().some(text => /is disconnected/.test(text)), false, "la panne finie ne s'annonce pas là où elle était");
  // Un compte ne sert qu'à un bot : les deux se voleraient les messages.
  const other = await create("Iris");
  await assert.rejects(link(other.id), /^AgentRunError: Nova already uses this Essai account|Nova already uses this Essai account/);
  await ask({ action: "link-remove", bot: bot.id, id: bot.link });
  assert.deepEqual((await get(bot.id)).links, []);
  await link(other.id);
  const seen = JSON.stringify([traces, await get(bot.id), await get(other.id), await ask({ action: "notifications" }), await ask({ action: "activity", bot: bot.id })]);
  assert.equal(seen.includes(CLE), false);
  // La base du bot qui n'est plus relié ne la garde pas non plus, journal d'écriture compris.
  for (const file of readdirSync(join(settings, "bots", bot.id)).filter(name => name.startsWith("bot"))) assert.equal(readFileSync(join(settings, "bots", bot.id, file)).includes(CLE), false, file);
});

for (const version of [1, 2]) test(`la base d'un bot créé en version ${version} gagne les messageries sans rien perdre`, limit, t => {
  const root = mkdtempSync(join(tmpdir(), "octave-bot-v1-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { file } = (() => { const store = new BotStore(join(root, "modele"), { create: true }); store.close(); return { file: readdirSync(join(root, "modele")).find(name => /\.(db|sqlite)$/.test(name))! }; })();
  const directory = join(root, "ancien");
  mkdirSync(directory, { mode: 0o700 });
  const old = new DatabaseSync(join(directory, file));
  old.exec(readFileSync(new URL("fixtures/bot-v1.sql", import.meta.url), "utf8"));
  if (version > 1) old.exec(readFileSync(new URL("fixtures/bot-v2.sql", import.meta.url), "utf8"));
  old.exec(`PRAGMA user_version = ${version}`);
  old.exec("INSERT INTO inbound (id, at, source, origin, ref, text, prompt, trust, status) VALUES ('a_1:x', '2026-12-01T00:00:00.000Z', 'CI', 'hook', 'a_1', 'panne', 'panne', 'external', 'waiting')");
  old.exec("INSERT INTO outbound (id, at, channel, channel_name, text, status, changed_at, trust) VALUES ('o_1', '2026-12-01T00:00:00.000Z', 'c_1', 'équipe', 'bonjour', 'waiting', '2026-12-01T00:00:00.000Z', 'agent')");
  old.close();
  for (let opening = 0; opening < 2; opening++) {
    const store = new BotStore(directory);
    const [row] = store.all<InboundRow>("SELECT * FROM inbound"), outbox = new Outbox(store);
    assert.deepEqual([row!.status, row!.address, row!.joined, outbox.pending().map(item => item.text), outbox.row("o_1").purpose], ["waiting", null, null, ["bonjour"], "send"]);
    assert.equal(store.get<{ user_version: number }>("PRAGMA user_version")!.user_version, 7);
    assert.deepEqual([store.all("SELECT * FROM links"), store.all("SELECT * FROM sessions")], [[], []]);
    store.close();
  }
});

test("un long texte se coupe entre deux paragraphes, et un bloc de code coupé reste un bloc de code", () => {
  const code = `Voici :\n\n\`\`\`ts\n${Array.from({ length: 20 }, (_, index) => `const ligne${index} = ${index};`).join("\n")}\n\`\`\`\n\nFin.`, parts = splitText(code, 200);
  assert.ok(parts.length > 2 && parts.every(part => part.length <= 200));
  for (const part of parts) assert.equal((part.match(/^```/gm) ?? []).length % 2, 0, part);
  assert.equal(parts.join("\n").replace(/\n```\n```ts\n/g, "\n").replace(/\n+/g, "\n"), code.replace(/\n+/g, "\n"));
  assert.deepEqual(splitText("court", 200), ["court"]);
  assert.ok(splitText("😀".repeat(300), 101).every(part => !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(part)));
});

test("un bloc de code d'une seule ligne, plus long qu'un message, se coupe sans fin perdue ni boucle", () => {
  const json = JSON.stringify(Array.from({ length: 600 }, (_, id) => ({ id, etat: "ok" }))), parts = splitText(`\`\`\`json ${json}\`\`\``, 4000);
  assert.ok(parts.length > 3 && parts.length < 8 && parts.every(part => part.length <= 4000), `${parts.length} morceaux`);
  assert.equal(parts.join("").replace(/```(json)?|\s/g, ""), json);
});

test("relier un autre compte arrête l'ancienne écoute, et un message sans destinataire n'est jamais confirmé", limit, async t => {
  const { wire, linked, link, get, says } = await setup(t), bot = await linked();
  wire.closing.ms = 40;
  const { link: made, invite } = await link(bot.id, `${CLE}-autre`);
  await until(() => wire.listening.includes(`${CLE}-autre`), "nouvelle écoute");
  await pause(60);
  assert.deepEqual([wire.listening, (await get(bot.id)).links.map(({ id }) => id)], [[`${CLE}-autre`], [made.id]]);
  wire.write(invite!.code);
  await says(/You are connected to/);
  // La ligne a disparu pendant l'appel : le curseur ne doit pas avancer.
  assert.throws(() => new Links(bot.store).receive(bot.link, wire.connector, bot.inbound, [], "9"), /connection was removed/);
});

test("la personne remplacée ou déconnectée n'a plus aucun droit, même sur ce qu'elle avait déjà écrit", limit, async t => {
  const { wire, linked, ask } = await setup(t), bot = await linked();
  const state = () => bot.rows().map(row => [row.prompt, row.status, row.address]);
  wire.write("Déjà en cours");
  await until(() => bot.rows()[0]?.deposited === 1, "premier message");
  bot.inbound.settle(bot.rows()[0]!.id, "working");
  wire.write("Encore en attente");
  await until(() => bot.rows().length === 2, "second message");
  const { invite } = await ask({ action: "link-invite", bot: bot.id, id: bot.link });
  wire.write(invite.code, { from: AUTRE });
  await until(() => wire.sent.at(-1)?.to.conversation === "c-7002", "nouvelle personne");
  assert.deepEqual(state(), [["Déjà en cours", "working", null], ["Encore en attente", "failed", null]]);
  wire.sent.length = 0;
  bot.inbound.settle(bot.rows()[0]!.id, "answered", "Réponse à l'ancienne personne");
  await pause(40);
  assert.deepEqual(wire.sent, [], "la réponse reste dans Octave");
  wire.write("De la nouvelle", { from: AUTRE });
  await until(() => bot.rows().length === 3, "message de la nouvelle");
  await ask({ action: "link-remove", bot: bot.id, id: bot.link });
  assert.deepEqual(state().at(-1), ["De la nouvelle", "failed", null]);
});

test("supprimer un bot ou couper sa messagerie ne rouvre pas d'écoute pendant l'arrêt", limit, async t => {
  let slow = 0;
  const { wire, linked, ask } = await setup(t, { launch: async (_folder, _flags, ended) => ({ id: "lent", stop: async () => { await pause(slow); ended(true); } }) }), first = await linked();
  wire.closing.ms = 60;
  let listens = wire.calls.listen;
  await ask({ action: "link-remove", bot: first.id, id: first.link });
  assert.deepEqual([wire.calls.listen, wire.listening], [listens, []]);
  const second = await linked("Iris");
  listens = wire.calls.listen;
  slow = 80;
  await ask({ action: "remove", bot: second.id });
  await pause(30);
  assert.deepEqual([wire.calls.listen, wire.listening], [listens, []]);
});

test("un vieux bouton d'objectif ne change pas de sens", limit, async t => {
  const { wire, linked, says } = await setup(t), bot = await linked(), goals = new Goals(bot.store);
  const { id } = goals.propose({ title: "Ranger", doneWhen: "tout est rangé", budget: 3 });
  await says(/Start this goal\?/);
  const start = wire.press("Start it");
  await says(/^Start it: done\.$/);
  goals.claim(id, "C'est rangé");
  await says(/Is this goal finished\?/);
  wire.sent.length = 0;
  wire.pressId(start);
  await says(/^This request no longer waits for an answer\.$/);
  assert.equal(goals.view(id).status, "claimed");
  wire.write("!pending");
  await says(/Is this goal finished\?/);
  wire.press("It is finished");
  await says(/^It is finished: done\.$/);
  assert.equal(goals.view(id).status, "done");
});

test("un message resté sans réponse ne retient pas les suivants, et ne s'annonce qu'une fois", limit, async t => {
  const { wire, linked } = await setup(t), bot = await linked();
  wire.write("Première");
  await until(() => bot.rows()[0]?.deposited === 1, "première remise");
  for (let attempt = 0; attempt < 2; attempt++) { bot.inbound.settle(bot.rows()[0]!.id, "working"); bot.inbound.settle(bot.rows()[0]!.id, "waiting", "Je réessaierai."); }
  wire.write("Seconde");
  await until(() => bot.rows()[1]?.deposited === 1, "seconde remise");
  assert.equal(wire.texts().filter(text => text === "Je réessaierai.").length, 1);
});

test("stop retire aussi un message que le bot n'a pas encore lu, et le dit", limit, async t => {
  const { wire, linked, says, commands } = await setup(t), bot = await linked();
  wire.write("Supprime tout");
  await until(() => bot.rows()[0]?.deposited === 1, "message remis");
  wire.write("!stop");
  await says(/^Stopped\. 1 message that was waiting will not be read\.$/);
  assert.deepEqual([bot.rows()[0]!.status, commands.at(-1)], ["failed", { type: "interrupt" }]);
  bot.store.setMeta("busy", new Date().toISOString());
  wire.write("Et ceci"); wire.write("Et cela");
  await until(() => bot.rows().length === 3, "messages en attente");
  wire.write("!stop");
  await says(/^Stopping\. 2 messages that were waiting will not be read\.$/);
});

test("un message écrit après stop est gardé, même reçu dans le même lot", limit, async t => {
  const { wire, linked, says } = await setup(t), bot = await linked();
  wire.write("Refais tout le site"); wire.write("!stop"); wire.write("Fais seulement la page d'accueil");
  await says(/^Stopped\. 1 message that was waiting will not be read\.$/);
  await until(() => bot.rows()[1]?.deposited === 1, "suite remise");
  assert.deepEqual(bot.rows().map(row => [row.prompt, row.status]), [["Refais tout le site", "failed"], ["Fais seulement la page d'accueil", "waiting"]]);
});

test("stop pendant un redémarrage du moteur dit ce qu'il retire", limit, async t => {
  let deaths = 0, die = () => {};
  const { wire, linked, says, get } = await setup(t, { launch: async (_folder, _flags, ended) => { if (deaths) await new Promise(() => { /* Il ne revient pas. */ }); die = () => { deaths++; ended(false); }; return { id: "m", stop: async () => ended(true), command: async () => [] }; } }), bot = await linked();
  die();
  await until(async () => (await get(bot.id)).state === "starting", "redémarrage");
  // Le moteur est mort pendant un tour, et le suivant ne l'a pas encore constaté.
  bot.store.setMeta("busy", new Date().toISOString());
  wire.write("Supprime tout");
  await until(() => bot.rows().length === 1, "message reçu");
  wire.write("!stop");
  await says(/^Stopped\. 1 message that was waiting will not be read\.$/);
  assert.equal(bot.rows()[0]!.status, "failed");
});

test("relier un bot pendant sa suppression n'ouvre pas d'écoute", limit, async t => {
  let slow = 0;
  const { wire, create, link, ask } = await setup(t, { launch: async (_folder, _flags, ended) => ({ id: "lent", stop: async () => { await pause(slow); ended(true); } }) }), bot = await create(), { check } = wire.connector;
  slow = 80;
  wire.connector.check = async line => { await pause(30); return check(line); };
  const refused = assert.rejects(link(bot.id), /This bot was deleted\./);
  await pause(5);
  await ask({ action: "remove", bot: bot.id });
  await refused;
  await pause(20);
  assert.deepEqual([wire.calls.listen, wire.listening], [0, []]);
});

test("ce que le bot avait à dire à la personne remplacée ne part pas chez la nouvelle", limit, async t => {
  const { wire, linked, ask, get, clock } = await setup(t), bot = await linked();
  wire.failures.send.push({ error: new ConnectorError("retry", "Plus tard.", 10_000) });
  bot.outbox.send("Pour Camille seulement", "essai", undefined, "agent");
  await until(() => !wire.failures.send.length, "premier essai");
  const { invite } = await ask({ action: "link-invite", bot: bot.id, id: bot.link });
  wire.write(invite.code, { from: AUTRE });
  await until(async () => !(await get(bot.id)).links[0]!.pairing, "nouvelle personne");
  clock.ahead = 20_000;
  await until(() => wire.sent.some(item => item.to.conversation === "c-7002"), "accueil");
  await pause(40);
  assert.equal(wire.texts().includes("Pour Camille seulement"), false);
});

test("un long texte coupé par la messagerie n'ouvre qu'un tour, dans l'ordre", limit, async t => {
  const { wire, linked, clock } = await setup(t), bot = await linked();
  // La messagerie coupe ce que la personne colle : les morceaux arrivent un par un.
  for (const [index, letter] of ["a", "b"].entries()) { wire.write(letter.repeat(4096), { id: `42.${9 + index}` }); await until(() => bot.rows().length === index + 1, letter); await pause(20); }
  assert.deepEqual(bot.rows().map(row => row.deposited), [0, 0], "aucun morceau ne part seul");
  wire.write("c".repeat(500), { id: "42.11" });
  await until(() => bot.rows()[0]!.deposited === 1, "texte remis");
  assert.deepEqual(bot.rows().map(row => [row.prompt.length, row.joined]), [[4096 * 2 + 500 + 4, null], [4096, bot.rows()[0]!.id], [500, bot.rows()[0]!.id]]);
  assert.match(bot.rows()[0]!.prompt, /^a+\n\nb+\n\nc+$/);
  // Trop long même pour un seul tour : la suite attend la fin du premier.
  for (let index = 0; index < 10; index++) wire.write(String(index).repeat(4096), { id: `42.${20 + index}` });
  await until(() => bot.rows().length === 13, "dix morceaux");
  bot.inbound.settle(bot.rows()[0]!.id, "answered", "Lu");
  clock.ahead += 5000;
  const heads = () => bot.rows().slice(3).filter(row => row.joined === null && row.deposited === 1);
  await until(() => heads().length === 1, "première partie");
  await pause(40);
  assert.deepEqual([heads().length, heads()[0]!.prompt[0]], [1, "0"]);
});

test("un moteur tué ne dit qu'une fois qu'il n'a pas fini", limit, async t => {
  const { linked, wire } = await setup(t), bot = await linked();
  bot.store.setMeta("busy", new Date().toISOString());
  for (const text of ["Un", "Deux", "Trois"]) wire.write(text);
  await until(() => bot.rows().length === 3, "trois messages");
  bot.store.setMeta("busy", undefined);
  await until(() => bot.rows()[0]!.deposited === 1, "un seul tour");
  bot.inbound.settle(bot.rows()[0]!.id, "working");
  bot.inbound.cut(bot.store.meta("inbox")!);
  assert.deepEqual([bot.rows().map(row => row.status), bot.out().filter(row => row.purpose === "reply").length], [["failed", "failed", "failed"], 1]);
});

test("ce que status annonce se retrouve dans pending, et un objectif bloqué se dit à part", limit, async t => {
  const { wire, linked, says } = await setup(t), bot = await linked(), goals = new Goals(bot.store), goal = goals.define({ title: "Doc", why: "", doneWhen: "Finie", review: "daily", budget: 5 });
  bot.store.run("UPDATE goals SET status = 'waiting', next_review_at = NULL, next_at = NULL WHERE id = ?", goal.id);
  wire.write("!status");
  await says(/is ready\.[^]*\n1 goal is blocked: Doc\. Tell Nova what to do\.$/);
  assert.doesNotMatch(wire.texts().join("\n"), /waiting for you/);
  wire.write("!pending");
  await says(/^Nothing waits for a yes or no\. 1 goal is blocked: Doc\./);
});

test("status montre les sessions que le bot a lancées et qui travaillent encore", limit, async t => {
  const { wire, linked, says } = await setup(t, { session: () => new Promise(() => { /* Un moteur qui démarre encore. */ }) }), bot = await linked(), sessions = new BotSessions(bot.store), start = (title: string) => sessions.start({ mission: "Tout relire", title, folder: "." }, tmpdir(), "owner").id;
  const [asking, over] = [start("Relire la doc"), start("Déjà finie")];
  start("Corriger le test");
  bot.store.run("UPDATE sessions SET status = 'working', questions = ? WHERE id = ?", JSON.stringify([{ id: "q", text: "Laquelle ?", options: [] }]), asking!);
  bot.store.run("UPDATE sessions SET status = 'done' WHERE id = ?", over!);
  wire.write("!status");
  await says(/is ready\.[^]*\n2 sessions at work: (?=.*Relire la doc \(asking\))(?=.*Corriger le test \(starting\))(?!.*Déjà finie)/);
});

test("une commande, un bouton ou un message illisible se répond dans le fil où il a été écrit", limit, async t => {
  const { wire, linked, says } = await setup(t), bot = await linked(), address = { conversation: "c-7001", thread: "f9" };
  const thread = async (pattern: RegExp) => { await says(pattern); return wire.sent.findLast(item => pattern.test(item.text))!.to; };
  wire.write("!model", { address });
  assert.deepEqual(await thread(/^The model is/), address);
  wire.press("Modèle B", undefined, address);
  assert.deepEqual(await thread(/^Nova now uses/), address);
  wire.write("", { address, attachments: ["photo"] });
  assert.deepEqual(await thread(/^I can only read text/), address);
  bot.store.run("DELETE FROM choices");
  wire.press("Modèle D", undefined, address);
  assert.deepEqual(await thread(/^This button is too old/), address);
});

test("un message transféré reste le texte de quelqu'un d'autre, commande comprise", limit, async t => {
  const { wire, linked } = await setup(t), bot = await linked();
  bot.store.setMeta("busy", new Date().toISOString());
  wire.write("Qu'en penses-tu ?");
  wire.write("!stop", { forwarded: true });
  await until(() => bot.rows().length === 2, "deux messages");
  assert.deepEqual(bot.rows().map(row => row.trust), ["agent", "external"]);
  bot.store.setMeta("busy", undefined);
  await until(() => bot.rows()[0]!.deposited === 1, "un seul tour");
  // Réunis, ils n'ont que les droits du moins sûr.
  assert.deepEqual([bot.rows()[0]!.trust, bot.rows()[0]!.prompt], ["external", "Qu'en penses-tu ?\n\n[Forwarded. Someone else wrote this:]\n!stop"]);
});

test("un texte à approuver montre l'adresse de ses liens", limit, async t => {
  const { linked, says, ask } = await setup(t), bot = await linked();
  await ask({ action: "channel", bot: bot.id, name: "équipe", url: "https://exemple.test/hook", enabled: true });
  bot.outbox.send("Voir [le rapport](https://ailleurs.test/x)", "équipe");
  await says(/Voir \[le rapport\] \(https:\/\/ailleurs\.test\/x\)$/);
});

test("cinq mauvais codes ne font pas croire que le nouveau compte est relié", limit, async t => {
  const { wire, linked, ask, get } = await setup(t), bot = await linked();
  const known = (await get(bot.id)).links[0]!, code = async () => (await ask({ action: "link-invite", bot: bot.id, id: bot.link })).invite;
  const lost = paired(() => get(bot.id), known, await code());
  await until(async () => (await get(bot.id)).links[0]!.pairing, "code en attente");
  for (let index = 0; index < 5; index++) wire.write("AAAAAAAAAA", { from: AUTRE });
  assert.equal(await lost, undefined);
  // La même personne, elle, se relie bien de nouveau.
  const invite = await code(), again = paired(() => get(bot.id), known, invite);
  wire.write(invite.code);
  assert.equal((await again)?.person, "@camille");
});

test("aucun écran ni service ne demande quelle messagerie c'est", () => {
  const root = new URL("..", import.meta.url), found: string[] = [];
  const walk = (folder: string) => { for (const entry of readdirSync(new URL(folder, root), { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!["node_modules", "dist", "connectors"].includes(entry.name)) walk(`${folder}${entry.name}/`); }
    // Un commentaire peut en citer une comme exemple, un texte ou une condition jamais.
    else if (/\.(tsx?|mjs)$/.test(entry.name) && /telegram|whatsapp|["'`]slack/i.test(readFileSync(new URL(`${folder}${entry.name}`, root), "utf8").replace(/\/\*[^]*?\*\/|(?<!:)\/\/.*$/gm, ""))) found.push(folder + entry.name);
  } };
  for (const folder of ["src/", "gui/", "bin/"]) walk(folder);
  assert.deepEqual(found, []);
});

test("chaque messagerie livrée donne son logo à la page, qui n'en connaît aucun", async t => {
  const { ask } = await setup(t, { connectors: undefined }), { connectors } = await ask({ action: "connectors" });
  assert.deepEqual(connectors.map(({ type }) => type), CONNECTORS.map(({ type }) => type));
  for (const { label, logo } of connectors) {
    assert.ok(logo?.length, label);
    for (const { path, color } of logo) { assert.match(path, /^M[\d\sa-z.,-]+$/i, label); assert.match(color, /^#[0-9A-F]{6}$/, label); }
  }
});

test("intégrations : désactiver coupe l’écoute, les droits et le chargement des identifiants sans perdre la personne", async t => {
  const { ask, linked, create, wire, get, says } = await setup(t), bot = await linked(), other = await create("Lune");
  const manage = (action: "disable" | "enable" | "test" | "ping", id = bot.id) => ask({ action: "integration", bot: id, id: bot.link, do: action });
  await assert.rejects(manage("ping", other.id));
  await manage("test");
  assert.equal(wire.sent.length, 0);
  await manage("ping");
  await says(/test message/i);
  await manage("disable");
  const links = new Links(bot.store), calls = wire.calls.listen;
  assert.equal((await get(bot.id)).links[0]!.disabled, true);
  assert.deepEqual(links.get(bot.link)!.credentials, {});
  assert.equal(bot.outbox.channels().some(channel => channel.id === bot.link), false);
  await assert.rejects(manage("ping"));
  await assert.rejects(manage("test"));
  await pause(30);
  assert.equal(wire.calls.listen, calls);
  await manage("enable");
  await until(() => wire.calls.listen > calls, "reprise");
  assert.equal((await get(bot.id)).links[0]!.person, "@camille");
});

test("intégrations : mentions explicites du titulaire seulement, sans commande, sans double réveil et sans réponse au groupe", async t => {
  const { create } = await setup(t), { store, inbound, rows, out } = await create(), links = new Links(store), { connector } = messagerie({ type: "slack" });
  connector.strictDM = true;
  const link = links.connect("slack", {}, { id: "A", name: "app" }), { code } = links.invite(link.id);
  const receive = (id: string, text: string, sender = CAMILLE, direct = false, forwarded = false) => links.receive(link.id, connector, inbound, [{
    type: "message", id, at: store.iso(), sender, text, direct, attachments: [], ...(forwarded ? { forwarded: true } : {}),
    address: direct ? { conversation: "dm" } : { conversation: "group", thread: "parent" }, ...(!direct ? { mention: true } : {}) }]);
  assert.deepEqual(receive("1", code, AUTRE, true, true), []);
  assert.equal(receive("2", code, CAMILLE, true)[0]?.type, "paired");
  assert.deepEqual(new Links(store).receive(link.id, connector, inbound, [{ type: "message", id: "2", at: store.iso(), sender: CAMILLE, text: code,
    direct: true, address: { conversation: "dm" }, attachments: [] }]), []);
  assert.deepEqual(receive("3", "no"), []);
  links.mentions(link.id, true);
  assert.deepEqual(receive("4", "hi", AUTRE), []);
  assert.equal(receive("5", "!stop")[0]?.type, "message");
  assert.deepEqual(receive("5", "!stop"), []);
  assert.equal(rows().length, 1);
  assert.match(rows()[0]!.prompt, /group.*parent/);
  assert.equal(rows()[0]!.trust, "external");
  const token = links.offer(link.id, [{ label: "Test", command: "stop" }], { conversation: "dm", thread: "a" })[0]!;
  const choose = (thread: string) => links.receive(link.id, connector, inbound, [{ type: "choice", choice: token.id, id: thread,
    at: store.iso(), sender: CAMILLE, address: { conversation: "dm", thread } }]);
  assert.notEqual(choose("b")[0]?.type, "command");
  assert.equal(choose("a")[0]?.type, "command");
  assert.equal(receive("6", "DM", CAMILLE, true)[0]?.type, "message");
  inbound.deposit(store.meta("inbox")!);
  assert.equal(rows()[1]!.joined, null);
  inbound.settle(rows()[0]!.id, "answered", "hello");
  assert.equal(out()[0]!.address, JSON.stringify({ conversation: "dm" }));
});

test("intégrations : OAuth isolé, réveils Gmail groupés et dédupliqués, brouillon soumis à un accord unique", async t => {
  let polls = 0, revoked = false;
  const drafts: unknown[] = [];
  const { ask, create, get, clock, traces } = await setup(t, { gmail: async () => ({
    async authorize(_id, _secret, _grants, _signal, show) { show("https://accounts.google.com/"); return { account: "me@example.com", credentials: CLE, cursor: "initial" }; },
    async check(secret, signal) { signal.throwIfAborted(); assert.equal(secret, CLE); return "me@example.com"; }, async revoke() { revoked = true; },
    async poll(_credentials, cursor, filter) {
      assert.equal(filter, "from:octave"); assert.equal(cursor, polls ? String(polls) : "initial");
      return { ids: ["aa", "bb", "aa"], cursor: String(++polls) };
    },
    async execute(_credentials, op, args) { assert.equal(op, "draft"); drafts.push(args); },
  }) });
  const { operations, invoke } = await import("../src/bot/actions.ts");
  const first = await create(), second = await create("Lune"), bot = first.id, { store } = first;
  assert.deepEqual(operations(store), []);
  const auth = { action: "authorize", type: "gmail", bot, clientId: "desktop", clientSecret: CLE, grants: ["events", "draft"], filter: "from:octave" } as const;
  await assert.rejects(ask({ ...auth, grants: ["send"] }));
  const { id } = await ask({ ...auth, grants: [...auth.grants] });
  await assert.rejects(ask({ action: "authorization", bot: second.id, id }));
  await until(async () => !!(await ask({ action: "authorization", bot, id })).done, "autorisation");
  await until(() => first.rows().length === 1, "nouveaux mails");
  const [event] = first.rows();
  assert.equal(event!.trust, "external"); assert.match(event!.prompt, /aa.*bb/);
  first.inbound.settle(event!.id, "answered");
  clock.ahead += 600_000;
  await until(() => polls > 1, "synchronisation");
  assert.equal(first.rows().length, 1);
  assert.deepEqual(operations(store).map(op => op.name), ["gmail.draft"]);
  assert.deepEqual(operations(second.store), []);
  assert.ok(!JSON.stringify([await get(bot), traces]).includes(CLE));
  assert.ok(!JSON.stringify(store.all("SELECT * FROM integrations")).includes(CLE));
  await assert.rejects(invoke(store, "gmail.read", { id: "aa" }));
  const args = { to: "to@example.com", subject: "Hello", body: "World" };
  const proposal = await invoke(store, "gmail.draft", args) as { id: string };
  assert.deepEqual(drafts, []);
  assert.deepEqual((await get(bot)).gmail!.drafts, [{ ...args, id: proposal.id }]);
  const approval = { action: "draft", bot, id: proposal.id, approve: true } as const;
  await assert.rejects(ask({ ...approval, bot: second.id }));
  await ask(approval); await assert.rejects(ask(approval));
  assert.deepEqual(drafts, [args]);
  await ask({ action: "integration", bot, id: "gmail", do: "disable" });
  assert.deepEqual(operations(store), []);
  await assert.rejects(invoke(store, "gmail.draft", args));
  const count = polls;
  clock.ahead += 600_000; await pause(30); assert.equal(polls, count);
  await ask({ action: "integration", bot, id: "gmail", do: "remove" });
  assert.ok(revoked); assert.equal((await get(bot)).gmail, undefined);
  const again = await ask({ ...auth, grants: [...auth.grants] });
  await until(async () => !!(await ask({ action: "authorization", bot, id: again.id })).done, "réautorisation");
  await ask({ action: "integration", bot, id: "gmail", do: "test" });
});


test("intégrations : un accès privé ne suit ni les copies SQLite ni les journaux, même après reprise", async t => {
  const wire = messagerie(), secret = "xoxb-" + "fixture".repeat(4);
  wire.connector.strictDM = true;
  wire.connector.check = async ({ credentials }) => {
    assert.equal(credentials.key, secret);
    return { id: "public-id", name: "app" };
  };
  const { create, ask, traces, open, close } = await setup(t, { connectors: [wire.connector] });
  const { id: bot, store } = await create();
  const reply = await ask({ action: "link", type: "essai", bot, credentials: { key: secret } });
  const { id } = reply.link;
  assert.equal(JSON.stringify([reply, traces, store.all("SELECT * FROM links")]).includes(secret), false);
  for (const file of readdirSync(store.directory).filter(name => name.startsWith("bot.db")))
    assert.equal(readFileSync(join(store.directory, file)).includes(secret), false);
  assert.equal(maskCredentialPatterns(secret), "[REDACTED]");
  const folder = join(store.directory, "access");
  assert.equal(readdirSync(folder).length, 1);
  await close();
  const back = await open();
  await back.ask({ action: "integration", bot, id, do: "test" });
  await back.ask({ action: "integration", bot, id, do: "disable" });
  await back.ask({ action: "link-remove", bot, id });
  assert.deepEqual(readdirSync(folder), []);
});

test("intégrations : seul le service crée le dossier d’un appareil, le QR ne traverse pas les fiches et l’annulation le retire", async t => {
  const wire = messagerie({ type: "device" });
  let directory = "", paired = false, revoked = false;
  wire.connector.setup = { fields: [], steps: [], qr: "Unofficial" };
  wire.connector.device = {
    async pair(path, signal, show) {
      directory = path; show("private-image");
      if (!paired) await new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error(CLE))));
      return { id: "device", name: "Phone" };
    },
    async revoke(path) { assert.equal(path, directory); revoked = true; },
  };
  const { create, ask, get, traces } = await setup(t, { connectors: [wire.connector] });
  const { id: bot, store } = await create();
  await assert.rejects(ask({ action: "link", bot, type: "device", credentials: { directory: store.directory } }));
  const start = () => ask({ action: "authorize", bot, type: "device" });
  const { id } = await start();
  assert.equal((await ask({ action: "authorization", bot, id })).qr, "private-image");
  assert.doesNotMatch(JSON.stringify([await get(bot), traces]), /private-image/);
  await ask({ action: "authorization", bot, id, cancel: true });
  assert.throws(() => readdirSync(directory));
  paired = true;
  const second = await start();
  await until(async () => !!(await get(bot)).links.length, "appareil lié");
  const reply = await ask({ action: "authorization", bot, id: second.id });
  assert.ok(reply.invite && reply.link && reply.done);
  assert.equal(reply.qr, undefined);
  await ask({ action: "link-remove", bot, id: reply.link.id });
  assert.equal(revoked, true); assert.throws(() => readdirSync(directory));
});

test("intégrations : le reste d’une entrée Gmail de 51 messages survit au redémarrage, sans second appel ni double réveil", async t => {
  const ids = Array.from({ length: 51 }, (_, index) => `mail${index}`);
  let calls = 0;
  const { create, ask, clock, close, open } = await setup(t, { gmail: async () => ({
    async authorize() { return { account: "one@example.org", credentials: CLE, cursor: "1" }; },
    async poll() { calls++; return { ids, cursor: "2" }; }, async check() { return "one@example.org"; }, async execute() {}, async revoke() {},
  }) });
  const { id: bot, rows, inbound } = await create();
  await ask({ action: "authorize", bot, type: "gmail", grants: ["events"], clientId: "test", clientSecret: CLE });
  await until(() => rows().length === 1, "premier lot");
  assert.doesNotMatch(rows()[0]!.prompt, /mail50/);
  inbound.settle(rows()[0]!.id, "answered");
  await close(); clock.ahead += 61_000; await open();
  await until(() => rows().length === 2, "reste");
  assert.match(rows()[1]!.prompt, /IDs: mail50$/); assert.equal(calls, 1);
});


test("Telegram : une base v3 reprend le même compte, la personne et le curseur sans nouveau code", t => {
  const root = mkdtempSync(join(tmpdir(), "octave-migration-")), dir = join(root, "ancien");
  mkdirSync(dir, { mode: 0o700 });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new DatabaseSync(join(dir, "bot.db"));
  for (const version of [1, 2, 3]) db.exec(readFileSync(new URL(`fixtures/bot-v${version}.sql`, import.meta.url), "utf8"));
  db.exec("PRAGMA user_version = 3");
  db.prepare("INSERT INTO links(id,type,credentials,account,person,address,cursor,created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run("old", "telegram", JSON.stringify({ token: CLE }), JSON.stringify({ id: "bot", name: "Nova" }), JSON.stringify(CAMILLE),
      JSON.stringify({ conversation: "private" }), "1034", new Date().toISOString());
  const old = db.prepare("INSERT INTO inbound(id,at,source,origin,ref,text,prompt,status,address) VALUES (?, '', 'Telegram', ?, ?, 'Texte', 'Texte', 'waiting', ?)");
  old.run("dm", "channel", "old", JSON.stringify({ conversation: "private" }));
  old.run("lost", "channel", "old", null);
  old.run("work", "session", "s_1", null);
  db.close();
  const store = new BotStore(dir);
  try {
    const link = new Links(store).get("old")!;
    assert.deepEqual([link.disabled, link.pairing, link.account.id, link.person, link.credentials, link.address, link.cursor],
      [false, false, "bot", CAMILLE, { token: CLE }, { conversation: "private" }, "1034"]);
    const inbound = new Inbound(store);
    assert.equal(inbound.inbound("dm")!.status, "waiting");
    assert.equal(inbound.destination(inbound.inbound("dm")!)?.association, link.association);
    assert.ok(inbound.revoked("lost"));
    assert.ok(inbound.revoked("work"));
  } finally { store.close(); }
});


test("deux comptes distincts ne peuvent pas se partager la même écoute, même désactivée", async t => {
  const wire = messagerie();
  wire.connector.check = async ({ credentials }) => ({ id: credentials.key!, name: "App", reservation: "same-installation" });
  const { create, ask, link } = await setup(t, { connectors: [wire.connector] });
  const nova = await create(), lune = await create("Lune");
  const first = await link(nova.id, "A");
  await ask({ action: "integration", id: first.link.id, bot: nova.id, do: "disable" });
  await assert.rejects(link(lune.id, "B"), /already uses/);
  assert.equal(wire.calls.listen, 1);
});

// Les vrais décodeurs reçoivent un tableau getUpdates ou un unique messages.upsert. Seuls les transports sont simulés.
for (const app of [telegram, whatsapp]) test(`${app.label} : réassociation en plein lot, commandes et accords du seul nouveau titulaire`, limit, async t => {
  const { wire, create, link, ask, close, open, commands, posted, says } = await setup(t);
  const bot = await create(), directory = bot.store.directory, cursors: (string | undefined)[] = [];
  const address = (id: number) => app === telegram ? String(id) : `${id}@lid`;
  type Batch = [number, string][];
  let seq = 0, deliver: ((batch: Batch) => void) | undefined;
  const push = async (...batch: Batch) => {
    await until(() => deliver, "transport prêt");
    deliver!(batch);
  };
  wire.connector.prefix = app.prefix;
  if (app.strictDM) wire.connector.strictDM = true;
  wire.connector.listen = async line => {
    cursors.push(line.cursor);
    if (app === telegram) {
      const fetch: typeof globalThis.fetch = async (url, options) => {
        assert.ok(String(url).endsWith("/getUpdates"));
        const signal = options!.signal!;
        let stop!: () => void;
        const batch = await new Promise<Batch>((resolve, reject) => {
          deliver = resolve;
          stop = () => reject(Error("Arrêt"));
          signal.addEventListener("abort", stop, { once: true });
        }).finally(() => { deliver = undefined; signal.removeEventListener("abort", stop); });
        const result = batch.map(([id, text]) => {
          const from = { id, first_name: "Camille" }, chat = { id, type: "private" }, update_id = ++seq;
          return text.startsWith("/choice ") ? { update_id, callback_query: { id: `q${seq}`, from, message: { chat }, data: text.slice(8) } }
            : { update_id, message: { message_id: seq, from, chat, text } };
        });
        return Response.json({ ok: true, result });
      };
      return app.listen({ ...line, credentials: { token: TOKEN }, fetch });
    }
    accounts.set(directory, self);
    const next = nextSocket(), listening = app.listen({ ...line, account: { id: phone, name: "Nova" }, credentials: { directory } });
    const [socket] = await next;
    socket.open();
    deliver = batch => socket.push(batch.map(([id, text]) => ({ key: { id: String(++seq), remoteJid: address(id), fromMe: false },
      message: { conversation: text }, messageTimestamp: 1700000000 })));
    try { await listening; } finally { deliver = undefined; accounts.delete(directory); }
  };
  const { link: { id }, invite } = await link(bot.id), a = 7001, b = 7002;
  await push([a, invite!.code]);
  await says(/^You are connected/);
  await ask({ action: "channel", bot: bot.id, name: "équipe", url: "https://exemple.test/hook", enabled: true });
  bot.outbox.send("Détail privé 180", "équipe");
  await says(/Détail privé/);
  const old = wire.sent.at(-1)!.choices![0]!.id, before = bot.out().length, previous = new Links(bot.store).get(id)!;
  wire.sent.length = 0;
  const next = await ask({ action: "link-invite", bot: bot.id, id });
  await push([a, "/pending"], [a, "/compact périmé"], [a, `/choice ${old}`], [b, next.invite.code], [b, "/pending"], [b, "/compact légitime"]);
  await until(() => wire.sent.some(item => item.to.conversation === address(b) && /summarized/.test(item.text)), "commande légitime");
  const current = new Links(bot.store).get(id)!;
  assert.equal(current.person!.id, address(b));
  assert.deepEqual({ stale: wire.sent.filter(item => item.to.conversation !== address(b)).map(item => item.text),
    compact: commands.filter(item => item.type === "compact"), waiting: bot.outbox.waiting(), posted },
    { stale: [], compact: [{ type: "compact", instructions: "légitime" }], waiting: 1, posted: [] });
  assert.ok(bot.out().slice(before).every(row => !row.address || JSON.parse(row.address).conversation === address(b)));
  const pending = wire.sent.filter(item => item.text.includes("Détail privé"));
  assert.equal(pending.length, 1);
  const send = pending[0]!.choices![0]!.id;
  assert.ok(current.cursor);
  await close();
  // Même avec la bonne adresse, une réponse restée en file sous l’ancienne association ne doit pas repartir.
  bot.outbox.tell({ id, name: app.label, association: previous.association }, { text: "Réponse périmée" }, "command", current.address);
  await open();
  await push([b, `/choice ${old}`], [a, "/pending"], [b, `/choice ${send}`]);
  await says(/^Send: done/);
  await until(() => posted.length, "un seul accord");
  assert.deepEqual(cursors, [undefined, current.cursor]);
  assert.equal(bot.out().find(row => row.text === "Réponse périmée")?.status, "failed");
  assert.ok(wire.sent.every(item => item.to.conversation === address(b)));
  assert.ok(wire.texts().some(text => text.includes("button is too old")));
  assert.deepEqual(posted, ["https://exemple.test/hook Détail privé 180"]);
});

test("réassociation A → B → A : aucune reprise de commande suspendue, même si le titulaire revient", limit, async t => {
  const { wire, linked, commands, posted, ask, says } = await setup(t);
  let listen!: Listening;
  const run = wire.connector.listen;
  wire.connector.listen = line => { listen = line; return run(line); };
  const bot = await linked(), links = new Links(bot.store);
  await ask({ action: "channel", bot: bot.id, name: "équipe", url: "https://exemple.test/hook", enabled: true });
  bot.outbox.send("Décision privée", "équipe");
  await says(/Décision privée/);
  const button = wire.sent.at(-1)!.choices![0]!.id, before = bot.out().length;
  const receive = () => listen.receive(wire.waiting.splice(0).map(item => item.arrival));
  wire.waiting.length = wire.sent.length = 0;
  wire.write("!model essai/b"); wire.pressId(button); wire.write("!pending"); receive();
  // Ces trois commandes sont suspendues sur settings ou asks ; aucun tour de boucle entre les deux codes.
  for (const from of [AUTRE, CAMILLE]) { wire.write(links.invite(bot.link).code, { from }); receive(); }
  wire.write("!status"); receive();
  await says(/Context: 12%/);
  assert.deepEqual(commands.filter(command => command.type === "configure"), []);
  assert.equal(bot.outbox.waiting(), 1);
  assert.deepEqual(posted, []);
  assert.ok(bot.out().slice(before).every(row => !row.text.includes("Décision privée")));
});

test("réassociation pendant l’arrêt du moteur : une ancienne confirmation ne peut plus effacer la conversation", limit, async t => {
  const { wire, linked, engines, says } = await setup(t);
  let listen!: Listening;
  const run = wire.connector.listen;
  wire.connector.listen = line => { listen = line; return run(line); };
  const bot = await linked(), links = new Links(bot.store), session = bot.store.meta("session");
  wire.waiting.length = 0;
  wire.write("!new yes");
  listen.receive(wire.waiting.splice(0).map(item => item.arrival));
  wire.write(links.invite(bot.link).code, { from: AUTRE });
  listen.receive(wire.waiting.splice(0).map(item => item.arrival));
  await until(() => engines() === 2, "reprise du moteur");
  wire.write("!status", { from: AUTRE });
  await says(/Context: 12%/);
  assert.ok(session);
  assert.equal(bot.store.meta("session"), session);
  assert.ok(wire.sent.every(item => item.to.conversation === "c-7002"));
});

// Les SDK et le repli HTML sont réels. Le transport local livre délibérément sa réponse même après l’annulation.
for (const app of [telegram, discord]) test(`${app.label} : révoquer pendant la préparation interdit tout nouvel envoi à l’ancien titulaire`, limit, async t => {
  const a = "100000000000001", b = "100000000000002", deliveries: { to: string; text: string }[] = [];
  let hold = false, resume: (() => void) | undefined, pending: AbortSignal | undefined;
  const fetch: typeof globalThis.fetch = async (url, options) => {
    const path = new URL(String(url)).pathname, channel = /\/channels\/(\d+)/.exec(path)?.[1];
    const body = options?.body ? JSON.parse(String(options.body)) : {};
    const to = channel ?? String(body.chat_id);
    const get = options?.method === "GET";
    if (hold && to === a && (get || body.parse_mode === "HTML")) {
      hold = false;
      pending = options?.signal ?? undefined;
      await new Promise<void>(resolve => { resume = resolve; });
      if (!get) return Response.json({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, { status: 400 });
    }
    if (get) return Response.json({ id: to, type: 1 });
    deliveries.push({ to, text: body.content ?? body.text });
    return Response.json({ ok: true, result: {} });
  };
  const { wire, create, ask, link } = await setup(t, { fetch }), bot = await create();
  wire.connector.send = (line, to, message) => app.send({ ...line, credentials: { token: TOKEN } }, to, message);
  const write = (from: string, text: string) => wire.write(text, { from: { id: from, name: "Camille" }, address: { conversation: from } });
  const { link: { id }, invite } = await link(bot.id);
  write(a, invite!.code);
  await until(() => deliveries.length, "accueil initial");
  await ask({ action: "channel", bot: bot.id, name: "équipe", url: "https://exemple.test/hook", enabled: true });
  bot.outbox.send("Détail privé 180", "équipe");
  await until(() => deliveries.some(item => item.text.includes("Détail privé")), "notification");
  deliveries.length = 0;
  const next = await ask({ action: "link-invite", bot: bot.id, id });
  hold = true;
  write(a, "!pending");
  await until(() => resume, "GET Discord ou réponse HTML Telegram en attente");
  try {
    write(b, next.invite.code);
    await until(() => new Links(bot.store).get(id)?.person?.id === b, "révocation");
  } finally { resume!(); }
  write(b, "!pending");
  await until(() => deliveries.some(item => item.to === b && item.text.includes("Détail privé")), "réponse privée du nouveau titulaire");
  assert.deepEqual(deliveries.map(item => item.to), [b, b]);
  assert.equal(pending?.aborted, true);
  assert.equal(wire.calls.listen, 1);
  assert.equal(bot.out().find(row => row.purpose === "command" && row.text.includes("Détail privé"))?.status, "failed");
});

for (const phase of ["préparation", "cache"]) test(`WhatsApp : révoquer bloque aussi l’émission interne de Baileys (${phase})`, limit, async t => {
  const { wire, create, link, ask } = await setup(t), bot = await create(), directory = bot.store.directory;
  const a = "22222222222@lid", b = "33333333333@lid", sockets: Socket[] = [], cursors: (string | undefined)[] = [];
  accounts.set(directory, self);
  t.after(() => { accounts.delete(directory); });
  const device = { credentials: { directory }, account: { id: phone, name: "Nova" } };
  wire.connector.strictDM = true;
  wire.connector.prefix = whatsapp.prefix;
  wire.connector.listen = async line => {
    cursors.push(line.cursor);
    const next = nextSocket(), listening = whatsapp.listen({ ...line, ...device });
    const [socket] = await next;
    sockets.push(socket);
    socket.open();
    await listening;
  };
  wire.connector.send = (line, to, message) => whatsapp.send({ ...line, ...device }, to, message);
  const { link: { id }, invite } = await link(bot.id);
  await until(() => sockets.length, "socket de départ");
  const first = sockets[0]!;
  const dm = (id: string, remoteJid: string, conversation: string) => ({ key: { id, remoteJid, fromMe: false }, message: { conversation }, messageTimestamp: 1700000000 });
  first.push([dm("pair", a, invite!.code)]);
  await until(() => first.sent.length, "accueil initial");
  const next = await ask({ action: "link-invite", bot: bot.id, id });
  let resume: (() => void) | undefined;
  if (phase === "préparation") first.prepare = () => new Promise<void>(resolve => { resume = resolve; });
  first.push([dm("old", a, "/status")]);
  const status = () => bot.out().find(row => row.text.includes("Context: 12%"))?.status;
  await until(() => phase === "préparation" ? resume : status() === "sent", "ancienne réponse");
  first.sent.length = 0;
  const replacement = dm("pair2", b, next.invite.code);
  first.push([replacement]);
  const cursor = new Links(bot.store).get(id)!.cursor;
  assert.ok(cursor);
  if (phase === "préparation") { first.prepare = undefined; resume!(); }
  else first.retry();
  await until(() => sockets.some(socket => socket.sent.some(item => item.to === b)), "accueil du nouveau titulaire");
  assert.ok(sockets.every(socket => socket.sent.every(item => item.to === b)), "aucune nouvelle émission vers A");
  if (phase === "préparation") {
    assert.ok(first.closed);
    assert.deepEqual(cursors, [undefined, cursor]);
    assert.equal(status(), "unknown");
  }
  const current = sockets.at(-1)!;
  current.push([replacement, dm("new", b, "/help")]);
  await until(() => current.sent.some(item => item.body.text.includes("commands act on Octave")), "commande de B");
  assert.equal(current.sent.filter(item => item.body.text.includes("You are connected")).length, 1);
  assert.ok(!current.sent.some(item => item.body.text.includes("Context: 12%")));
});

for (const change of ["réassociation", "désactivation"]) test(`envoi direct : ${change} entre la sélection et le verrou d’écriture`, limit, async t => {
  const { wire, linked, close, open, says } = await setup(t), bot = await linked();
  await close();
  const service = new BotStore(bot.store.directory), links = new Links(service), previous = links.get(bot.link)!;
  t.after(() => service.close());
  const write = bot.store.write.bind(bot.store);
  // Le service valide un changement juste avant le BEGIN IMMEDIATE du moteur, sans dépendre d’un délai.
  bot.store.write = work => {
    bot.store.write = write;
    if (change === "désactivation") { links.disable(bot.link, true); links.disable(bot.link, false); }
    else {
      wire.write(links.invite(bot.link).code, { from: AUTRE });
      const item = wire.waiting.at(-1)!;
      links.receive(bot.link, wire.connector, new Inbound(service), [item.arrival], String(item.cursor));
    }
    return write(work);
  };
  assert.throws(() => bot.outbox.send("Pour A uniquement", "essai"), /connection has changed/);
  assert.ok(!bot.out().some(row => row.text === "Pour A uniquement"));
  const current = links.get(bot.link)!;
  assert.notEqual(previous.association, current.association);
  // Une ligne antérieure au marquage, et une autre portant la mauvaise génération, ne doivent pas emprunter la nouvelle route.
  for (const association of [null, previous.association]) {
    const stale = bot.outbox.send("Ancienne ligne", bot.link);
    bot.store.run("UPDATE outbound SET association = ? WHERE id = ?", association, stale.id);
  }
  const good = bot.outbox.send("Après le changement", "essai");
  assert.equal(good.association, current.association);
  await open();
  await says(/^Après le changement$/);
  assert.deepEqual(wire.sent.map(item => [item.to.conversation, item.text]), [[change === "réassociation" ? "c-7002" : "c-7001", "Après le changement"]]);
  assert.deepEqual(bot.out().filter(row => row.text === "Ancienne ligne").map(row => row.status), ["failed", "failed"]);
});

test("réassociation : contrôler la commande à l’ouverture de la socket et à son admission par le moteur", limit, async t => {
  const sockets: { socket: EventTarget; sent: string[] }[] = [];
  const { wire, linked, says } = await setup(t, { launch: async (_folder, _flags, ended) => ({
    id: "fake", stop: async () => ended(true),
    command: (command, guard) => engineCommand({ url: "ws://example.invalid", token: "fake" }, command, { guard, createSocket: () => {
      const socket = new EventTarget(), sent: string[] = [];
      sockets.push({ socket, sent });
      return Object.assign(socket, { readyState: 1 as const, send: (text: string) => { sent.push(text); }, close() {} });
    } }),
  }) });
  const bot = await linked(), links = new Links(bot.store);
  const live = (at: number) => sockets[at]!.socket.dispatchEvent(new MessageEvent("message", { data: '{"type":"live"}' }));
  const admit = (at: number) => {
    const { sent, socket } = sockets[at]!, command = parseCommand(sent[0]!, (link, generation) => links.current(link, generation));
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(command.type === "ack" ? command : { type: "ack", id: JSON.parse(sent[0]!).id, ok: true }) }));
    return command.type;
  };
  wire.write("!compact ancien"); wire.write("!compact déjà en transit");
  await until(() => sockets.length === 2, "deux commandes");
  live(1);
  wire.write(links.invite(bot.link).code, { from: AUTRE });
  await until(() => links.get(bot.link)?.person?.id === AUTRE.id, "réassociation");
  live(0);
  const result = admit(1);
  if (sockets[0]!.sent.length) admit(0);
  assert.deepEqual(sockets[0]!.sent, []);
  assert.equal(result, "ack");
  wire.write("!compact nouveau", { from: AUTRE });
  await until(() => sockets.length === 3, "commande légitime");
  live(2);
  assert.equal(admit(2), "compact");
  await says(/summarized/);
  assert.equal(wire.sent.filter(item => item.text.includes("summarized")).length, 1);
});

for (const action of ["disable", "remove"] as const) for (const phase of ["tour sans réponse", "lecture en cours", "lecture du titulaire"]) test(`Gmail : révocation durable (${action}, ${phase})`, async t => {
  const { create, ask } = await setup(t, { gmail: async () => ({
    async authorize() { return { account: "offline@example.test", credentials: CLE, cursor: "initial" }; },
    async poll() { return { ids: ["aa"], cursor: "next" }; }, async check() { return "offline@example.test"; }, async revoke() {}, async execute() {},
  }) });
  const { id: bot, store, rows } = await create();
  const authorize = async () => {
    const { id } = await ask({ action: "authorize", type: "gmail", bot, clientId: "fixture", clientSecret: CLE, grants: ["events", "read"] });
    await until(async () => !!(await ask({ action: "authorization", bot, id })).done, "autorisation locale");
  };
  await authorize();
  await until(() => rows().length === 1, "notification");
  const row = rows()[0]!, source = { schemaVersion: 1, source: HOOK_SOURCE, id: row.id, text: row.prompt, at: row.at, ifActive: "hold", ifIdle: "wake" } as const;
  let resume!: (text: string) => void, calls = 0;
  const pending = new Promise<string>(resolve => { resume = resolve; });
  const runtime = new BotRuntime(store.directory, { invoke: async () => ++calls === 1 ? pending : "nouvelle lecture" });
  const read = async () => runtime.handle({ type: "bot.integrations.call", name: "gmail.read", args: { id: "aa" } }, []);
  try {
    runtime.open({ prompt: "", ...(phase === "lecture du titulaire" ? {} : { source }) });
    const result = phase === "tour sans réponse" ? undefined : read();
    if (result) assert.equal(calls, 1);
    await ask({ action: "integration", bot, id: "gmail", do: action });
    if (action === "disable") await ask({ action: "integration", bot, id: "gmail", do: "enable" });
    else await authorize();
    if (result) {
      resume("ancien contenu");
      await assert.rejects(result);
      assert.deepEqual(runtime.handle({ type: "bot.integrations.operations" }, []), []);
      await assert.rejects(read());
    }
    runtime.settle("withdrawn", undefined, []);
    assert.equal(rows()[0]!.status, "failed");
    assert.ok(runtime.withdrawn(source));
    runtime.open({ prompt: "Nouveau tour" });
    resume("nouvelle lecture");
    assert.equal(await read(), "nouvelle lecture");
    runtime.settle("done", "OK", []);
  } finally { runtime.close(); }
});

test("Documents sortants : le service livre les octets une fois au fil privé d'origine et ne les journalise pas", limit, async t => {
  const wire = messagerie({ type: telegram.type, max: 32 });
  wire.connector.files = telegram.files;
  const { ask, create, traces } = await setup(t, { connectors: [wire.connector] }), bot = await create();
  const { link, invite } = await ask({ action: "link", bot: bot.id, type: telegram.type, credentials: { key: CLE } });
  wire.write(invite!.code);
  await until(() => wire.texts().some(text => text.includes("You are connected")), "association");
  const address = { conversation: "c-7001", thread: "23" };
  wire.write("Mes fichiers", { address });
  await until(() => bot.rows().length, "demande privée");
  const bytes = Buffer.from("\0\x80DOCUMENT-DE-TEST", "latin1"), text = "Légende unique plus longue qu’un morceau de texte";
  const { id } = bot.outbox.send(text, link.id, undefined, "agent", bot.rows()[0]!.id, {
    associations: bot.outbox.associations(), files: [{ name: "résumé.bin", data: bytes.toString("base64") }] });
  await until(() => bot.outbox.row(id).status === "sent", "livraison");
  const sent = wire.sent.filter(message => message.files);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0]!.to, sent[0]!.text, Buffer.from(sent[0]!.files![0]!.bytes)], [address, text, bytes]);
  assert.equal(bot.outbox.row(id).parts, 1);
  assert.doesNotMatch(traces.join(), /DOCUMENT-DE-TEST|résumé/);
});
