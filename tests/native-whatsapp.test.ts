import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { ConnectorError, type Incoming } from "../src/connectors/contract.ts";

// Intercepte aussi le premier import : le manifeste ne doit même pas charger le SDK.
const sdk = "@whiskeysockets/baileys", loads: string[] = [], created = new EventEmitter();
const bot = "11111111111@s.whatsapp.net", dm = "22222222222@lid", address = { conversation: dm };
const self = { id: "11111111111:3@s.whatsapp.net", lid: "99999999999:3@lid" };
const accounts = new Map<string, typeof self>();
class Socket {
  ev = new EventEmitter();
  user = self;
  closed = false;
  revoked = false;
  sent: unknown[] = [];
  end() { this.closed = true; }
  async logout() { this.revoked = true; this.close(401); }
  async sendMessage(to: string, body: { text: string }) { this.sent.push({ to, body }); return {}; }
  open() { this.ev.emit("connection.update", { connection: "open" }); }
  close(statusCode: number) { this.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode }, message: "PRIVATE" } } }); }
  push(messages: unknown[], type = "notify") { this.ev.emit("messages.upsert", { type, messages }); }
}
const fake = {
  async useMultiFileAuthState(directory: string) {
    const state = { creds: { me: accounts.get(directory) }, keys: {} };
    return { state, async saveCreds() { if (state.creds.me) accounts.set(directory, state.creds.me); } };
  },
  makeWASocket(options: { auth: { creds: { me?: typeof self } }; syncFullHistory: boolean; markOnlineOnConnect: boolean; shouldSyncHistoryMessage(): boolean }) {
    const socket = new Socket();
    socket.ev.on("creds.update", data => Object.assign(options.auth.creds, data));
    created.emit("socket", socket, options);
    return socket;
  }
};
Object.assign(globalThis, { octaveWhatsAppFake: fake });
const hooks = registerHooks({ resolve(name, context, next) {
  if (name !== sdk && name !== "qrcode") return next(name, context);
  loads.push(name);
  const source = name === sdk ? "export const { makeWASocket, useMultiFileAuthState } = globalThis.octaveWhatsAppFake; export default makeWASocket;"
    : 'export async function toDataURL(value) { return "data:image/png;base64," + value; } export default { toDataURL };';
  return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` };
} });
after(() => { hooks.deregister(); Reflect.deleteProperty(globalThis, "octaveWhatsAppFake"); });
const { whatsapp, pairWhatsApp, logoutWhatsApp } = await import("../src/connectors/whatsapp.ts");
function line(t: TestContext, linked = true) {
  const directory = mkdtempSync(join(tmpdir(), "octave-wa-")), stop = new AbortController();
  t.after(() => { stop.abort(); accounts.delete(directory); rmSync(directory, { force: true, recursive: true }); });
  if (linked) accounts.set(directory, self);
  const arrivals: Incoming[] = [];
  return { credentials: { directory }, account: { id: bot, name: "WhatsApp" }, stop, signal: stop.signal, fetch, arrivals,
    online() {}, cursor: undefined as string | undefined, receive(messages: Incoming[], cursor?: string) { arrivals.push(...messages); this.cursor = cursor; } };
}
function nextSocket() { return once(created, "socket", { signal: AbortSignal.timeout(5_000) }); }
function failure(kind: string) { return (e: unknown) => e instanceof ConnectorError && e.kind === kind && !e.message.includes("PRIVATE"); }

test("WhatsApp inactif ne charge ni Baileys ni QR et avertit avant le lien", async t => {
  assert.deepEqual(whatsapp.setup.fields, []);
  assert.match(whatsapp.setup.steps.join(" "), /unofficial.*suspen/i);
  const client = line(t);
  client.stop.abort();
  await whatsapp.listen(client);
  await assert.rejects(whatsapp.check({ ...client, signal: new AbortController().signal, credentials: {} }), failure("credentials"));
  assert.deepEqual(loads, []);
});

test("le QR reste local, l’association sauvegarde puis suit le redémarrage 515, la déconnexion révoque", async t => {
  const client = line(t, false), directory = client.credentials.directory;
  let show!: (url: string) => void;
  const qr = new Promise<string>(resolve => { show = resolve; });
  const first = nextSocket(), account = pairWhatsApp(directory, client.signal, show);
  const [scan, options] = await first;
  assert.equal(options.syncFullHistory, false);
  assert.equal(options.markOnlineOnConnect, false);
  assert.equal(options.shouldSyncHistoryMessage(), false);
  scan.ev.emit("connection.update", { qr: "PRIVATE" });
  assert.equal(await qr, "data:image/png;base64,PRIVATE");
  const second = nextSocket();
  scan.ev.emit("creds.update", { me: self });
  scan.close(515);
  const [linked] = await second;
  assert.ok(scan.closed);
  assert.deepEqual(accounts.get(directory), self);
  linked.open();
  assert.equal((await account).id, bot);
  assert.ok(linked.closed);
  const third = nextSocket(), logout = logoutWhatsApp(directory);
  const [revoke] = await third;
  revoke.open();
  await logout;
  assert.ok(revoke.revoked && revoke.closed);
});

test("annuler le QR ferme la session et ne relaie plus ses événements", async t => {
  const client = line(t, false), next = nextSocket(), codes: string[] = [];
  const pairing = pairWhatsApp(client.credentials.directory, client.signal, url => codes.push(url));
  const [socket] = await next;
  client.stop.abort();
  await assert.rejects(pairing);
  socket.ev.emit("connection.update", { qr: "PRIVATE" });
  assert.ok(socket.closed);
  assert.deepEqual(codes, []);
});

const key = { remoteJid: dm, fromMe: false, id: "A" };
function text(id: string, remoteJid = dm) { return { key: { ...key, id, remoteJid }, messageTimestamp: 1700000000, message: { conversation: "/status" } }; }

test("seuls les DM texte directs, jamais l’historique, soi-même, un transfert ou une adresse collective ; reprise sans doublons", async t => {
  const client = line(t), first = nextSocket(), listening = whatsapp.listen(client);
  const [socket] = await first;
  socket.open();
  socket.push([text("OLD")], "append");
  socket.push([text("A"), text("A"), text("G", "123@g.us"), text("B", "status@broadcast"), text("C", "123@newsletter"), text("D", bot), text("L", "99999999999@lid"),
    { ...text("P"), key: { ...key, id: "P", participant: dm } }, { ...text("E"), key: { ...key, id: "E", fromMe: true } },
    { ...text("F"), message: { extendedTextMessage: { text: "/yes", contextInfo: { isForwarded: true } } } },
    { ...text("J"), message: { extendedTextMessage: { text: "/yes", contextInfo: { forwardingScore: 1 } } } },
    { ...text("H"), message: { extendedTextMessage: { text: "Hi", contextInfo: { quotedMessage: { conversation: "/yes" } } } } }]);
  assert.deepEqual(client.arrivals.map(m => [m.sender.id, m.type === "message" && m.address, m.type === "message" && m.text]), [[dm, address, "/status"], [dm, address, "Hi"]]);
  assert.deepEqual(socket.sent, []);
  socket.close(408);
  await assert.rejects(listening, failure("retry"));
  const second = nextSocket(), resume = whatsapp.listen(client);
  const [again] = await second;
  again.open();
  again.push([text("A"), text("NEW")]);
  assert.equal(client.arrivals.length, 3);
  again.close(401);
  await assert.rejects(resume, failure("credentials"));
});

test("deux bots ne partagent ni socket ni décisions ; aucune adresse de groupe ou de fil, aucune erreur brute", async t => {
  const a = line(t), b = line(t), first = nextSocket(), one = whatsapp.listen(a);
  const [left] = await first;
  const second = nextSocket(), two = whatsapp.listen(b);
  const [right] = await second;
  left.open(); right.open();
  for (const to of [{ conversation: "123@g.us" }, { conversation: bot }, { ...address, thread: "other" }]) {
    await assert.rejects(whatsapp.send(a, to, { text: "no" }), failure("refused"));
  }
  const id = "abcdefghijklmnop";
  await whatsapp.send(b, address, { text: "Confirm?", choices: [{ id, label: "Yes" }] });
  assert.deepEqual(left.sent, []);
  assert.equal(right.sent.length, 1);
  assert.equal(right.sent[0].to, dm);
  assert.match(right.sent[0].body.text, /\/choice abcdefghijklmnop/);
  right.push([{ ...text("OK"), message: { conversation: `/choice ${id}` } }]);
  assert.equal(b.arrivals[0]?.type === "choice" && b.arrivals[0].choice, id);
  assert.deepEqual(a.arrivals, []);
  right.sendMessage = async () => { throw new Error("PRIVATE"); };
  await assert.rejects(whatsapp.send(b, address, { text: "test" }), failure("unknown"));
  a.stop.abort(); await one;
  assert.ok(left.closed && !right.closed);
  b.stop.abort(); await two;
  assert.ok(right.closed);
});

test("l’identité d’un autre compte arrête la ligne avant toute réception", async t => {
  const client = line(t), first = nextSocket(), listening = whatsapp.listen(client);
  const [socket] = await first;
  socket.user = { id: "44444444444@s.whatsapp.net" };
  socket.open();
  socket.push([text("M")]);
  await assert.rejects(listening, failure("credentials"));
  assert.deepEqual(client.arrivals, []);
  assert.ok(socket.closed);
});


test("un seul appareil par dossier ; perte du transport pendant l’envoi : ne pas renvoyer en double", { timeout: 10_000 }, async t => {
  const client = line(t), next = nextSocket(), listening = whatsapp.listen(client);
  const [socket] = await next;
  socket.open();
  assert.equal((await whatsapp.check(client)).id, bot);
  await assert.rejects(whatsapp.listen(client), failure("conflict"));
  socket.sendMessage = () => new Promise(() => {});
  const pending = assert.rejects(whatsapp.send(client, address, { text: "message" }), failure("unknown"));
  socket.close(408);
  await Promise.all([assert.rejects(listening, failure("retry")), pending]);
  assert.ok(socket.closed);
  await assert.rejects(whatsapp.send(client, address, { text: "test" }), failure("retry"));
});
