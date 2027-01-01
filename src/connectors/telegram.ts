// Telegram, par l'API des bots : Octave demande les messages, Telegram ne l'appelle jamais. Aucun port à ouvrir, ni adresse publique.
import type { Account, Address, Choice, Connector, Incoming, Line, Outgoing, Person } from "./contract.ts";
import { ConnectorError, splitText, unreached } from "./contract.ts";
import { telegramLogo } from "./logos.ts";
import { failureCode } from "./request.ts";

const API = "https://api.telegram.org", TOKEN = /^\d{3,20}:[A-Za-z0-9_-]{30,100}$/;
/** Telegram accepte 4096 caractères, mise en forme comprise dans le texte lu, pas dans ses balises. */
const TEXT_CHARS = 4000;
/** Attente d'un message pendant une demande, puis délai de garde de l'appel. */
const POLL_S = 25, CALL_MS = 20_000;

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : {};
const text = (value: unknown) => typeof value === "string" ? value : "";

/** L'adresse de l'appel contient le jeton : elle n'entre dans aucune erreur, et une redirection n'est pas suivie. */
async function call(line: Omit<Line, "account">, method: string, body: Fields | FormData, waitMs = CALL_MS): Promise<unknown> {
  const token = line.credentials.token ?? "";
  if (!TOKEN.test(token)) throw new ConnectorError("credentials", "This is not a Telegram bot token. BotFather gives one that looks like 123456:ABC-DEF.");
  const multipart = body instanceof FormData;
  let status: number, reply: Fields;
  try {
    const response = await line.fetch(`${API}/bot${token}/${method}`, { method: "POST", redirect: "error",
      ...(multipart ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.any([line.signal, AbortSignal.timeout(waitMs)]) });
    status = response.status;
    reply = fields(await response.json());
  } catch (error) {
    const code = unreached(error);
    throw code ? new ConnectorError("retry", `Could not reach Telegram (${code}).`, undefined, code) : new ConnectorError("unknown", "The connection to Telegram was cut.", undefined, failureCode(error));
  }
  if (reply.ok === true && status === 200) return reply.result;
  const reason = text(reply.description).replace(/^(Bad Request|Forbidden|Conflict|Unauthorized): /, "").slice(0, 200) || `HTTP ${status}`, wait = fields(reply.parameters).retry_after;
  if (status === 401 || status === 404) throw new ConnectorError("credentials", "Telegram refused the bot token. Create a new one with BotFather, then connect again.");
  if (status === 409) throw new ConnectorError("conflict", "Another program is already reading this Telegram bot. Stop it, or give Octave its own bot.");
  if (status === 429) throw new ConnectorError("retry", "Telegram asks to slow down.", (typeof wait === "number" ? wait : 5) * 1000);
  if (status >= 500) throw new ConnectorError("unknown", `Telegram is having problems (HTTP ${status}).`);
  // Un refus peut citer des octets ou la légende. Ne jamais le renvoyer au journal ou au modèle.
  if (multipart) throw status >= 400 && status < 500 ? new ConnectorError("refused", "Telegram refused the documents. Check file and chat permissions.")
    : new ConnectorError("unknown", "Telegram did not confirm the documents.");
  throw new ConnectorError("refused", `Telegram refused: ${reason}.`.replace(/\.\.$/, "."));
}

const person = (value: unknown): Person | undefined => {
  const { id, first_name: first, last_name: last, username, is_bot: bot } = fields(value);
  if (typeof id !== "number" || bot === true) return undefined;
  return { id: String(id), name: [text(first), text(last)].filter(Boolean).join(" ") || "Someone", ...(text(username) ? { handle: `@${text(username)}` } : {}) };
};
const place = ({ chat, message_thread_id: thread }: Fields): Address | undefined => {
  const { id } = fields(chat);
  return typeof id === "number" ? { conversation: String(id), ...(typeof thread === "number" ? { thread: String(thread) } : {}) } : undefined;
};
const ATTACHMENTS: Record<string, string> = { photo: "photo", voice: "voice message", audio: "audio file", video: "video", video_note: "video message", document: "file", sticker: "sticker", animation: "animation", location: "location", contact: "contact", poll: "poll" };

/** Une mise à jour, dans les mots communs. Ce qui n'est ni un message ni un bouton est passé. */
export function read(update: unknown, account: Account): Incoming | undefined {
  const { message: raw, callback_query: pressed } = fields(update);
  if (pressed !== undefined) {
    const { id, from, data, message } = fields(pressed), sender = person(from), address = place(fields(message));
    return sender && text(id) && text(data) ? { type: "choice", id: text(id), at: new Date().toISOString(), sender, choice: text(data), ...(address ? { address } : {}) } : undefined;
  }
  const message = fields(raw), sender = person(message.from), address = place(message);
  if (!sender || !address || typeof message.message_id !== "number") return undefined;
  let written = text(message.text) || text(message.caption);
  // « /help@mon_bot » s'adresse à ce bot. Le lien d'invitation envoie « /start CODE ».
  if (account.handle) written = written.replace(new RegExp(`^(/\\w+)${account.handle}(?=\\s|$)`, "i"), "$1");
  const code = /^\/start\s+(\S+)\s*$/.exec(written)?.[1];
  if (code) written = "/start";
  return { type: "message", id: `${address.conversation}.${message.message_id}`, at: new Date((typeof message.date === "number" ? message.date : Date.now() / 1000) * 1000).toISOString(), sender, direct: fields(message.chat).type === "private", address, text: written, ...(code ? { code } : {}), ...(message.forward_origin === undefined ? {} : { forwarded: true }),
    // Telegram double une animation d'un fichier.
    attachments: Object.keys(ATTACHMENTS).filter(name => message[name] !== undefined && !(name === "document" && message.animation !== undefined)).map(name => ATTACHMENTS[name]!) };
}

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const styled = (value: string) => value.split(/(`[^`\n]+`)/).map((piece, index) => index % 2 ? `<code>${escape(piece.slice(1, -1))}</code>` : escape(piece)
  .replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>").replace(/^(\s*)[-*]\s+/gm, "$1• ").replace(/\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g, "<b>$1</b>")
  .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)"]+)\)/g, '<a href="$2">$1</a>')).join("");
/** Le Markdown courant, dans les quelques balises que Telegram affiche. Le reste passe tel quel. */
export const html = (markdown: string) => markdown.split(/^```[^\n`]*\n([\s\S]*?)(?:\n?^```[ \t]*$|$(?![\s\S]))/m)
  .map((piece, index) => index % 2 ? `<pre>${escape(piece)}</pre>` : styled(piece)).join("");

const target = ({ conversation, thread }: Address) => ({ chat_id: Number(conversation), ...(thread ? { message_thread_id: Number(thread) } : {}) });
/** Deux boutons par ligne quand ils y tiennent. */
const keyboard = (choices: Choice[]) => choices.reduce<{ text: string; callback_data: string }[][]>((rows, { id, label }) => {
  const last = rows.at(-1), button = { text: label, callback_data: id };
  if (last?.length === 1 && last[0]!.text.length + label.length <= 28) last.push(button); else rows.push([button]);
  return rows;
}, []);

export const telegram: Connector = {
  files: { maxBytes: 5 * 1024 * 1024, captionChars: 1024, group: true },
  type: "telegram", label: "Telegram", prefix: "/",
  setup: { logo: telegramLogo, primary: true,
    steps: ["In Telegram, open @BotFather and send /newbot.", "Choose a name, then a username that ends in bot.", "BotFather answers with a token. Give it to Octave."],
    fields: [{ name: "token", label: "Bot token", help: "From @BotFather. It looks like 123456:ABC-DEF.", secret: true }],
  },
  style: "Telegram is read on a phone: write short paragraphs. Bold, links, lists and code blocks display. Tables, images and widgets do not.",
  async check(line) {
    const { id, first_name: name, username } = fields(await call(line, "getMe", {}));
    const { url } = fields(await call(line, "getWebhookInfo", {}));
    // Le retirer couperait l'autre programme : c'est à la personne de choisir.
    if (text(url)) throw new ConnectorError("conflict", "This Telegram bot already sends its messages to another program, through a webhook. Create another bot for Octave.");
    return { id: String(id), name: text(name) || "Bot", ...(text(username) ? { handle: `@${text(username)}` } : {}) };
  },
  async listen(line) {
    let offset = line.cursor && /^\d+$/.test(line.cursor) ? Number(line.cursor) : undefined;
    while (!line.signal.aborted) {
      const updates = await call(line, "getUpdates", { timeout: POLL_S, limit: 100, allowed_updates: ["message", "callback_query"], ...(offset === undefined ? {} : { offset }) }, POLL_S * 1000 + CALL_MS);
      line.online();
      if (!Array.isArray(updates) || !updates.length) {
        // Tout est confirmé. Garder ce numéro ferait perdre des messages : après une semaine sans rien, Telegram en tire un autre au hasard.
        if (offset !== undefined) line.receive([], "");
        offset = undefined;
        continue;
      }
      const next = Math.max(...updates.map(update => Number(fields(update).update_id) || 0)) + 1;
      // Telegram n'oublie ces messages qu'à la demande suivante, avec ce numéro : ils sont donc écrits avant.
      line.receive(updates.map(update => read(update, line.account)).filter(item => item !== undefined), String(next));
      offset = next;
    }
  },
  async send(line, to, { text: markdown, choices, quiet, files }: Outgoing) {
    if (files) {
      const form = new FormData(), single = files.length === 1;
      for (const [key, value] of Object.entries(target(to))) form.set(key, String(value));
      if (quiet) form.set("disable_notification", "true");
      // Toujours des documents, y compris dans un album mixte : aucune conversion en photo ou vidéo.
      const media = files.map((file, index) => {
        const part = single ? "document" : `file${index}`;
        form.set(part, new Blob([Uint8Array.from(file.bytes)], { type: file.mime }), file.name);
        return { type: "document", media: `attach://${part}`, ...(index === 0 && markdown ? { caption: markdown } : {}) };
      });
      if (single) {
        form.set("disable_content_type_detection", "true");
        if (markdown) form.set("caption", markdown);
      } else form.set("media", JSON.stringify(media));
      const result = await call(line, single ? "sendDocument" : "sendMediaGroup", form), messages = single ? [result] : result;
      if (!Array.isArray(messages) || messages.length !== files.length || messages.some(item => !Number.isInteger(fields(item).message_id)))
        throw new ConnectorError("unknown", "Telegram did not confirm all documents.");
      return;
    }
    const body = { ...target(to), link_preview_options: { is_disabled: true }, ...(quiet ? { disable_notification: true } : {}), ...(choices?.length ? { reply_markup: { inline_keyboard: keyboard(choices) } } : {}) };
    try { await call(line, "sendMessage", { ...body, text: html(markdown), parse_mode: "HTML" }); }
    catch (error) {
      // Une mise en forme que Telegram ne lit pas ne coûte pas le message : il n'est pas parti, il repart sans elle.
      if (line.signal.aborted || !(error instanceof ConnectorError) || error.kind !== "refused" || !/parse|entit|too long/i.test(error.message)) throw error;
      await call(line, "sendMessage", { ...body, text: markdown });
    }
  },
  split: value => splitText(value, TEXT_CHARS),
  invite: ({ handle }, code) => `https://t.me/${handle?.slice(1) ?? ""}?start=${code}`,
  async settle(line, arrival) { await call(line, "answerCallbackQuery", { callback_query_id: arrival }); },
  async typing(line, to, { bubble, step }) {
    // « écrit… » se voit aussi dans la liste des conversations. La bulle est un brouillon : Telegram la retire au message suivant, ou seul après
    // 30 s. Il en a une toute faite pour un texte vide, que ses applications d'avant mai 2026 ne montrent pas.
    const signs = await Promise.allSettled([call(line, "sendChatAction", { ...target(to), action: "typing" }),
      call(line, "sendMessageDraft", { ...target(to), draft_id: bubble, text: `💭 Thinking${".".repeat(step % 3 + 1)}` })]);
    // L'un sans l'autre suffit. Seule une demande de ralentir compte.
    for (const sign of signs) if (sign.status === "rejected" && sign.reason instanceof ConnectorError && sign.reason.retryMs !== undefined) throw sign.reason;
  },
  async publish(line, commands) { await call(line, "setMyCommands", { commands: commands.map(({ name, description }) => ({ command: name, description })) }); },
};
