import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { ConnectorError, type Account, type Incoming, type Listening } from "../src/connectors/contract.ts";

// Intercepter dès l'import des manifestes. Aucune connexion réseau, même sans les SDK installés.
const imports: string[] = [], opened = new EventEmitter(), sent: Record<string, unknown>[] = [];
const bot = "100000000000000001", dm = "100000000000000002", user = "100000000000000003", channel = "100000000000000004";
const slackKeys = { botToken: "xoxb-fake", appToken: "xapp-1-A123-fake" }, discordKeys = { token: "fake" };
let failure: Error | undefined;
export class WebClient {
  auth = { test: async () => ({ user_id: "U123", team_id: "T123", bot_id: "B123", user: "nova" }) };
  apps = { connections: { open: async () => { if (failure) throw failure; return { url: "wss://invalid.example" }; } } };
  chat = { postMessage: async (body: Record<string, unknown>) => { if (failure) throw failure; sent.push(body); } };
}
export class SocketModeClient extends EventEmitter {
  closed = false;
  async start() { opened.emit("socket", this); this.emit("connected"); }
  async disconnect() { this.closed = true; this.emit("disconnected"); }
}
export const GatewayIntentBits = { Guilds: 1, GuildMessages: 512, DirectMessages: 4096 }, Partials = { Channel: 1 };
export const ChannelType = { DM: 1, GuildText: 0, GuildAnnouncement: 5, PublicThread: 11, PrivateThread: 12, AnnouncementThread: 10 };
export const MessageType = { Default: 0, Reply: 19 };
export class REST {
  setToken() { return this; }
  async get(path: string) {
    if (failure) throw failure;
    if (path === "/users/@me") return { id: bot, username: "nova", bot: true };
    return path === `/channels/${dm}` ? { id: dm, type: 1 } : { id: channel, type: 0 };
  }
  async post(path: string, { body }: { body: Record<string, unknown> }) { assert.equal(path, `/channels/${dm}/messages`); sent.push(body); }
}
export class Client extends EventEmitter {
  intents: number[];
  constructor(options: { intents: number[] }) { super(); this.intents = options.intents; }
  user = { id: bot, bot: true };
  closed = false;
  async login() { opened.emit("gateway", this); this.emit("clientReady", this); }
  async destroy() { this.closed = true; }
}
const hooks = registerHooks({ resolve(name, context, next) {
  if (!["discord.js", "@slack/socket-mode", "@slack/web-api"].includes(name)) return next(name, context);
  imports.push(name);
  return { shortCircuit: true, url: import.meta.url };
} });
after(() => hooks.deregister());
const { slack } = await import("../src/connectors/slack.ts"), { discord, gateway: gatewayClient } = await import("../src/connectors/discord.ts");
const lazy = imports.slice();
const offline = { signal: new AbortController().signal, fetch: async (): Promise<never> => { throw Error("offline"); } };
function listening(credentials: Record<string, string>, account: Account) {
  const controller = new AbortController(), received: Incoming[] = [];
  const line: Listening = { ...offline, signal: controller.signal, credentials, account, online() {}, receive(items) { received.push(...items); } };
  return { line, received, controller };
}
const safe = (error: unknown) => error instanceof ConnectorError && !String(error).includes("PRIVATE");
const choice = { id: "ZwABg0yJE-RV_dlQ", label: "Continue" };

test("Les manifestes Slack et Discord et une écoute déjà annulée ne chargent aucun SDK", async () => {
  assert.deepEqual(lazy, []);
  for (const connector of [slack, discord]) {
    assert.ok(connector.setup.fields.every(field => field.secret));
    const { line, controller } = listening({}, { id: "", name: "" });
    controller.abort();
    await connector.listen(line);
  }
  assert.deepEqual(imports, []);
});

