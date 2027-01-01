// Le Gateway ne sert qu'à écouter. Pas de connexion persistante pour tester le jeton ou écrire un DM.
import type { Worker } from "node:worker_threads";
import type { Message, RESTOptions } from "discord.js";
import { ConnectorError, splitText, type Connector, type Incoming, type Line, type Listening, type Outgoing } from "./contract.ts";
import { discordLogo } from "./logos.ts";

const snowflake = /^\d{15,20}$/;
const invalid = () => new ConnectorError("credentials", "Check the Discord bot token and permissions.");
function failure(error: unknown, sending = false): ConnectorError {
  const { status, code, retryAfter } = (error ?? {}) as { status?: number; code?: string | number; retryAfter?: number };
  if (status === 401 || code === "TokenInvalid" || code === 4004 || code === 4014) return invalid();
  if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) return new ConnectorError("retry", "Discord is rate limiting requests.", retryAfter);
  if ([400, 403, 404].includes(status ?? 0)) return new ConnectorError("refused", "Discord refused this request. Check direct message permissions.");
  return sending ? new ConnectorError("unknown", "Discord did not confirm the message.") : new ConnectorError("retry", "Could not connect to Discord.");
}
// Les reprises d'envoi appartiennent à l'hôte. Ne pas laisser les balayeurs de cache tourner après un appel REST.
function restOptions(line: Omit<Line, "account">): Partial<RESTOptions> {
  return { retries: 0, timeout: 15_000, hashSweepInterval: 0, handlerSweepInterval: 0, rejectOnRateLimit: () => true,
    // Fetch de Node et celui d’undici diffèrent dans les déclarations DOM de ReadableStream, pas sur le flux renvoyé.
    makeRequest: (url, init) => line.fetch(url, { ...init as RequestInit, redirect: "error",
      signal: init.signal ? AbortSignal.any([line.signal, init.signal]) : line.signal }) as unknown as ReturnType<RESTOptions["makeRequest"]> };
}

function read(message: Message, bot: string, { ChannelType, MessageType }: typeof import("discord.js")): Incoming | undefined {
  const { author, channel, channelId, guildId, id } = message;
  if (!author || author.id === bot || author.bot || author.system || !snowflake.test(author.id) || !snowflake.test(id) ||
      !channel || !snowflake.test(channelId) || channel.id !== channelId || message.webhookId || message.system ||
      (message.type !== MessageType.Default && message.type !== MessageType.Reply) || message.reference?.type === 1 || message.messageSnapshots.size) return;
  const direct = guildId === null && channel.type === ChannelType.DM;
  let text = message.content.trim();
  if (!direct) {
    if (!guildId || !snowflake.test(guildId) || ![ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread,
      ChannelType.PrivateThread, ChannelType.AnnouncementThread].includes(channel.type) || !message.mentions.users.has(bot)) return;
    // Une réponse peut mentionner implicitement son destinataire. Exiger le marqueur explicite, pas @everyone ou un rôle.
    const tag = /^<@!?(\d+)>/.exec(text);
    if (!tag || tag[1] !== bot) return;
    text = text.slice(tag[0].length).trim();
  }
  if (!text) return;
  const arrival = { id, at: new Date(message.createdTimestamp).toISOString(), sender: { id: author.id, name: author.username }, address: { conversation: channelId } };
  const choice = direct && /^!choose ([\w-]{16})$/.exec(text)?.[1];
  return choice ? { ...arrival, type: "choice", choice } : { ...arrival, type: "message", direct, ...(direct ? {} : { mention: true }), text, attachments: [] };
}
function content({ text, choices }: Outgoing): string {
  return [text, ...(choices ?? []).map(({ id, label }) => `${label.replace(/\s+/g, " ").slice(0, 60)}: !choose ${id}`)].join("\n");
}

