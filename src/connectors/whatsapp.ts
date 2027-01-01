// Appareil lié, jamais le compte personnel du titulaire. Le service génère le répertoire et vérifie le code privé (Links).
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { Agent } from "node:https";
import { isAbsolute } from "node:path";
import type { Account, Connector, Incoming, Listening } from "./contract.ts";
import { ConnectorError, splitText } from "./contract.ts";
import { whatsappLogo } from "./logos.ts";

// Les déclarations racine de Baileys incluent des types absents (SQLite optionnel, EncodingNode).
// Isoler la surface consommée ici plutôt que de désactiver le contrôle des bibliothèques du projet.
const sdk: string = "@whiskeysockets/baileys";
interface Identity { id: string; lid?: string }
interface ConnectionState { connection: string; qr: string; lastDisconnect?: { error?: unknown } }
interface WAMessage {
  key?: { id?: string; remoteJid?: string; fromMe?: boolean; participant?: string };
  participant?: string; broadcast?: boolean; messageTimestamp?: unknown;
  message?: { conversation?: string; extendedTextMessage?: { text?: string; contextInfo?: {
    isForwarded?: boolean; forwardingScore?: number; forwardedNewsletterMessageInfo?: unknown } } };
}
type Content = { text: string; linkPreview: null } | { document: Buffer; fileName: string; mimetype: string; caption?: string };
interface Socket {
  user?: Identity; ev: import("node:events").EventEmitter;
  end(reason?: Error): Promise<void>; logout(): Promise<void>;
  sendMessage(to: string, body: Content): Promise<unknown>;
}
interface Baileys {
  useMultiFileAuthState(directory: string): Promise<{ state: { creds: { me?: Identity } }; saveCreds(): Promise<void> }>;
  makeWASocket(options: { auth: unknown; logger: typeof silent; shouldIgnoreJid(jid: string): boolean; [key: string]: unknown }): Socket;
}
type Purpose = { kind: "pair"; qr(dataUrl: string): void } | { kind: "check" } | { kind: "listen"; line: Listening } | { kind: "logout" };
const silent = { level: "silent", child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {} };
const invalid = () => new ConnectorError("credentials", "Link the dedicated WhatsApp account again in the bot's Settings > Channels.");
const interrupted = () => new ConnectorError("retry", "WhatsApp disconnected. Waiting to reconnect.");
const conflict = () => new ConnectorError("conflict", "Another connection is using this WhatsApp device.");
const busy = new Set<string>();
const active = new Map<string, { socket: Socket; account: Account; signal: AbortSignal; disconnected: AbortSignal; interrupt(): void }>();

// Identité donnée par le transport uniquement. Ni nom de profil, ni JID alternatif, ni auteur de la citation.
function direct(jid?: string | null) {
  return typeof jid === "string" && /^[1-9]\d{0,19}@(s\.whatsapp\.net|lid)$/.test(jid) ? jid : undefined;
}
function own(jid?: string) { return direct(jid?.replace(/:\d+@/, "@")); }
function isSelf(socket: Socket, jid: string) { return jid === own(socket.user?.id) || jid === own(socket.user?.lid); }

function incoming(socket: Socket, item: WAMessage): Incoming | undefined {
  const { key, message } = item, jid = direct(key?.remoteJid);
  if (!jid || !message || !key?.id || key.fromMe !== false || key.participant || item.participant || item.broadcast || isSelf(socket, jid)) return;
  const extended = message.extendedTextMessage, context = extended?.contextInfo;
  if (context?.isForwarded || context?.forwardingScore || context?.forwardedNewsletterMessageInfo) return;
  const text = extended?.text ?? message.conversation, at = new Date(Number(item.messageTimestamp) * 1000);
  if (!text?.trim() || !Number.isFinite(at.getTime())) return;
  const id = createHash("sha256").update(jid + ":" + key.id).digest("base64url");
  const common = { id, at: at.toISOString(), sender: { id: jid, name: "WhatsApp" }, address: { conversation: jid } };
  const choice = /^\/choice ([\w-]{16})$/.exec(text.trim());
  return choice ? { ...common, type: "choice", choice: choice[1]! } : { ...common, type: "message", direct: true, text, attachments: [] };
}

// Les messages ont en outre la déduplication durable d’Inbound. Le curseur couvre aussi commandes et accords lors d’une reprise.
function receiver(line: Listening, socket: Socket) {
  let recent = new Set(line.cursor?.split(",").slice(-256));
  return ({ messages, type }: { messages: WAMessage[]; type: string }) => {
    if (type !== "notify") return;
    const next = new Set(recent), arrivals: Incoming[] = [];
    for (const message of messages) {
      const arrival = incoming(socket, message);
      if (!arrival || next.has(arrival.id)) continue;
      next.add(arrival.id);
      arrivals.push(arrival);
    }
    if (!arrivals.length) return;
    const saved = [...next].slice(-256);
    line.receive(arrivals, saved.join(","));
    recent = new Set(saved);
  };
}