test("Slack limite les messages à l’installation vérifiée, distingue DM et mentions en fil et acquitte après réception", async () => {
  const account = await slack.check({ ...offline, credentials: slackKeys });
  const { line, controller, received } = listening(slackKeys, account);
  line.mentions = true;
  const pending = once(opened, "socket"), done = slack.listen(line), [socket] = await pending as [SocketModeClient];
  const counts: number[] = [];
  const body = { team_id: "T123", api_app_id: "A123", authorizations: [{ team_id: "T123", is_bot: true, user_id: "U123" }] };
  const message = { type: "message", user: "U456", text: "!help", channel: "D456", channel_type: "im", ts: "1700000000.123456" };
  const push = (event: object, patch = {}) => socket.emit("slack_event", { type: "events_api", body: { ...body, ...patch, event }, ack: async () => { counts.push(received.length); } });
  push(message);
  push({ ...message, ts: "1700000001.123456", text: `!choose ${choice.id}` });
  const mention = { ...message, channel_type: "channel", channel: "C456", text: "<@U123> Hello", thread_ts: "1699999999.000001" };
  push(mention);
  push({ ...mention, type: "app_mention" });
  assert.equal(received.length, 3);
  assert.deepEqual(counts, [1, 2, 2, 3]);
  assert.equal(received[0]?.sender.id, "U456");
  assert.equal(received[1]?.type === "choice" && received[1].choice, choice.id);
  assert.equal(received[2]?.type === "message" && received[2].mention, true);
  assert.deepEqual(received[2]?.address, { conversation: "C456", thread: mention.thread_ts });
  assert.equal(received[2]?.type === "message" && received[2].text, "Hello");
  push(message, { team_id: "T999" });
  push(message, { authorizations: [{ user_id: "U999", is_bot: true, team_id: "T123" }] });
  for (const extra of [{ bot_id: "B9" }, { user: "U123" }, { subtype: "message_changed" }, { attachments: [{ is_share: true }] }, { channel_type: "mpim" }, { channel: "C456" }]) push({ ...message, ...extra });
  push({ ...mention, type: "app_mention", text: "<@U999> Hello" });
  assert.equal(received.length, 3);
  controller.abort(); await done;
  assert.equal(socket.closed, true);
  assert.equal(socket.listenerCount("slack_event"), 0);
  await assert.rejects(slack.send({ ...line, ...offline }, { conversation: "C456" }, { text: "no" }), safe);
  await slack.send({ ...line, ...offline }, { conversation: "D456", thread: message.ts }, { text: "<!channel>", choices: [choice] });
  const outgoing = sent.pop()!;
  assert.equal(outgoing.channel, "D456"); assert.equal(outgoing.thread_ts, message.ts);
  assert.equal(outgoing.mrkdwn, false); assert.doesNotMatch(String(outgoing.text), /<!channel>/);
  assert.match(String(outgoing.text), /!choose ZwABg0yJE-RV_dlQ/);
});

test("Discord exclut groupes privés, robots, transferts, webhooks et mentions implicites ; répond seulement en DM", async () => {
  const account = await discord.check({ ...offline, credentials: discordKeys });
  assert.equal(account.id, bot);
  const { line, controller, received } = listening(discordKeys, account);
  line.mentions = true;
  const pending = once(opened, "gateway"), done = gatewayClient(line), [gateway] = await pending as [Client];
  assert.ok(gateway.intents.includes(GatewayIntentBits.GuildMessages));
  const message = { id: "100000000000000005", author: { id: user, username: "camille", bot: false, system: false }, createdTimestamp: Date.now(), type: 0,
    channelId: dm, channel: { type: 1, id: dm }, guildId: null, content: "!help", messageSnapshots: new Map(), mentions: { users: new Map([[bot, true]]) } };
  const push = (change: object) => gateway.emit("messageCreate", { ...message, ...change });
  push({});
  const group = { channelId: channel, channel: { type: 0, id: channel }, guildId: "100000000000000006", content: `<@!${bot}> hello`, id: "100000000000000007" };
  push(group);
  push({ content: `!choose ${choice.id}`, id: "100000000000000008" });
  assert.equal(received.length, 3);
  assert.equal(received[0]?.sender.id, user);
  assert.deepEqual(received[0]?.address, { conversation: dm });
  assert.equal(received[1]?.type === "message" && received[1].mention, true);
  assert.equal(received[1]?.type === "message" && received[1].text, "hello");
  assert.equal(received[2]?.type === "choice" && received[2].choice, choice.id);
  for (const extra of [{ channel: { type: 3 } }, { webhookId: bot }, { author: { ...message.author, bot: true } }, { type: 6 }, { reference: { type: 1 } },
    { messageSnapshots: new Map([[dm, {}]]) }, { ...group, content: "@everyone" }, { ...group, mentions: { users: new Map() } }]) push(extra);
  assert.equal(received.length, 3);
  await assert.rejects(discord.send(line, { conversation: channel }, { text: "no" }), safe);
  assert.equal(sent.length, 0);
  await discord.send(line, { conversation: dm }, { text: "@everyone", choices: [choice] });
  const outgoing = sent.pop()!;
  assert.deepEqual(outgoing.allowed_mentions, { parse: [] });
  assert.match(String(outgoing.content), /!choose ZwABg0yJE-RV_dlQ/);
  controller.abort(); await done;
  assert.equal(gateway.closed, true);
  assert.equal(gateway.listenerCount("messageCreate"), 0);
});

