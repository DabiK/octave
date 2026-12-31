// Entrées d'un bot : crons, dates uniques et hooks. Une ligne `inbound` est écrite avant le dépôt dans la boîte de la session :
// une coupure entre les deux se rattrape, et l'identifiant stable empêche un second tour.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import type { AutomationDraft, BotAutomation, BotActivity, Trust } from "../../gui/bot-contract.ts";
import type { Address } from "../connectors/contract.ts";
import { CONNECTORS } from "../connectors/index.ts";
import { AgentRunError } from "../agent-run.ts";
import { CHANNEL_SOURCE, CHANNEL_TEXT_CHARS, depositedEvent, depositEvent, EVENT_TEXT_CHARS, EventInbox } from "../event-inbox.ts";
import { UnsafeEntry } from "../private-entry.ts";
import { cron, lateNote, SCHEDULE_SOURCE, SCHEDULE_TEXT_CHARS } from "../schedules.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { oneLine, shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

export const MAX_AUTOMATIONS = 64;
/** Source des événements venus d'un hook : l'agent lit leur texte comme une donnée extérieure. */
export const HOOK_SOURCE = "hook";
const EXCERPT_CHARS = 2000, SPENT_DAYS = 7;
/** Réponse à un message reçu. Une messagerie n'est pas faite pour lire plus : la suite est dans Octave. */
const REPLY_CHARS = 24_000;
/** Un message aussi long est sans doute le début d'un texte que la messagerie a coupé : la suite a ce délai pour arriver. */
const LONG_CHARS = 3500, REST_MS = 2000;
const UNFINISHED = "I could not finish this request: the turn failed or was cut. It will not run again on its own. Check what was already done, then write again if you still need it.";
const refuse = (message: string): never => { throw new AgentRunError(message); };
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");

export interface AutomationRow { id: string; name: string; instruction: string; type: "cron" | "once" | "hook"; expression: string | null; timezone: string | null; at: string | null;
  secret: string | null; enabled: number; created_by: "owner" | "agent"; created_at: string; next_at: string | null; last_at: string | null; last_result: "delivered" | "failed" | null;
  /** Confiance du tour qui l'a créée : une consigne écrite sous l'influence d'un texte reçu ne gagne rien à être différée. */
  trust: Trust }
/** `channel` : écrit par la personne dans une messagerie reliée. Seule cette ligne le prouve, jamais le nom de l'événement. */
export type InboundOrigin = "automation" | "hook" | "goal" | "session" | "channel";
export interface InboundRow { id: string; at: string; source: string; origin: InboundOrigin; ref: string | null; text: string; prompt: string;
  status: "waiting" | "working" | "answered" | "failed"; deposited: number; trust: Trust; link: string | null; association: number | null; address: string | null; route?: string | null; joined: string | null; tried: number }

/** Une personne dans une messagerie. `address` : telle que la base la garde. */
export interface Destination { link: string; association: number; address: string; name: string }

