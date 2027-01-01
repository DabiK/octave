// La connexion Socket Mode ne sert qu'à écouter. Chaque envoi vise un DM, jamais le canal d'une mention.
import { createHash } from "node:crypto";
import type { Logger, LogLevel, WebClient, WebClientOptions } from "@slack/web-api";
import { ConnectorError, splitText, type Address, type Connector, type Incoming, type Line, type Outgoing } from "./contract.ts";
import { slackLogo } from "./logos.ts";

// Le client Slack journalise jusqu'aux corps d'événements et aux URL WebSocket en mode debug.
const silent: Logger = { debug() {}, info() {}, warn() {}, error() {}, setLevel() {}, setName() {}, getLevel: () => "error" as LogLevel };
function options(line: Omit<Line, "account">): WebClientOptions {
  return { logger: silent, timeout: 15_000, retryConfig: { retries: 0 }, rejectRateLimitedCalls: true,
    fetch: (url, init) => line.fetch(url, { ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([line.signal, init.signal]) : line.signal }) };
}
const invalid = () => new ConnectorError("credentials", "Check both Slack tokens, the app installation and its permissions.");
function failure(error: unknown, sending = false, files = false): ConnectorError {
  const { data, retryAfter } = (error ?? {}) as { data?: { error?: string }; retryAfter?: number };
  if (files && data?.error === "missing_scope") return new ConnectorError("refused", "Slack file sharing requires the optional files:write bot scope. Reinstall the app after granting it.");
  if (files && ["blocked_file_type", "file_type_not_allowed", "file_upload_size_restricted", "file_uploads_disabled", "file_uploads_except_images_disabled",
    "file_upload_quota_exceeded", "posting_to_channel_denied"].includes(data?.error ?? "")) return new ConnectorError("refused", "Slack refused the files. Check workspace upload restrictions.");
  if (["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "missing_scope", "not_allowed_token_type"].includes(data?.error ?? "")) return invalid();
  if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) return new ConnectorError("retry", "Slack is rate limiting requests.", retryAfter * 1000);
  if (sending && ["channel_not_found", "is_archived", "not_in_channel", "msg_too_long", "restricted_action"].includes(data?.error ?? "")) return new ConnectorError("refused", "Slack refused this direct message.");
  return sending ? new ConnectorError("unknown", "Slack did not confirm the message.") : new ConnectorError("retry", "Could not connect to Slack.");
}

interface Envelope {
  type: string; ack(): Promise<void>;
  body: { team_id?: string; is_ext_shared_channel?: boolean; authorizations?: { team_id?: string; user_id?: string; is_bot?: boolean }[];
    event?: { type?: string; channel_type?: string; channel?: string; ts?: string; thread_ts?: string; user?: string; team?: string; user_team?: string;
      subtype?: string; bot_id?: string; bot_profile?: unknown; hidden?: boolean; attachments?: unknown[]; files?: unknown[]; text?: string } };
}
const dm = /^D[A-Z0-9]+$/, timestamp = /^\d{10}\.\d{6}$/;
function read({ type, body }: Envelope, account: string): Incoming | undefined {
  const [team, bot] = account.split(":"), event = body?.event;
  // Le jeton d'application reçoit toutes les installations. Ne pas se fier au seul nom de l'équipe ou de la personne.
  if (type !== "events_api" || !team || !bot || body.team_id !== team || body.is_ext_shared_channel || !event ||
      !body.authorizations?.some(auth => auth.is_bot === true && auth.team_id === team && auth.user_id === bot)) return;
  const { user, channel, ts, thread_ts: thread } = event;
  if (!user || !/^[UW][A-Z0-9]+$/.test(user) || user === bot || (event.team && event.team !== team) || (event.user_team && event.user_team !== team) ||
      event.subtype || event.bot_id || event.bot_profile || event.hidden || event.attachments?.length || event.files?.length ||
      !channel || !ts || !timestamp.test(ts) || (thread !== undefined && !timestamp.test(thread)) || typeof event.text !== "string") return;
  // Un message de canal peut aussi être livré comme app_mention. Seule cette dernière forme est recevable.
  const direct = event.type === "message" && event.channel_type === "im" && dm.test(channel);
  let text = event.text.trim();
  if (!direct) {
    const tag = `<@${bot}>`;
    if (event.type !== "app_mention" || !/^[CG][A-Z0-9]+$/.test(channel) || ![undefined, "channel", "group"].includes(event.channel_type) || !text.startsWith(tag)) return;
    text = text.slice(tag.length).trim();
  }
  if (!text) return;
  const root = thread ?? (direct ? undefined : ts);
  const arrival = { id: `${channel}:${ts}`, sender: { id: user, name: user }, at: new Date(Number(ts) * 1000).toISOString(),
    address: { conversation: channel, ...(root ? { thread: root } : {}) } };
  const choice = direct && /^!choose ([\w-]{16})$/.exec(text)?.[1];
  return choice ? { ...arrival, type: "choice", choice } : { ...arrival, type: "message", direct, ...(direct ? {} : { mention: true }), text, attachments: [] };
}
function plain({ text, choices }: Outgoing): string {
  return [text, ...(choices ?? []).map(({ id, label }) => `${label.replace(/\s+/g, " ").slice(0, 60)}: !choose ${id}`)]
    .join("\n").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// Ne pas utiliser files.uploadV2 : l’URL de dépôt est une autorisation à elle seule.
// Lui envoyer les octets sans les en-têtes du client authentifié. Seul le dernier appel partage le lot.
async function sendFiles(client: WebClient, line: Line, { conversation, thread }: Address, message: Outgoing) {
  const uploaded: { id: string; title: string }[] = [];
  if (!message.files?.length || message.files.some(file => !file.size)) throw new ConnectorError("refused", "Slack requires non-empty files.");
  for (const file of message.files) {
    line.signal.throwIfAborted();
    const ticket = await client.files.getUploadURLExternal({ filename: file.name, length: file.size });
    const url = ticket.upload_url && URL.parse(ticket.upload_url), id = ticket.file_id;
    if (ticket.ok !== true || !id || !/^F[A-Z0-9]+$/.test(id) || uploaded.some(item => item.id === id) || !url ||
        url.origin !== "https://files.slack.com" || url.username || url.password || !/^\/upload\/v1\/.+/.test(url.pathname)) {
      throw new ConnectorError("refused", "Slack did not provide a trusted upload destination.");
    }
    line.signal.throwIfAborted();
    const response = await line.fetch(url, { method: "POST", redirect: "error", credentials: "omit",
      signal: AbortSignal.any([line.signal, AbortSignal.timeout(15_000)]), headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.from(file.bytes) });
    await response.body?.cancel();
    if (response.status !== 200) throw new ConnectorError("refused", "Slack did not accept the upload. No files were shared.");
    uploaded.push({ id, title: file.name });
  }
  line.signal.throwIfAborted();
  const [first, ...others] = uploaded;
  const destination = thread ? { channel_id: conversation, thread_ts: thread } : { channel_id: conversation };
  const result = await client.files.completeUploadExternal({ ...destination, files: [first!, ...others], initial_comment: plain(message) || undefined });
  if (result.ok !== true || result.files?.length !== uploaded.length || uploaded.some(item => !result.files?.some(file => file.id === item.id))) {
    throw new ConnectorError("unknown", "Slack did not confirm all files.");
  }
}

export const slack: Connector = {
  type: "slack", label: "Slack", prefix: "!", style: "Reply in concise plain text for a private Slack conversation.",
  strictDM: true,
  files: { maxBytes: 5 * 1024 * 1024, captionChars: 1024, group: true, requirement: "Optional Slack bot scope: files:write." },
  setup: { logo: slackLogo, mentions: true,
    steps: ["Create a dedicated Slack app. Enable Socket Mode and generate an app-level token with connections:write.",
      "Add bot scopes im:history and chat:write. Enable App Home messages and subscribe to message.im. For mentions also add app_mentions:read and app_mention.",
      "Optional: add the files:write bot scope for outgoing files. Reinstall the app after changing scopes.",
      "Install the app in one workspace. Use both tokens from the same app. Pair by sending the code in a DM."],
    fields: [{ name: "botToken", label: "Bot token", help: "OAuth & Permissions → Bot User OAuth Token (xoxb-…).", secret: true },
      { name: "appToken", label: "App-level token", help: "Basic Information → App-Level Tokens (xapp-…).", secret: true }],
  },
  async check(line) {
    const { botToken, appToken } = line.credentials;
    if (!botToken?.startsWith("xoxb-") || !appToken?.startsWith("xapp-")) throw invalid();
    try {
      const { WebClient } = await import("@slack/web-api");
      const account = await new WebClient(botToken, options(line)).auth.test();
      // Vérifie aussi connections:write sans prendre la place d'un écouteur ni lire de message.
      const { url } = await new WebClient(appToken, options(line)).apps.connections.open({});
      if (url && account.team_id && account.user_id && account.bot_id) {
        // Le même xapp reçoit les événements de toutes ses installations, peu importe le xoxb fourni.
        const app = /^xapp-\d+-(A[A-Z0-9]+)-/.exec(appToken)?.[1] ?? appToken;
        const reservation = createHash("sha256").update(app).digest("hex");
        return { id: `${account.team_id}:${account.user_id}`, name: account.user || "Slack bot", reservation };
      }
    } catch (error) { throw failure(error); }
    throw invalid();
  },
  async listen(line) {
    const { signal, credentials: { appToken } } = line;
    if (signal.aborted) return;
    if (!appToken?.startsWith("xapp-")) throw invalid();
    try {
      const { SocketModeClient } = await import("@slack/socket-mode");
      if (signal.aborted) return;
      // Une seule politique de reconnexion, celle de l'hôte, y compris lors d'une rotation de socket.
      const socket = new SocketModeClient({ appToken, logger: silent, autoReconnectEnabled: false, clientOptions: options(line) });
      let stopped = false, finish!: () => void, reject!: (error?: unknown) => void;
      const end = new Promise<void>((done, fail) => { finish = done; reject = fail; });
      const stop = () => { stopped = true; finish(); };
      const fail = (error?: unknown) => { stopped = true; reject(error); };
      const ready = () => { if (!stopped) line.online(); };
      const receive = (envelope: Envelope) => {
        if (stopped) return;
        try {
          const arrival = read(envelope, line.account.id);
          if (arrival && (arrival.type === "choice" || arrival.direct || line.mentions)) line.receive([arrival]);
          void envelope.ack().catch(fail);
        } catch (error) { fail(error); }
      };
      socket.on("slack_event", receive).on("connected", ready).on("disconnected", fail).on("error", fail);
      signal.addEventListener("abort", stop, { once: true });
      try { void socket.start().catch(fail); await end; }
      finally {
        stopped = true;
        signal.removeEventListener("abort", stop);
        socket.off("slack_event", receive).off("connected", ready).off("disconnected", fail).off("error", fail);
        await socket.disconnect();
      }
    } catch (error) { if (!signal.aborted) throw failure(error); }
  },
  async send(line, { conversation, thread }, message) {
    if (!dm.test(conversation) || (thread !== undefined && !timestamp.test(thread))) throw new ConnectorError("refused", "Slack replies require a direct message.");
    if (!line.credentials.botToken?.startsWith("xoxb-")) throw invalid();
    try {
      const { WebClient } = await import("@slack/web-api");
      line.signal.throwIfAborted();
      const client = new WebClient(line.credentials.botToken, options(line));
      if (message.files) return await sendFiles(client, line, { conversation, thread }, message);
      await client.chat.postMessage({ channel: conversation, thread_ts: thread, text: plain(message),
        mrkdwn: false, link_names: false, parse: "none", unfurl_links: false, unfurl_media: false });
    } catch (error) { throw error instanceof ConnectorError ? error : failure(error, true, !!message.files); }
  },
  split: text => splitText(text, 3000),
};
