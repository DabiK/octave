// Envois d'un bot. L'agent demande, l'hôte envoie : l'état `sending` est écrit avant l'appel, et un envoi coupé devient `unknown`
// au lieu de repartir. Sans réglage contraire, tout ce qui sort de l'interface attend l'accord de la personne.
import type { BotActivity, BotChannel, OutboundStatus, Trust } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import type { Reply } from "../connectors/commands.ts";
import { decodeFiles, MAX_FILES, metadata, queueFiles, TOTAL_BYTES } from "./documents.ts";
import type { Address, DocumentFile, FileSupport } from "../connectors/contract.ts";
import { ConnectorError, CONNECTORS, trackedFetch, unreached } from "../connectors/index.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { Inbound } from "./inbound.ts";
import { Links } from "./links.ts";
import type { InboundRow } from "./inbound.ts";
import { oneLine, shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

export const MESSAGE_CHARS = 8000;
const PAGE = 50, MAX_CHANNELS = 32, TIMEOUT_MS = 20_000;
const GUI: BotChannel = { id: "gui", type: "gui", name: "gui", enabled: true };
const refuse = (message: string): never => { throw new AgentRunError(message); };

export interface OutboundRow { files: string | null; association: number | null; id: string; at: string; channel: string | null; channel_name: string; text: string; status: OutboundStatus; error: string | null; decided_at: string | null; changed_at: string;
  /** Confiance du tour qui l'a écrit. */
  trust: Trust;
  /** `send` : demandé par l'agent. `reply` : réponse à un message reçu. `notice`, `command` : écrits par Octave. */
  purpose: "send" | "reply" | "notice" | "command"; /** Dans une messagerie, sans adresse : la conversation de la personne. */ address: string | null; choices: string | null; /** Morceaux déjà partis. */ parts: number; event: string | null }
/** Envoie un morceau d'un message à une messagerie. */
export interface Carrier {
  group?: boolean;
  split(row: OutboundRow): string[];
  send(part: string, last: boolean, row: OutboundRow, files?: DocumentFile[]): Promise<void>;
}
interface ChannelRow { id: string; name: string; url: string; enabled: number }
const activity = (row: OutboundRow): Extract<BotActivity, { type: "out" }> => ({ type: "out", id: row.id, at: row.at, channel: row.channel_name, status: row.status,
  text: row.files ? [row.text, ...metadata(row.files).map(file => `${file.name} (${file.size} bytes)`)].filter(Boolean).join("\n") : row.text,
  ...(row.error ? { error: row.error } : {}), ...(row.decided_at ? { decidedAt: row.decided_at } : {}), ...(row.trust === "external" ? { fromOutside: true } : {}) });

export class Outbox {
  private readonly store: BotStore;
  private readonly mask: (text: string) => string;
  constructor(store: BotStore, mask: (text: string) => string = text => text) { this.store = store; this.mask = mask; }

  /** L’association accompagne le choix du canal, sans changer les fiches de la page ou du modèle. */
  private targets(): (BotChannel & { association?: number; files?: FileSupport })[] {
    const webhooks = this.store.all<ChannelRow>("SELECT * FROM channels ORDER BY name"), taken = (name: string) => webhooks.some(item => item.name.toLowerCase() === name.toLowerCase());
    return [GUI, ...this.store.all<{ id: string; type: string; association: number }>("SELECT id, type, association FROM links WHERE disabled = 0 AND person IS NOT NULL ORDER BY type").map(({ id, type, association }) => {
      const connector = CONNECTORS.find(item => item.type === type), name = connector?.label ?? type;
      // Un webhook créé avant les messageries peut porter ce nom : l'agent qui l'écrit vise toujours le webhook.
      return { id, association, files: connector?.files, type: "link" as const, name: taken(name) ? `${name} (you)` : name, enabled: true };
    }), ...webhooks.map(({ enabled, ...row }): BotChannel => ({ ...row, type: "webhook", enabled: !!enabled }))];
  }
  channels(): BotChannel[] { return this.targets().map(({ association: _, files: _files, ...channel }) => channel); }
  associations(): Map<string, number> {
    return new Map(this.targets().flatMap(channel => channel.association === undefined ? [] : [[channel.id, channel.association] as const]));
  }
  capabilities() {
    return Object.fromEntries(this.targets().filter(channel => channel.enabled).map(({ name, files }) => [name, files ? {
      max_files: MAX_FILES, max_bytes: files.maxBytes, max_total_bytes: TOTAL_BYTES, caption_chars: files.captionChars,
      grouped: files.group, ...(files.requirement ? { requirement: files.requirement } : {}),
    } : { max_files: 0 }]));
  }
  saveChannel(input: { id?: string; name: unknown; url: unknown; enabled?: unknown }): BotChannel {
    const name = typeof input.name === "string" ? oneLine(input.name, 60) : "", url = typeof input.url === "string" ? URL.parse(input.url.trim()) : null;
    // Le nom d'une messagerie désigne la personne : un webhook qui le prendrait recevrait ses messages.
    const kept = input.id !== undefined && this.store.get("SELECT 1 FROM channels WHERE id = ? AND lower(name) = lower(?)", String(input.id), name);
    if (!name || !kept && (name.toLowerCase() === "gui" || CONNECTORS.some(({ label, type }) => [label.toLowerCase(), type].includes(name.toLowerCase())))) refuse("Give the channel its own name.");
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) refuse("The address must be an http or https URL without a user name or password.");
    return this.store.write(() => {
      const known = this.channels(), old = input.id === undefined ? undefined : known.find(item => item.id === input.id && item.type === "webhook") ?? refuse("This channel does not exist.");
      if (known.some(item => item.id !== old?.id && item.name.toLowerCase() === name.toLowerCase())) refuse("Another channel already has this name.");
      if (!old && known.length > MAX_CHANNELS) refuse(`A bot can have up to ${MAX_CHANNELS} channels.`);
      const id = old?.id ?? shortId("c"), enabled = input.enabled === false ? 0 : 1;
      if (old) this.store.run("UPDATE channels SET name = ?, url = ?, enabled = ? WHERE id = ?", name, url!.href, enabled, id);
      else this.store.insert("channels", { id, name, url: url!.href, enabled });
      return this.channels().find(item => item.id === id)!;
    });
  }
  /** Les envois qui attendaient ce canal ne partiront plus. */
  removeChannel(id: unknown): void {
    this.store.write(() => {
      if (typeof id !== "string" || !this.store.run("DELETE FROM channels WHERE id = ?", id)) refuse("This channel does not exist.");
      for (const row of this.store.all<OutboundRow>("SELECT * FROM outbound WHERE channel = ? AND status = 'waiting'", id as string)) this.finish(row.id, "failed", "The channel was removed.");
    });
  }

  /** Message d'Octave à la personne, dans une messagerie : l'avis d'une demande, ou le résultat d'une commande. */
  tell(link: { id: string; name: string; association: number }, { text, choices }: Reply, purpose: "notice" | "command", address?: Address): void {
    const at = this.store.iso();
    this.store.insert("outbound", { id: shortId("o"), at, channel: link.id, channel_name: link.name, association: link.association, text, status: "waiting", decided_at: at, changed_at: at, purpose, address: address ? JSON.stringify(address) : null, choices: choices?.length ? JSON.stringify(choices) : null });
  }

  /** Demande de l'agent. Vers la personne, dans l'interface ou sa messagerie, il part sans accord. Vers l'interface, le message arrive tout de suite comme notification. */
  send(text: unknown, to: unknown = "gui", title?: unknown, trust: Trust = "agent", from?: string,
    batch?: { files: unknown; associations: Map<string, number> }): OutboundRow {
    if (batch && trust === "external") refuse("Outside events cannot send files. Ask the owner to request them directly.");
    if (typeof text !== "string" || (!batch && !text.trim()) || text.length > MESSAGE_CHARS) return refuse(`A message must be 1 to ${MESSAGE_CHARS} characters long.`);
    if (maskCredentialPatterns(text) !== text || this.mask(text) !== text) return refuse("Outgoing messages refuse passwords, keys and tokens.");
    const channel = this.targets().find(item => typeof to === "string" && (item.id === to || item.name.toLowerCase() === to.toLowerCase()))
      ?? refuse(batch ? "Files require a linked private chat. Check outbox.capabilities(); Gmail cannot send files." : `Unknown channel. Available channels: ${this.channels().filter(item => item.enabled).map(item => item.name).join(", ")}.`);
    if (!channel.enabled) refuse("The owner disabled this channel.");
    let files: DocumentFile[] | undefined;
    if (batch) {
      if (channel.type !== "link" || !channel.files) return refuse("Files require a linked private chat, not Octave or a webhook. Check outbox.capabilities().");
      if (batch.associations.get(channel.id) !== channel.association) refuse("This connection has changed.");
      if (text.length > channel.files.captionChars || text.includes("\0")) refuse(`Use a caption of at most ${channel.files.captionChars} characters without NUL.`);
      const secrets = new Links(this.store).all().flatMap(link => Object.values(link.credentials)).filter(value => value.length >= 4);
      for (const { url } of this.store.all<{ url: string }>("SELECT url FROM channels")) secrets.push(url);
      const protect = (value: string) => secrets.some(secret => value.includes(secret)) ? "" : this.mask(value);
      files = decodeFiles(batch.files, text, channel.files, protect);
    }
    return this.store.write(() => {
      // Le service peut avoir révoqué la source du tour ou la destination pendant que le moteur attendait le verrou.
      const inbound = new Inbound(this.store);
      if (from !== undefined && inbound.revoked(from)) refuse("This connection has changed.");
      if (channel.type === "link" && (channel.association === undefined || !new Links(this.store).current(channel.id, channel.association)))
        refuse("This connection has changed.");
      const id = shortId("o"), at = this.store.iso(), settings = this.store.settings, gui = channel.type === "gui", ask = channel.type === "webhook" && settings.outbox !== "allow";
      // Réponse dans le même fil privé, jamais la route publique d’une mention.
      const source = files && from ? inbound.inbound(from) : undefined;
      const address = source?.link === channel.id ? source.address : null;
      this.store.insert("outbound", { id, at, address, files: files ? JSON.stringify(files.map(({ name, size, mime }) => ({ name, size, mime }))) : null, channel: gui ? null : channel.id, channel_name: channel.name, association: channel.association ?? null, text: text.trim(), status: gui ? "sent" : "waiting", decided_at: ask || gui ? null : at, changed_at: at, trust });
      if (files) queueFiles(this.store, id, files);
      if (gui) this.store.notify("message", typeof title === "string" && title.trim() ? title : settings.name, text, { view: "activity", id });
      else if (ask) this.store.notify("approval", `Send to ${channel.name}?`, `${text}${trust === "external" ? "\nWritten after an outside event. Check it before you send it." : ""}`, { view: "activity", id });
      return this.row(id);
    });
  }

  row(id: unknown): OutboundRow {
    return (typeof id === "string" ? this.store.get<OutboundRow>("SELECT * FROM outbound WHERE id = ?", id) : undefined) ?? refuse("This message does not exist.");
  }
  waiting(): number { return this.store.get<{ n: number }>("SELECT count(*) AS n FROM outbound WHERE status = 'waiting' AND decided_at IS NULL")!.n; }

  /** Les mêmes, à lire avant de décider. */
  pending(): Extract<BotActivity, { type: "out" }>[] { return this.store.all<OutboundRow>("SELECT * FROM outbound WHERE status = 'waiting' AND decided_at IS NULL ORDER BY at DESC, id DESC").map(activity); }

  /** Réservé à la personne. Une seconde décision sur le même envoi est refusée. */
  decide(id: unknown, approve: boolean): BotActivity {
    return this.store.write(() => {
      const row = this.row(id), at = this.store.iso();
      if (row.status !== "waiting" || row.decided_at) refuse("This message has already been decided.");
      this.store.run("UPDATE outbound SET status = ?, decided_at = ?, changed_at = ? WHERE id = ?", approve ? "waiting" : "rejected", at, at, row.id);
      this.store.settleNotifications(row.id);
      return activity(this.row(row.id));
    });
  }

  private finish(id: string, status: OutboundStatus, error?: string): void {
    this.store.run("UPDATE outbound SET status = ?, error = ?, changed_at = ? WHERE id = ?", status, error ?? null, this.store.iso(), id);
    // L'avis d'un avis perdu se perdrait aussi. Ce qu'il dit est déjà dans Octave.
    if ((status === "failed" || status === "unknown") && !["notice", "command"].includes(this.row(id).purpose)) this.store.notify("error", status === "failed" ? "A message was not sent" : "A message may not have been sent", error ?? "", { view: "activity", id });
  }

  /** Il repartira plus tard, sans les morceaux déjà partis. */
  private hold(id: string, parts: number): void { this.store.run("UPDATE outbound SET status = 'waiting', parts = ?, changed_at = ? WHERE id = ? AND status = 'sending'", parts, this.store.iso(), id); }

  /** Au démarrage du service : un envoi coupé a pu partir. Il n'est pas renvoyé. */
  recover(): void {
    this.store.write(() => {
      for (const { id } of this.store.all<{ id: string }>("SELECT id FROM outbound WHERE status = 'sending'")) this.finish(id, "unknown", "Octave stopped during this send. Check the destination before sending it again.");
    });
  }

  /** Issue d'un envoi que la base a refusé d'écrire : elle est redite avant l'envoi suivant. */
  private readonly late = new Map<string, () => void>();
  private settle(): void {
    for (const [id, finish] of this.late) { this.store.write(finish); this.late.delete(id); }
  }

  /** Envoie les messages acceptés, un par un. `request` : remplacé dans les tests. */
  async flush(request: typeof fetch = trackedFetch, signal?: AbortSignal): Promise<void> {
    // Arrêté, il laisse les suivants en attente : ils n'ont pas été tentés.
    this.settle();
    const first = () => this.store.get<OutboundRow & { url: string | null }>(`SELECT outbound.*, channels.url AS url FROM outbound LEFT JOIN channels ON channels.id = outbound.channel AND channels.enabled = 1
      WHERE outbound.files IS NULL AND outbound.status = 'waiting' AND outbound.decided_at IS NOT NULL AND outbound.channel NOT IN (SELECT id FROM links) ORDER BY outbound.at LIMIT 1`);
    // Lu d'abord : sans rien à envoyer, le service ne demande pas la base au moteur.
    while (!signal?.aborted && first()) {
      const next = this.store.write(() => {
        const row = first();
        if (row && !row.url) this.finish(row.id, "failed", "The channel is disabled.");
        else if (row) this.store.run("UPDATE outbound SET status = 'sending', changed_at = ? WHERE id = ?", this.store.iso(), row.id);
        return row;
      });
      if (!next) return;
      if (!next.url) continue;
      let status: OutboundStatus = "sent", error: string | undefined, held = false;
      try {
        // `text` et `content` : les noms attendus par les webhooks courants. Une redirection n'est pas suivie : l'adresse est celle que la personne a choisie.
        const response = await request(next.url, { method: "POST", redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
          headers: { "Content-Type": "application/json", "Idempotency-Key": next.id }, body: JSON.stringify({ id: next.id, bot: this.store.settings.name, text: next.text, content: next.text }) });
        await response.body?.cancel();
        if (!response.ok) [status, error] = ["failed", `The destination answered HTTP ${response.status}.`];
      } catch (failure) {
        const code = unreached(failure);
        // Octave s'arrête, et rien n'était parti : il attend le prochain démarrage.
        held = code !== undefined && !!signal?.aborted;
        // Sinon, la destination a pu recevoir le message.
        [status, error] = code ? ["failed", `Could not reach the destination (${code}).`]
          : ["unknown", "The connection was cut. Check the destination before sending it again."];
      }
      this.late.set(next.id, () => { if (held) this.hold(next.id, 0); else this.finish(next.id, status, error); });
      this.settle();
    }
  }

  private next(link: string): OutboundRow | undefined { return this.store.get<OutboundRow>("SELECT * FROM outbound WHERE channel = ? AND status = 'waiting' AND decided_at IS NOT NULL ORDER BY rowid LIMIT 1", link); }
  /** `carry` a quelque chose à faire. */
  due(link: string): boolean { return this.late.size > 0 || this.next(link) !== undefined; }
  /**
   * Envoie ce qui attend dans une messagerie, dans l'ordre. Rend l'attente avant de réessayer, quand rien n'est parti ; un message
   * coupé en route devient `unknown` et ne repart pas, même s'il lui restait des morceaux. Si la personne est remplacée pendant ce temps,
   * `Links` l'a déjà mis en échec : le reste ne part pas, et il ne revient pas en attente.
   */
  async carry(link: string, { split, send, group }: Carrier, signal?: AbortSignal): Promise<{ retryMs?: number; failure: ConnectorError } | undefined> {
    this.settle();
    const first = () => this.next(link);
    while (!signal?.aborted && first()) {
      const next = this.store.write(() => { const row = first(); if (row) this.store.run("UPDATE outbound SET status = 'sending', changed_at = ? WHERE id = ?", this.store.iso(), row.id); return row; });
      if (!next) return undefined;
      const kept = () => this.row(next.id).status === "sending";
      let done = next.parts, failure: ConnectorError | undefined;
      try {
        if (next.files) {
          if (group === undefined) throw new ConnectorError("refused", "This connection does not support files.");
          const saved = this.store.all<{ bytes: Uint8Array }>("SELECT bytes FROM outbound_files WHERE message = ? ORDER BY position", next.id);
          const files = metadata(next.files).map((info, i) => {
            const bytes = saved[i]?.bytes;
            if (bytes?.length !== info.size) throw new ConnectorError("refused", "The queued documents are unavailable.");
            return { ...info, bytes };
          });
          while (done < files.length) {
            if (!kept()) return undefined;
            if (signal?.aborted) throw new ConnectorError("retry", "Octave is stopping.");
            const end = group ? files.length : done + 1;
            await send(done ? "" : next.text, end === files.length, next, files.slice(done, end));
            done = end;
            if (done < files.length) this.store.run("UPDATE outbound SET parts = ? WHERE id = ? AND status = 'sending'", done, next.id);
          }
        } else {
          const pieces = split(next);
          for (; done < pieces.length; done++) { signal?.throwIfAborted(); if (!kept()) return undefined; await send(pieces[done]!, done === pieces.length - 1, next); }
        }
      }
      catch (error) { failure = error instanceof ConnectorError ? error : !next.files && signal?.aborted ? new ConnectorError("retry", "Octave is stopping.") : new ConnectorError("unknown", "The connection was cut."); }
      // Identifiants refusés ou compte déjà pris : la personne va le régler, et ce message l'attend.
      const status = !failure ? "sent" : failure.kind === "unknown" ? "unknown" : failure.kind === "refused" ? "failed" : "waiting";
      // Une révocation pendant la préparation est définitive. Ne pas ralentir le nouveau titulaire ni réarmer
      // l’ancien envoi. Un départ incertain reste toutefois incertain, jamais à renvoyer.
      let revoked = false;
      this.late.set(next.id, () => {
        revoked = !kept();
        if (revoked && status !== "unknown") return;
        if (next.files && done !== next.parts) this.store.run("UPDATE outbound SET parts = ? WHERE id = ?", done, next.id);
        if (status === "waiting") this.hold(next.id, done);
        else this.finish(next.id, status, failure && (status === "unknown" ? `${failure.message} Part of the message may have arrived.` : failure.message));
      });
      this.settle();
      if (revoked) return undefined;
      if (failure) return { failure, ...(status === "waiting" ? { retryMs: failure.retryMs ?? (failure.kind === "retry" ? 5000 : 60_000) } : {}) };
    }
    return undefined;
  }

  /** Issues que l'agent n'a pas vues, depuis une date. Ce qu'Octave écrit lui-même ne le regarde pas. */
  since(at: string): OutboundRow[] { return this.store.all<OutboundRow>("SELECT * FROM outbound WHERE channel IS NOT NULL AND purpose = 'send' AND changed_at > ? AND status IN ('sent', 'rejected', 'failed', 'unknown') ORDER BY changed_at LIMIT 20", at); }

  /** Entrées et sorties mêlées, de la plus récente à la plus ancienne. `before` : identifiant de la dernière ligne reçue. */
  activity(before?: unknown): { items: BotActivity[]; more: boolean } {
    const last = typeof before === "string" ? this.store.get<{ at: string; id: string }>("SELECT at, id FROM (SELECT at, id FROM inbound UNION ALL SELECT at, id FROM outbound) WHERE id = ?", before) ?? refuse("This line does not exist.") : { at: "9999", id: "" };
    const where = (rule: string) => `WHERE ${rule} AND (at < ? OR at = ? AND id < ?) ORDER BY at DESC, id DESC LIMIT ?`, values = [last.at, last.at, last.id, PAGE + 1] as const;
    const items = [...this.store.all<InboundRow>(`SELECT * FROM inbound ${where("TRUE")}`, ...values).map(row => Inbound.activity(row)), ...this.store.all<OutboundRow>(`SELECT * FROM outbound ${where("purpose IN ('send', 'reply')")}`, ...values).map(activity)]
      .sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);
    return { items: items.slice(0, PAGE), more: items.length > PAGE };
  }
}