test("Les erreurs des SDK restent privées et un échec de stockage Slack ne s’acquitte pas", async () => {
  failure = Error("PRIVATE");
  try {
    await assert.rejects(slack.check({ ...offline, credentials: slackKeys }), safe);
    await assert.rejects(discord.check({ ...offline, credentials: discordKeys }), safe);
  } finally { failure = undefined; }
  const { line } = listening(slackKeys, await slack.check({ ...offline, credentials: slackKeys }));
  line.receive = () => { throw Error("PRIVATE"); };
  const pending = once(opened, "socket"), done = slack.listen(line), [socket] = await pending as [SocketModeClient];
  let acked = false;
  socket.emit("slack_event", { type: "events_api", ack: async () => { acked = true; }, body: { team_id: "T123", api_app_id: "A123", authorizations: [{ team_id: "T123", is_bot: true, user_id: "U123" }],
    event: { type: "message", user: "U456", text: "hi", ts: "1700000000.123456", channel: "D456", channel_type: "im" } } });
  await assert.rejects(done, safe);
  assert.equal(acked, false); assert.equal(socket.closed, true);
});

test("Discord reprend après une coupure et ferme le client sur déconnexion définitive sans divulguer l’erreur", async () => {
  const { line } = listening(discordKeys, { id: bot, name: "nova" });
  let ready = 0;
  line.online = () => { ready++; };
  const pending = once(opened, "gateway"), done = gatewayClient(line), [gateway] = await pending as [Client];
  gateway.emit("shardReconnecting", 0);
  gateway.emit("shardResume", 0, 0);
  assert.equal(ready, 2);
  gateway.emit("shardDisconnect", { code: 4004, reason: "PRIVATE" }, 0);
  await assert.rejects(done, safe);
  assert.equal(gateway.closed, true);
  assert.equal(gateway.listenerCount("messageCreate"), 0);
});

test("Discord sans mentions ne souscrit à aucun événement de serveur", async () => {
  const { line, controller } = listening(discordKeys, { id: bot, name: "nova" });
  const pending = once(opened, "gateway"), done = gatewayClient(line), [gateway] = await pending as [Client];
  controller.abort(); await done;
  assert.deepEqual(gateway.intents, [GatewayIntentBits.DirectMessages]);
});


test("Slack réserve aussi l’application Socket Mode, même si son jeton a été renouvelé", async () => {
  const check = (appToken: string) => slack.check({ ...offline, credentials: { ...slackKeys, appToken } });
  const first = await check(slackKeys.appToken), second = await check("xapp-1-A123-new"), other = await check("xapp-1-A222-other");
  assert.ok(first.reservation && !first.reservation.includes(slackKeys.appToken));
  assert.equal(first.reservation, second.reservation);
  assert.notEqual(first.reservation, other.reservation);
});

test("Discord : arrêter pendant le délai de reprise empêche la réouverture du Gateway", async () => {
  const { Worker } = await import("node:worker_threads");
  const { superviseGateway } = await import("../src/connectors/discord.ts");
  const { line, controller } = listening(discordKeys, { id: bot, name: "nova" });
  const state = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(`const { parentPort, workerData } = require('node:worker_threads');
    // Client détruit alors que le shard est Idle : son minuteur n’a pas été annulé.
    setTimeout(() => Atomics.store(workerData, 0, 1), 500); parentPort.postMessage({ type: 'online' });`, { eval: true, workerData: state });
  line.online = () => controller.abort();
  try {
    await superviseGateway(line, worker);
    assert.equal(worker.threadId, -1);
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.equal(Atomics.load(state, 0), 0);
  } finally { await worker.terminate(); }
});

test("Discord : l’entrée du thread refuse les identifiants absents sans charger le SDK", async () => {
  const { line } = listening({}, { id: bot, name: "nova" });
  await assert.rejects(discord.listen(line), (error: unknown) => error instanceof ConnectorError && error.kind === "credentials");
});
