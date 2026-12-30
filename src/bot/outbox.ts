// Envois d'un bot. L'agent demande, l'hôte envoie : l'état `sending` est écrit avant l'appel, et un envoi coupé devient `unknown`
// au lieu de repartir. Sans réglage contraire, tout ce qui sort de l'interface attend l'accord de la personne.
import type { BotActivity, BotChannel, OutboundStatus, Trust } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { Inbound } from "./inbound.ts";
import type { InboundRow } from "./inbound.ts";
import { oneLine, shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

export const MESSAGE_CHARS = 8000;
const PAGE = 50, MAX_CHANNELS = 32, TIMEOUT_MS = 20_000;
const GUI: BotChannel = { id: "gui", type: "gui", name: "gui", enabled: true };
const refuse = (message: string): never => { throw new AgentRunError(message); };

export interface OutboundRow { id: string; at: string; channel: string | null; channel_name: string; text: string; status: OutboundStatus; error: string | null; decided_at: string | null; changed_at: string;
  /** Confiance du tour qui l'a écrit. */
  trust: Trust }
interface ChannelRow { id: string; name: string; url: string; enabled: number }
const activity = (row: OutboundRow): Extract<BotActivity, { type: "out" }> => ({ type: "out", id: row.id, at: row.at, channel: row.channel_name, text: row.text, status: row.status,
  ...(row.error ? { error: row.error } : {}), ...(row.decided_at ? { decidedAt: row.decided_at } : {}), ...(row.trust === "external" ? { fromOutside: true } : {}) });

export class Outbox {
  private readonly store: BotStore;
  private readonly mask: (text: string) => string;
  constructor(store: BotStore, mask: (text: string) => string = text => text) { this.store = store; this.mask = mask; }

  channels(): BotChannel[] {
    return [GUI, ...this.store.all<ChannelRow>("SELECT * FROM channels ORDER BY name").map(({ enabled, ...row }): BotChannel => ({ ...row, type: "webhook", enabled: !!enabled }))];
  }
  saveChannel(input: { id?: string; name: unknown; url: unknown; enabled?: unknown }): BotChannel {
    const name = typeof input.name === "string" ? oneLine(input.name, 60) : "", url = typeof input.url === "string" ? URL.parse(input.url.trim()) : null;
    if (!name || name.toLowerCase() === "gui") refuse("Give the channel its own name.");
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

  /** Demande de l'agent. Vers l'interface, le message arrive tout de suite comme notification. */
  send(text: unknown, to: unknown = "gui", title?: unknown, trust: Trust = "agent"): OutboundRow {
    if (typeof text !== "string" || !text.trim() || text.length > MESSAGE_CHARS) return refuse(`A message must be 1 to ${MESSAGE_CHARS} characters long.`);
    if (maskCredentialPatterns(text) !== text || this.mask(text) !== text) return refuse("Outgoing messages refuse passwords, keys and tokens.");
    const channel = this.channels().find(item => typeof to === "string" && (item.id === to || item.name.toLowerCase() === to.toLowerCase()))
      ?? refuse(`Unknown channel. Available channels: ${this.channels().filter(item => item.enabled).map(item => item.name).join(", ")}.`);
    if (!channel.enabled) refuse("The owner disabled this channel.");
    return this.store.write(() => {
      const id = shortId("o"), at = this.store.iso(), settings = this.store.settings, gui = channel.type === "gui", ask = !gui && settings.outbox !== "allow";
      this.store.insert("outbound", { id, at, channel: gui ? null : channel.id, channel_name: channel.name, text: text.trim(), status: gui ? "sent" : "waiting", decided_at: ask || gui ? null : at, changed_at: at, trust });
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
    if (status === "failed" || status === "unknown") this.store.notify("error", status === "failed" ? "A message was not sent" : "A message may not have been sent", error ?? "", { view: "activity", id });
  }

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
  async flush(request: typeof fetch = fetch, signal?: AbortSignal): Promise<void> {
    // Arrêté, il laisse les suivants en attente : ils n'ont pas été tentés.
    this.settle();
    const first = () => this.store.get<OutboundRow & { url: string | null }>(`SELECT outbound.*, channels.url AS url FROM outbound LEFT JOIN channels ON channels.id = outbound.channel AND channels.enabled = 1
      WHERE outbound.status = 'waiting' AND outbound.decided_at IS NOT NULL ORDER BY outbound.at LIMIT 1`);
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
      let status: OutboundStatus = "sent", error: string | undefined;
      try {
        // `text` et `content` : les noms attendus par les webhooks courants. Une redirection n'est pas suivie : l'adresse est celle que la personne a choisie.
        const response = await request(next.url, { method: "POST", redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
          headers: { "Content-Type": "application/json", "Idempotency-Key": next.id }, body: JSON.stringify({ id: next.id, bot: this.store.settings.name, text: next.text, content: next.text }) });
        await response.body?.cancel();
        if (!response.ok) [status, error] = ["failed", `The destination answered HTTP ${response.status}.`];
      } catch (failure) {
        const code = ((failure as Error).cause as NodeJS.ErrnoException | undefined)?.code;
        // Aucune connexion ouverte : rien n'est parti. Sinon, la destination a pu recevoir le message.
        [status, error] = code && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"].includes(code) ? ["failed", `Could not reach the destination (${code}).`]
          : ["unknown", "The connection was cut. Check the destination before sending it again."];
      }
      this.late.set(next.id, () => this.finish(next.id, status, error));
      this.settle();
    }
  }

  /** Issues que l'agent n'a pas vues, depuis une date. */
  since(at: string): OutboundRow[] { return this.store.all<OutboundRow>("SELECT * FROM outbound WHERE channel IS NOT NULL AND changed_at > ? AND status IN ('sent', 'rejected', 'failed', 'unknown') ORDER BY changed_at LIMIT 20", at); }

  /** Entrées et sorties mêlées, de la plus récente à la plus ancienne. `before` : identifiant de la dernière ligne reçue. */
  activity(before?: unknown): { items: BotActivity[]; more: boolean } {
    const last = typeof before === "string" ? this.store.get<{ at: string; id: string }>("SELECT at, id FROM (SELECT at, id FROM inbound UNION ALL SELECT at, id FROM outbound) WHERE id = ?", before) ?? refuse("This line does not exist.") : { at: "9999", id: "" };
    const where = "WHERE at < ? OR at = ? AND id < ? ORDER BY at DESC, id DESC LIMIT ?", values = [last.at, last.at, last.id, PAGE + 1] as const;
    const items = [...this.store.all<InboundRow>(`SELECT * FROM inbound ${where}`, ...values).map(row => Inbound.activity(row)), ...this.store.all<OutboundRow>(`SELECT * FROM outbound ${where}`, ...values).map(activity)]
      .sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);
    return { items: items.slice(0, PAGE), more: items.length > PAGE };
  }
}