/** Texte reçu, coupé visiblement s'il est trop long. */
const bounded = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 40)}\n[${text.length - max + 40} characters cut]` : text;

export class Inbound {
  private readonly store: BotStore;
  constructor(store: BotStore) { this.store = store; }

  row(id: unknown): AutomationRow {
    return (typeof id === "string" ? this.store.get<AutomationRow>("SELECT * FROM automations WHERE id = ?", id) : undefined) ?? refuse("This automation does not exist.");
  }
  rows(): AutomationRow[] { return this.store.all<AutomationRow>("SELECT * FROM automations ORDER BY created_at, id"); }

  /** `hookUrl` : adresse de base du service qui écoute, absente côté moteur. */
  view(row: AutomationRow, hookUrl = ""): BotAutomation {
    const { type } = row;
    return { id: row.id, name: row.name, instruction: row.instruction, enabled: !!row.enabled, createdBy: row.created_by,
      // Un hook lit toujours un texte extérieur, mais sa consigne est celle de la personne.
      ...(row.created_by === "agent" && row.trust === "external" ? { fromOutside: true } : {}),
      trigger: type === "cron" ? { type, expression: row.expression!, timezone: row.timezone! } : type === "once" ? { type, at: row.at! } : { type, url: hookUrl && `${hookUrl}/hooks/${row.id}` },
      ...(row.enabled && row.next_at ? { nextAt: row.next_at } : {}), ...(row.last_at ? { lastAt: row.last_at } : {}), ...(row.last_result ? { lastResult: row.last_result } : {}) };
  }

  /** Crée ou modifie. Le secret d'un hook n'est rendu qu'ici : la base n'en garde que l'empreinte. */
  save(draft: AutomationDraft, by: "owner" | "agent", trust: Trust = "agent"): { row: AutomationRow; secret?: string } {
    const { trigger } = draft, name = typeof draft.name === "string" ? oneLine(draft.name, 80) : "", instruction = typeof draft.instruction === "string" ? draft.instruction.trim() : "";
    if (!name) refuse("Give the automation a name.");
    if (!instruction || instruction.length > SCHEDULE_TEXT_CHARS) refuse(`The instruction must be 1 to ${SCHEDULE_TEXT_CHARS} characters long.`);
    const fields: Partial<AutomationRow> = { name, instruction, type: trigger?.type, expression: null, timezone: null, at: null, enabled: draft.enabled === false ? 0 : 1, next_at: null, trust: trigger?.type === "hook" ? "external" : trust };
    if (trigger?.type === "cron") {
      const next = cron(trigger.expression, trigger.timezone).nextRun(this.store.iso()) ?? refuse("This cron expression never matches a date.");
      Object.assign(fields, { expression: trigger.expression.trim(), timezone: trigger.timezone, next_at: next.toISOString() });
    } else if (trigger?.type === "once") {
      const at = typeof trigger.at === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(trigger.at) ? Date.parse(trigger.at) : NaN;
      if (!Number.isFinite(at)) refuse("The date must be ISO 8601 with a UTC offset.");
      if (at <= this.store.now()) refuse(`The date must be in the future. It is now ${this.store.iso()}.`);
      Object.assign(fields, { at: new Date(at).toISOString(), next_at: new Date(at).toISOString() });
    } else if (trigger?.type !== "hook") refuse("The trigger must be cron, once or hook.");
    return this.store.write(() => {
      const old = draft.id === undefined ? undefined : this.row(draft.id);
      // Un rappel de l'agent déjà sonné ne prend pas la place d'un nouveau.
      if (!old) this.store.run("DELETE FROM automations WHERE type = 'once' AND created_by = 'agent' AND enabled = 0 AND last_at < ?", this.store.iso(this.store.now() - SPENT_DAYS * 86_400_000));
      if (!old && this.rows().filter(row => row.enabled || row.type !== "once").length >= MAX_AUTOMATIONS) refuse(`A bot can have up to ${MAX_AUTOMATIONS} automations. Remove one first.`);
      const secret = trigger.type === "hook" && !old?.secret ? randomBytes(24).toString("base64url") : undefined;
      if (trigger.type !== "hook") fields.secret = null;
      else if (secret) fields.secret = digest(secret);
      const id = old?.id ?? shortId("a");
      if (old) this.patch(id, fields);
      else this.store.insert("automations", { id, ...fields, created_by: by, created_at: this.store.iso() } as never);
      return { row: this.row(id), ...(secret ? { secret } : {}) };
    });
  }

  private patch(id: string, change: Partial<AutomationRow>): void {
    const names = Object.keys(change) as (keyof AutomationRow)[];
    this.store.run(`UPDATE automations SET ${names.map(name => `${name} = ?`).join(", ")} WHERE id = ?`, ...names.map(name => change[name] ?? null), id);
  }

  act(id: unknown, action: "run" | "enable" | "disable" | "remove"): AutomationRow | undefined {
    return this.store.write(() => {
      const row = this.row(id);
      if (action === "remove") { this.store.run("DELETE FROM automations WHERE id = ?", row.id); return undefined; }
      if (action === "disable") this.patch(row.id, { enabled: 0, next_at: null });
      else if (action === "enable") {
        if (row.type === "once" && Date.parse(row.at!) <= this.store.now()) refuse("This date has passed. Choose a new one.");
        this.patch(row.id, { enabled: 1, next_at: row.type === "cron" ? cron(row.expression, row.timezone).nextRun(this.store.iso())?.toISOString() ?? null : row.at });
      } else if (action === "run") this.fire(row, `run:${this.store.iso()}`, row.type === "hook" ? "[Manual run by the owner, no event received]" : row.instruction);
      else refuse("Unknown automation operation.");
      return this.row(row.id);
    });
  }

  rotate(id: unknown): string {
    const row = this.row(id), secret = randomBytes(24).toString("base64url");
    if (row.type !== "hook") refuse("Only a hook has a secret.");
    this.patch(row.id, { secret: digest(secret) });
    return secret;
  }

  private fire(row: AutomationRow, occurrence: string, text: string): boolean {
    const hook = row.type === "hook";
    const added = this.receive({ id: `${row.id}:${occurrence}`, source: row.name, origin: hook ? "hook" : "automation", ref: row.id, prompt: text, trust: row.trust });
    if (added) this.patch(row.id, { last_at: this.store.iso(), last_result: "delivered" });
    return added;
  }

  /** Faux si cet identifiant a déjà été reçu. */
  receive(input: { id: string; source: string; origin: InboundOrigin; ref: string; prompt: string; trust: Trust; /** Ce que la personne lit à la place de la consigne. */ shown?: string; route?: Address; address?: Address }): boolean {
    const prompt = bounded(input.prompt.replaceAll("\0", "").trim() || "[Empty event]", input.origin === "channel" ? CHANNEL_TEXT_CHARS : EVENT_TEXT_CHARS);
    // Un réveil appartient au travail qui vient de finir, pas à la prochaine mission de la même session.
    const session = input.origin === "session" ? this.store.get<Pick<InboundRow, "link" | "address" | "association">>("SELECT link, address, association FROM sessions WHERE id = ?", input.ref) : undefined;
    const link = input.origin === "channel" ? input.ref : session?.link ?? null;
    const association = input.origin === "channel" ? this.store.get<{ association: number }>("SELECT association FROM links WHERE id = ?", link)?.association ?? -1
      : input.origin === "session" && !session ? -1 : session?.association ?? null;
    return this.store.run("INSERT OR IGNORE INTO inbound (id, at, source, origin, ref, text, prompt, trust, link, association, address, route, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')",
      input.id, this.store.iso(), input.source, input.origin, input.ref, bounded(maskCredentialPatterns(input.shown ?? prompt), EXCERPT_CHARS), prompt, input.trust, link, association,
      session ? session.address : input.address ? JSON.stringify(input.address) : null, input.route ? JSON.stringify(input.route) : null) > 0;
  }

  /** Appel reçu sur l'adresse d'un hook. `key` : identifiant donné par l'appelant, pour ne compter qu'une fois un envoi répété. */
  hook(id: string, secret: string, body: string, key?: string): "accepted" | "duplicate" | "denied" {
    const row = this.store.get<AutomationRow>("SELECT * FROM automations WHERE id = ? AND type = 'hook'", id);
    // Même durée et même réponse pour un hook inconnu, coupé ou un mauvais secret.
    const known = timingSafeEqual(Buffer.from(digest(secret)), Buffer.from(row?.secret ?? digest("")));
    if (!row?.secret || !known || !row.enabled) return "denied";
    return this.store.write(() => this.fire(row, key ? `key:${digest(key)}` : randomUUID(), body)) ? "accepted" : "duplicate";
  }

  /** Crons et dates échus : un seul événement par automatisation, quel que soit le nombre d'occurrences manquées. */
  tick(): void {
    const now = this.store.now();
    if (!this.store.get("SELECT 1 FROM automations WHERE enabled = 1 AND next_at <= ? LIMIT 1", this.store.iso(now))) return;
    this.store.write(() => {
      for (const row of this.store.all<AutomationRow>("SELECT * FROM automations WHERE enabled = 1 AND next_at <= ?", this.store.iso(now))) {
        const pattern = row.type === "cron" ? cron(row.expression, row.timezone) : undefined;
        const waiting = this.store.get("SELECT 1 FROM inbound WHERE ref = ? AND status = 'waiting' AND instr(id, ':run:') = 0 LIMIT 1", row.id);
        // Une occurrence attend déjà son tour : la suivante n'apprendrait rien de plus à l'agent.
        if (!waiting || !pattern) this.fire(row, row.next_at!, lateNote(row.next_at!, now, pattern) + row.instruction);
        this.patch(row.id, pattern ? { next_at: pattern.nextRun(this.store.iso(now))?.toISOString() ?? null } : { next_at: null, enabled: 0 });
      }
    });
  }

  /**
   * Messages écrits à la suite dans une messagerie : ils attendent la fin du tour en cours, puis n'en font qu'un, dans l'ordre. Rend
   * celui qui est prêt. Un message resté sans réponse attend son nouvel essai de son côté, sans retenir les suivants.
   */
  private gather(root: string): InboundRow | undefined {
    const waiting = () => this.store.all<InboundRow>("SELECT * FROM inbound WHERE origin = 'channel' AND status = 'waiting' AND deposited = 0 AND joined IS NULL ORDER BY rowid"), last = waiting().at(-1);
    if (!last || last.prompt.length >= LONG_CHARS && this.store.now() - Date.parse(last.at) < REST_MS) return undefined;
    if (this.store.meta("busy") !== undefined || this.store.get("SELECT 1 FROM inbound WHERE origin = 'channel' AND joined IS NULL AND deposited = 1 AND (status = 'working' OR status = 'waiting' AND tried = 0) LIMIT 1")) return undefined;
    return this.store.write(() => {
      const [head, ...rest] = waiting();
      // Son fichier est déjà écrit, sans que la base ait pu le noter : il ne changera plus, la suite aurait l'air lue.
      for (const row of head && !depositedEvent(root, head.id) ? rest.filter(item => item.ref === head.ref && item.association === head.association && item.address === head.address && item.route === head.route) : []) {
        const prompt = `${head!.prompt}\n\n${row.prompt}`;
        // Trop long, même pour un seul tour : la suite viendra après, dans l'ordre.
        if (prompt.length > CHANNEL_TEXT_CHARS) break;
        // Réunis, ils n'ont que les droits du moins sûr.
        if (row.trust === "external") head!.trust = "external";
        this.store.run("UPDATE inbound SET prompt = ?, trust = ? WHERE id = ?", head!.prompt = prompt, head!.trust, head!.id);
        this.store.run("UPDATE inbound SET joined = ? WHERE id = ?", head!.id, row.id);
      }
      return head;
    });
  }

  /** Dépose ce qui attend dans la boîte de la session. */
  deposit(root: string): number {
    const message = this.gather(root), rows = [...this.store.all<InboundRow>("SELECT * FROM inbound WHERE status = 'waiting' AND deposited = 0 AND origin != 'channel' ORDER BY at, id"), ...(message ? [message] : [])];
    for (const row of rows) {
      try { depositEvent(root, { schemaVersion: 1, id: row.id, source: this.event(row), at: row.at, text: row.prompt, ifActive: "hold", ifIdle: "wake" }); }
      catch (error) {
        // Refusé tel quel, il le serait toujours : il ne retient pas les suivants. Un disque plein ou un dossier aux droits trop larges, lui, se réessaie.
        if (!(error instanceof AgentRunError) || error instanceof UnsafeEntry) throw error;
        this.settle(row.id, "failed");
      }
      this.store.run("UPDATE inbound SET deposited = 1 WHERE id = ?", row.id);
    }
    return rows.length;
  }

  /** Nouvelle conversation : ce que l'ancienne n'a pas lu sera déposé dans la nouvelle, et ne l'attend plus. */
  redeposit(from?: string): void {
    const inbox = from !== undefined && existsSync(from) ? new EventInbox(from, () => {}) : undefined;
    if (inbox) for (const { id } of this.store.all<InboundRow>("SELECT id FROM inbound WHERE status = 'waiting' AND deposited = 1")) inbox.settle(id);
    this.store.run("UPDATE inbound SET deposited = 0 WHERE status = 'waiting'");
  }

  /** Rang du dernier message reçu : ce qui arrive ensuite en a un plus grand. */
  mark(): number { return this.store.get<{ mark: number | null }>("SELECT max(rowid) AS mark FROM inbound")!.mark ?? 0; }
  /** Retire les messages que le bot n'a pas encore lus, d'une messagerie ou de toutes, jusqu'à ce rang. Le moteur écarte leur événement en l'ouvrant. */
  withdraw({ link, upTo }: { link?: string; upTo?: number }): number {
    return this.store.run("UPDATE inbound SET status = 'failed' WHERE origin = 'channel' AND status = 'waiting' AND ref = coalesce(?, ref) AND rowid <= coalesce(?, rowid)", link ?? null, upTo ?? null);
  }
  /** Vrai pour un message retiré après son dépôt. */
  withdrawn(id: string): boolean { return this.store.get("SELECT 1 FROM inbound WHERE id = ? AND ((origin = 'channel' AND (address IS NULL OR status = 'failed')) OR (ref = 'gmail' AND status = 'failed'))", id) !== undefined; }

  /** Un résultat révoqué reste lisible localement, sans droits ni destinataire. Une échéance locale n'a jamais eu de liaison. */
  revoked(id: string): boolean {
    const row = this.inbound(id);
    return !row || this.withdrawn(id) || (row.origin === "channel" || row.association !== null || row.link !== null) && !this.destination(row);
  }

  /** Source de l'événement déposé pour cette ligne. */
  event(row: InboundRow): string {
    return row.origin === "hook" ? HOOK_SOURCE : row.origin === "channel" ? CHANNEL_SOURCE + (this.store.get<{ type: string }>("SELECT type FROM links WHERE id = ?", row.ref)?.type ?? "removed") : SCHEDULE_SOURCE;
  }
  inbound(id: string): InboundRow | undefined { return this.store.get<InboundRow>("SELECT * FROM inbound WHERE id = ?", id); }
  /** Personne ne lit ces tours en direct : un tour coupé ou en échec se signale. `reply` part d'où la demande est venue. */
  settle(id: string, status: InboundRow["status"], reply?: string): void {
    // L’absence de réponse ne doit pas réarmer une entrée retirée pendant le tour.
    if (this.withdrawn(id) || status === "waiting" && this.revoked(id)) {
      this.store.run("UPDATE inbound SET status = 'failed' WHERE id = ? OR joined = ?", id, id);
      return;
    }
    const again = status === "waiting" && !!this.inbound(id)?.tried;
    this.store.run("UPDATE inbound SET status = ?, tried = max(tried, ?) WHERE id = ? OR joined = ?", status, status === "waiting" ? 1 : 0, id, id);
    const row = this.inbound(id);
    if (row?.origin === "channel") {
      // Un tour à refaire se dit une seule fois, puis la réponse arrive ou l'échec se dit.
      if (!again && status !== "working") this.respond(row, reply?.trim() || (status === "failed" ? UNFINISHED : status === "answered" ? "Done." : ""));
    }
    else if (row && status === "failed") this.store.notify("automation", `${row.source} did not finish`, "The turn was interrupted or failed. It will not run again on its own. Check what was already done.", { view: "activity", id });
    else if (row && status === "answered") this.respond(row, reply?.trim() ?? "");
  }
  /** Où part la réponse de ce tour : là où la personne a écrit, ou d'où elle a demandé le travail de cette session. Rien si elle n'y est plus reliée. */
  destination({ origin, link, association, address, source }: InboundRow): Destination | undefined {
    if (!link || !address || association === null) return;
    const known = this.store.get<{ type: string }>("SELECT type FROM links WHERE id = ? AND association = ? AND disabled = 0", link, association);
    return known && { link, address, association, name: origin === "channel" ? source : CONNECTORS.find(item => item.type === known.type)?.label ?? known.type };
  }
  /** Écrite avec l'issue du tour, dans la même transaction : ni perdue, ni envoyée deux fois. L'adresse vient de la base, jamais du modèle. */
  private respond(row: InboundRow, text: string): void {
    const to = text ? this.destination(row) : undefined;
    if (!to) return;
    const at = this.store.iso();
    this.store.insert("outbound", { id: shortId("o"), at, channel: to.link, channel_name: to.name, text: text.length > REPLY_CHARS ? `${text.slice(0, REPLY_CHARS)}\n\n[Cut here. Read the rest in Octave.]` : text,
      status: "waiting", decided_at: at, changed_at: at, purpose: "reply", association: to.association, address: to.address, event: row.id });
  }
  /** Tours coupés par la mort du moteur, et événements lus sans lui : la conversation d'un bot peut être rouverte comme une session ordinaire. */
  cut(root: string): void {
    const inbox = new EventInbox(root, () => {});
    // Une boîte illisible ne prouve rien : l'événement attend toujours.
    const spent = (id: string) => { try { return inbox.spent(id); } catch { return false; } };
    for (const { id, status } of this.store.all<InboundRow>("SELECT id, status FROM inbound WHERE status IN ('working', 'waiting') AND joined IS NULL"))
      if (status === "working" || spent(id)) this.settle(id, "failed");
  }

  static activity(row: InboundRow): BotActivity { return { type: "in", id: row.id, at: row.at, source: row.source, text: row.text, status: row.status }; }
}