function disconnected(update: Partial<ConnectionState>) {
  const error = update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
  return error?.output?.statusCode;
}

async function connect(directory: string, signal: AbortSignal, purpose: Purpose): Promise<Account> {
  if (!directory || !isAbsolute(directory)) throw invalid();
  if (busy.has(directory)) throw conflict();
  busy.add(directory);
  try {
    const folder = await lstat(directory).catch(() => undefined);
    if (!folder?.isDirectory() || process.platform !== "win32" && (folder.mode & 0o077)) throw invalid();
    signal.throwIfAborted();
    const { makeWASocket, useMultiFileAuthState } = await import(sdk) as Baileys;
    for (let restart = 0; ; restart++) {
      signal.throwIfAborted();
      const { state, saveCreds } = await useMultiFileAuthState(directory);
      if (purpose.kind !== "pair" || restart) {
        if (!own(state.creds.me?.id)) throw invalid();
        if (purpose.kind === "listen" && own(state.creds.me?.id) !== purpose.line.account.id) throw invalid();
      } else if (state.creds.me) throw invalid();
      signal.throwIfAborted();
      const lifetime = new AbortController();
      // end() coupe la WebSocket, mais pas le transfert HTTP du média. Détruire les connexions
      // en cours et interdire au SDK d’essayer un autre serveur une fois la ligne fermée.
      const fetchAgent = new class extends Agent {
        override createConnection(...args: Parameters<Agent["createConnection"]>) {
          lifetime.signal.throwIfAborted();
          return super.createConnection(...args);
        }
      }();
      const socket = makeWASocket({ auth: state, logger: silent, fetchAgent, emitOwnEvents: false,
        syncFullHistory: false, shouldSyncHistoryMessage: () => false,
        // Pas de réémission autonome sur reçu de nouvelle tentative : seul l’hôte connaît le titulaire actuel.
        enableRecentMessageCache: false, getMessage: async () => undefined,
        shouldIgnoreJid: jid => /@(g\.us|broadcast|newsletter)$/.test(jid),
        autoImportGroupHistory: false, markOnlineOnConnect: false, fireInitQueries: false, connectTimeoutMs: 20_000, defaultQueryTimeoutMs: 20_000 });
      let writing = Promise.resolve(), failed = false, closed = false, generation = 0;
      let finish!: (error?: ConnectorError, account?: Account) => void;
      const done = new Promise<Account | undefined>((resolve, reject) => {
        finish = (error, account) => {
          if (closed) return;
          closed = true;
          active.delete(directory);
          lifetime.abort();
          fetchAgent.destroy();
          if (error) reject(error); else resolve(account);
        };
      });
      // Baileys ne prend pas de signal dans sendMessage. end() met immédiatement le transport en fermeture,
      // avant son premier await : une préparation suspendue ne peut plus écrire. L’hôte reprendra au curseur validé.
      let ending: Promise<void> | undefined;
      const end = () => ending ??= socket.end(undefined);
      const abort = () => { finish(interrupted()); void end(); };
      const credentials = () => {
        if (!closed) writing = writing.then(saveCreds).catch(() => { failed = true; finish(invalid()); });
      };
      const receive = purpose.kind === "listen" ? receiver(purpose.line, socket) : undefined;
      const messages = (batch: { messages: WAMessage[]; type: string }) => {
        if (closed || !active.has(directory)) return;
        try { receive?.(batch); } catch { finish(interrupted()); }
      };
      const update = ({ qr, connection, lastDisconnect }: Partial<ConnectionState>) => {
        if (closed) return;
        if (connection === "close") {
          const code = disconnected({ lastDisconnect });
          // Le premier lien impose une nouvelle socket avec les clés qui viennent d’être écrites.
          if (code === 515 && purpose.kind === "pair" && !restart) return finish();
          return finish(code === 440 ? conflict() : [401, 403, 411, 500].includes(code ?? 0) ? invalid() : interrupted());
        }
        if (qr) {
          if (purpose.kind !== "pair" || restart) return finish(invalid());
          const current = ++generation;
          void import("qrcode").then(({ default: encoder }) => encoder.toDataURL(qr)).then(url => {
            if (!closed && generation === current) purpose.qr(url);
          }).catch(() => finish(interrupted()));
        }
        if (connection !== "open") return;
        const id = own(socket.user?.id);
        if (!id || purpose.kind === "listen" && id !== purpose.line.account.id) return finish(invalid());
        const account = { id, name: "WhatsApp" };
        if (purpose.kind === "listen") {
          active.set(directory, { account, socket, signal, disconnected: lifetime.signal, interrupt: abort });
          purpose.line.online();
        } else if (purpose.kind === "logout") {
          void socket.logout().then(() => finish(undefined, account), () => finish(interrupted()));
        } else finish(undefined, account);
      };
      signal.addEventListener("abort", abort, { once: true });
      socket.ev.on("creds.update", credentials);
      socket.ev.on("connection.update", update);
      if (receive) socket.ev.on("messages.upsert", messages);
      let account;
      try { account = await done; }
      finally {
        signal.removeEventListener("abort", abort);
        socket.ev.off("messages.upsert", messages);
        socket.ev.off("connection.update", update);
        socket.ev.off("creds.update", credentials);
        try { await end(); } finally { await writing; }
      }
      if (failed) throw invalid();
      if (account) return account;
    }
  } catch (error) {
    throw error instanceof ConnectorError ? error : interrupted();
  } finally { busy.delete(directory); }
}

