import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { Agent } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ConnectorError, type Incoming } from "../src/connectors/contract.ts";

import { accounts, bot, dm, loads, nextSocket, self } from "./fixtures/baileys.ts";

const address = { conversation: dm };
const { whatsapp, pairWhatsApp, logoutWhatsApp } = await import("../src/connectors/whatsapp.ts");
function line(t: TestContext, linked = true) {
  const directory = mkdtempSync(join(tmpdir(), "octave-wa-")), stop = new AbortController();
  t.after(() => { stop.abort(); accounts.delete(directory); rmSync(directory, { force: true, recursive: true }); });
  if (linked) accounts.set(directory, self);
  const arrivals: Incoming[] = [];
  return { credentials: { directory }, account: { id: bot, name: "WhatsApp" }, stop, signal: stop.signal, fetch, arrivals,
    online() {}, cursor: undefined as string | undefined, receive(messages: Incoming[], cursor?: string) { arrivals.push(...messages); this.cursor = cursor; } };
}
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
  const delivery = new AbortController(), lineB = { ...b, listener: b.signal, signal: AbortSignal.any([delivery.signal, b.signal]) };
  await whatsapp.send(lineB, address, { text: "Confirm?", choices: [{ id, label: "Yes" }] });
  delivery.abort();
  await assert.rejects(whatsapp.send(lineB, address, { text: "expired" }), failure("retry"));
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

const binary = { name: "résumé 📦.bin", mime: "application/octet-stream", size: 4, bytes: Uint8Array.of(13, 0, 255, 128) };
const picture = { name: "été.png", mime: "image/png", size: 3, bytes: Uint8Array.of(137, 80, 78) };

test("WhatsApp envoie les documents un à un en DM, sans conversion ni légende factice, dans l’ordre des appels", async t => {
  const client = line(t), next = nextSocket(), listening = whatsapp.listen(client);
  const [socket, options] = await next;
  socket.open();
  const caption = "a".repeat(1024), bytes = binary.bytes.slice();
  const first = whatsapp.send(client, address, { text: "", files: [{ ...binary, bytes }] });
  bytes.fill(0);
  await first;
  await whatsapp.send(client, address, { text: caption, files: [picture] });
  socket.retry();
  assert.deepEqual(socket.sent, [
    { to: dm, body: { document: Buffer.from(binary.bytes), fileName: binary.name, mimetype: binary.mime } },
    { to: dm, body: { document: Buffer.from(picture.bytes), fileName: picture.name, mimetype: picture.mime, caption } }
  ]);
  assert.equal(options.emitOwnEvents, false);
  assert.equal(options.enableRecentMessageCache, false);
  assert.equal(await options.getMessage({ remoteJid: dm, id: "OLD" }), undefined);
  assert.deepEqual(whatsapp.files, { group: false, maxBytes: 5 * 1024 * 1024, captionChars: 1024 });
  client.stop.abort(); await listening;
});

test("WhatsApp refuse un lot, une taille incohérente, un dépassement ou une destination invalide avant envoi", async t => {
  const client = line(t), next = nextSocket(), listening = whatsapp.listen(client);
  const [socket] = await next;
  socket.open();
  const size = 5 * 1024 * 1024 + 1;
  for (const files of [[binary, picture], [{ ...binary, size: 1 }], [{ ...binary, size, bytes: new Uint8Array(size) }]]) {
    await assert.rejects(whatsapp.send(client, address, { text: "PRIVATE", files }), failure("refused"));
  }
  const document = { text: "", files: [binary] };
  await assert.rejects(whatsapp.send(client, address, { ...document, text: "a".repeat(1025) }), failure("refused"));
  for (const to of [{ conversation: "123@g.us" }, { conversation: bot }, { ...address, thread: "other" }]) {
    await assert.rejects(whatsapp.send(client, to, document), failure("refused"));
  }
  await assert.rejects(whatsapp.send({ ...client, listener: new AbortController().signal }, address, document), failure("retry"));
  socket.user = { id: "44444444444@s.whatsapp.net" };
  await assert.rejects(whatsapp.send(client, address, document), failure("credentials"));
  assert.deepEqual(socket.sent, []);
  client.stop.abort(); await listening;
});

test("WhatsApp : une erreur du SDK après transmission reste incertaine, sans fuite ni nouvelle tentative", async t => {
  const client = line(t), next = nextSocket(), listening = whatsapp.listen(client);
  const [socket] = await next;
  socket.open();
  const transmit = socket.sendMessage.bind(socket);
  socket.sendMessage = async (...args: unknown[]) => { await transmit(...args); throw new Error("PRIVATE"); };
  await assert.rejects(whatsapp.send(client, address, { text: "PRIVATE", files: [binary] }), failure("unknown"));
  socket.retry();
  assert.equal(socket.sent.length, 1);
  assert.deepEqual(socket.sent[0].body.document, Buffer.from(binary.bytes));
  client.stop.abort(); await listening;
});

test("WhatsApp : changer de titulaire pendant la préparation coupe aussi les transferts de média", { timeout: 10_000 }, async t => {
  const client = line(t), next = nextSocket(), listening = whatsapp.listen(client);
  const [socket, options] = await next;
  socket.open();
  const uploads: Agent = options.fetchAgent;
  const stopped = t.mock.method(uploads, "destroy");
  const delivery = new AbortController();
  let resume!: () => void;
  const started = new Promise<void>(resolve => {
    socket.prepare = () => new Promise<void>(done => { resume = done; resolve(); });
  });
  const current = { ...client, listener: client.signal, signal: delivery.signal };
  const sent = whatsapp.send(current, address, { text: "PRIVATE", files: [binary] });
  await started;
  const closed = assert.rejects(listening, failure("retry"));
  delivery.abort();
  await Promise.all([closed, assert.rejects(sent, failure("unknown"))]);
  assert.equal(stopped.mock.callCount(), 1);
  assert.ok(socket.closed);
  // Baileys peut encore passer à un autre serveur d’envoi : aucune nouvelle connexion.
  t.mock.method(Agent.prototype, "createConnection", () => { throw new Error("Unexpected HTTPS connection"); });
  assert.throws(() => uploads.createConnection({}), { name: "AbortError" });
  resume();
  await new Promise(resolve => setImmediate(resolve));
  socket.retry();
  assert.deepEqual(socket.sent, []);
});