export const discord: Connector = {
  type: "discord", label: "Discord", prefix: "!", style: "Reply in a private Discord message. Use short paragraphs and simple Markdown.",
  strictDM: true,
  files: { maxBytes: 5 * 1024 * 1024, captionChars: 1024, group: true },
  setup: { logo: discordLogo, mentions: true,
    steps: ["Create a dedicated bot in the Discord Developer Portal. Do not enable privileged intents.",
      "Install it with the bot scope and View Channels in a server you share. Allow direct messages and send the pairing code to the bot privately."],
    fields: [{ name: "token", label: "Bot token", help: "Bot → Reset Token. Never use a personal account token.", secret: true }],
  },
  async check(line) {
    const { token } = line.credentials;
    if (!token) throw invalid();
    try {
      const { REST } = await import("discord.js");
      const account = await new REST(restOptions(line)).setToken(token).get("/users/@me", { signal: line.signal }) as { id: string; username: string; bot?: boolean };
      if (account.bot === true && snowflake.test(account.id)) return { id: account.id, name: account.username };
    } catch (error) { throw failure(error); }
    throw invalid();
  },
  async listen(line) {
    if (line.signal.aborted) return;
    const { Worker } = await import("node:worker_threads");
    if (line.signal.aborted) return;
    const worker = new Worker(new URL("./discord-gateway.ts", import.meta.url), {
      execArgv: [], workerData: { account: line.account, token: line.credentials.token, mentions: line.mentions },
      stdout: true, stderr: true,
    });
    await superviseGateway(line, worker);
  },
  async send(line, { conversation, thread }, message) {
    const { token } = line.credentials;
    if (!token) throw invalid();
    const refused = new ConnectorError("refused", "Discord replies require a direct message.");
    if (!snowflake.test(conversation) || thread !== undefined) throw refused;
    let sending = false;
    try {
      const { REST, ChannelType } = await import("discord.js"), api = new REST(restOptions(line)).setToken(token);
      const channel = await api.get(`/channels/${conversation}`, { signal: line.signal }) as { id: string; type: number };
      if (channel.id !== conversation || channel.type !== ChannelType.DM) throw refused;
      line.signal.throwIfAborted();
      sending = true;
      const { files } = message;
      // Le SDK construit un seul multipart : files[n] et payload_json partagent les mêmes indices.
      const result = await api.post(`/channels/${conversation}/messages`, { signal: line.signal,
        files: files?.map(file => ({ name: file.name, contentType: file.mime, data: file.bytes })),
        body: { content: content(message) || undefined, allowed_mentions: { parse: [] }, flags: message.quiet ? 4096 | 4 : 4,
          attachments: files?.map(({ name }, id) => ({ id, filename: name })) },
      }) as { channel_id: string; attachments?: unknown[] };
      if (files && (result.channel_id !== conversation || !Array.isArray(result.attachments) || result.attachments.length !== files.length)) {
        throw failure(undefined, true);
      }
    } catch (error) { throw error === refused ? refused : failure(error, sending); }
  },
  // Réserver la place des huit choix maximum de commands.ts sous la limite de 2000 unités UTF-16.
  split: text => splitText(text, 1200),
};

// Le client discord.js peut avoir un shard Idle en attente d’une reconnexion, même après destroy().
// Son propre thread permet de fermer ensemble sockets et reprises différées, sans modifier le SDK.
export async function superviseGateway(line: Listening, worker: Worker): Promise<void> {
  let stop!: () => void;
  try {
    await new Promise<void>((resolve, reject) => {
      stop = resolve;
      const fail = () => reject(failure(undefined));
      worker.on("error", fail).on("exit", fail);
      worker.on("message", (event: { type: "online" } | { type: "receive"; arrivals: Incoming[] } | { type: "failure"; credentials: boolean }) => {
        if (line.signal.aborted) return;
        try {
          if (event.type === "online") line.online();
          else if (event.type === "receive") line.receive(event.arrivals);
          else reject(event.credentials ? invalid() : failure(undefined));
        } catch { fail(); }
      });
      if (line.signal.aborted) stop(); else line.signal.addEventListener("abort", stop, { once: true });
    });
  } finally {
    line.signal.removeEventListener("abort", stop);
    await worker.terminate();
  }
}

export async function gateway(line: Listening): Promise<void> {
  const { signal, credentials: { token }, account } = line;
  if (signal.aborted) return;
  if (!token) throw invalid();
  try {
    const sdk = await import("discord.js"), { Client, GatewayIntentBits, Partials } = sdk;
    if (signal.aborted) return;
    const client = new Client({ intents: [GatewayIntentBits.DirectMessages, ...(line.mentions ? [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages] : [])],
      partials: [Partials.Channel], rest: restOptions(line), allowedMentions: { parse: [] } });
    let stopped = false, finish!: () => void, reject!: (error?: unknown) => void;
    const end = new Promise<void>((done, fail) => { finish = done; reject = fail; });
    const stop = () => { stopped = true; finish(); };
    const fail = (error?: unknown) => { stopped = true; reject(error); };
    const ready = () => {
      if (stopped) return;
      if (!client.user?.bot || client.user.id !== account.id) return fail({ code: "TokenInvalid" });
      line.online();
    };
    const receive = (message: Message) => {
      if (stopped || !client.user?.bot || client.user.id !== account.id) return;
      try {
        const arrival = read(message, account.id, sdk);
        if (arrival && (arrival.type === "choice" || arrival.direct || line.mentions)) line.receive([arrival]);
      } catch (error) { fail(error); }
    };
    // Le SDK reprend lui-même les coupures temporaires. Un abandon définitif rend la main à l'hôte.
    client.on("clientReady", ready).on("shardResume", ready).on("messageCreate", receive);
    client.on("error", fail).on("shardError", fail).on("shardDisconnect", fail).on("invalidated", fail);
    signal.addEventListener("abort", stop, { once: true });
    try { void client.login(token).catch(fail); await end; }
    finally {
      stopped = true;
      signal.removeEventListener("abort", stop);
      client.off("clientReady", ready).off("shardResume", ready).off("messageCreate", receive);
      await client.destroy();
      client.off("error", fail).off("shardError", fail).off("shardDisconnect", fail).off("invalidated", fail);
    }
  } catch (error) { if (!signal.aborted) throw failure(error); }
}