/** Uniquement depuis le service local, avec un répertoire neuf et privé, jamais depuis les champs publics. */
export async function pairWhatsApp(directory: string, signal: AbortSignal, qr: (dataUrl: string) => void): Promise<Account> {
  return connect(directory, AbortSignal.any([signal, AbortSignal.timeout(180_000)]), { kind: "pair", qr });
}

/** L’appareil peut être déjà révoqué ou injoignable : ne jamais empêcher l’effacement local. */
export async function logoutWhatsApp(directory: string): Promise<void> {
  const timeout = AbortSignal.timeout(5_000);
  await Promise.race([connect(directory, timeout, { kind: "logout" }).catch(() => {}),
    new Promise<void>(resolve => timeout.addEventListener("abort", () => resolve(), { once: true }))]);
}

const files = { maxBytes: 5 * 1024 * 1024, captionChars: 1024, group: false };

export const whatsapp: Connector = {
  type: "whatsapp", label: "WhatsApp (experimental)", prefix: "/",
  style: "WhatsApp private chat. Use short paragraphs and plain text.",
  strictDM: true, files, device: { pair: pairWhatsApp, revoke: logoutWhatsApp },
  setup: { logo: whatsappLogo, qr: "I understand that Baileys is unofficial and I risk account suspension. I will link a separate WhatsApp account dedicated to this bot.", fields: [], steps: [
    "Unofficial client (Baileys). WhatsApp may suspend this account. Use a dedicated number.",
    "On that phone, go to Linked devices → Link a device and scan the local QR code. Never share it.",
    "From your separate personal account, send the private pairing code to the dedicated number in a direct message."
  ] },
  split: text => splitText(text, 4_000),
  async check({ credentials, signal }) {
    const directory = credentials.directory ?? "";
    if (signal.aborted) throw interrupted();
    const live = active.get(directory);
    return live?.account ?? connect(directory, signal, { kind: "check" });
  },
  async listen(line) {
    if (line.signal.aborted) return;
    try { await connect(line.credentials.directory ?? "", line.signal, { kind: "listen", line }); }
    catch (error) { if (!line.signal.aborted) throw error; }
  },
  async send(line, to, message) {
    const live = active.get(line.credentials.directory ?? "");
    if (!live || live.signal !== (line.listener ?? line.signal) || line.signal.aborted) throw interrupted();
    if (live.account.id !== line.account.id || own(live.socket.user?.id) !== line.account.id) throw invalid();
    const jid = direct(to.conversation);
    if (!jid || to.thread !== undefined || isSelf(live.socket, jid)) throw new ConnectorError("refused", "WhatsApp requires a private conversation with the owner.");
    const file = message.files?.[0];
    if (message.files && (message.files.length !== 1 || !file || message.choices?.length)) {
      throw new ConnectorError("refused", "WhatsApp accepts one document per message, without choices.");
    }
    if (file && (file.size !== file.bytes.byteLength || file.size > files.maxBytes || [...message.text].length > files.captionChars)) {
      throw new ConnectorError("refused", "Check the document size (up to 5 MiB) and caption (up to 1024 characters).");
    }
    // Toujours document, même pour une image : ni conversion, ni original temporaire en clair.
    // Baileys 7.3.1 crée le temporaire chiffré et le supprime en fin de transfert, échec compris.
    const body: Content = file
      ? { document: Buffer.from(file.bytes), fileName: file.name, mimetype: file.mime, ...(message.text && { caption: message.text }) }
      : { text: [message.text, ...(message.choices ?? []).map(({ id, label }) => `${label}: /choice ${id}`)].join("\n"), linkPreview: null };
    const signal = AbortSignal.any([line.signal, live.disconnected, AbortSignal.timeout(30_000)]);
    let cancel!: () => void;
    const stopped = new Promise<never>((_, reject) => { cancel = () => { live.interrupt(); reject(); }; });
    signal.addEventListener("abort", cancel, { once: true });
    try {
      // Ne pas faire charger au SDK un lien provenant d’un message ou d’une réponse du modèle.
      await Promise.race([live.socket.sendMessage(jid, body), stopped]);
    } catch { throw new ConnectorError("unknown", "WhatsApp did not confirm delivery."); }
    finally { signal.removeEventListener("abort", cancel); }
  }
};
