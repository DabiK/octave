// Entrées d'un bot : crons, dates uniques et hooks. Une ligne `inbound` est écrite avant le dépôt dans la boîte de la session :
// une coupure entre les deux se rattrape, et l'identifiant stable empêche un second tour.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import type { AutomationDraft, BotAutomation, BotActivity, Trust } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { depositEvent, EVENT_TEXT_CHARS, EventInbox } from "../event-inbox.ts";
import { UnsafeEntry } from "../private-entry.ts";
import { cron, lateNote, SCHEDULE_SOURCE, SCHEDULE_TEXT_CHARS } from "../schedules.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { oneLine, shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

export const MAX_AUTOMATIONS = 64;
/** Source des événements venus d'un hook : l'agent lit leur texte comme une donnée extérieure. */
export const HOOK_SOURCE = "hook";
const EXCERPT_CHARS = 2000, SPENT_DAYS = 7;
const refuse = (message: string): never => { throw new AgentRunError(message); };
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");

export interface AutomationRow { id: string; name: string; instruction: string; type: "cron" | "once" | "hook"; expression: string | null; timezone: string | null; at: string | null;
  secret: string | null; enabled: number; created_by: "owner" | "agent"; created_at: string; next_at: string | null; last_at: string | null; last_result: "delivered" | "failed" | null;
  /** Confiance du tour qui l'a créée : une consigne écrite sous l'influence d'un texte reçu ne gagne rien à être différée. */
  trust: Trust }
export type InboundOrigin = "automation" | "hook" | "goal" | "session";
export interface InboundRow { id: string; at: string; source: string; origin: InboundOrigin; ref: string | null; text: string; prompt: string;
  status: "waiting" | "working" | "answered" | "failed"; deposited: number; trust: Trust }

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
  receive(input: { id: string; source: string; origin: InboundOrigin; ref: string; prompt: string; trust: Trust; /** Ce que la personne lit à la place de la consigne. */ shown?: string }): boolean {
    const prompt = bounded(input.prompt.replaceAll("\0", "").trim() || "[Empty event]", EVENT_TEXT_CHARS);
    return this.store.run("INSERT OR IGNORE INTO inbound (id, at, source, origin, ref, text, prompt, trust, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting')",
      input.id, this.store.iso(), input.source, input.origin, input.ref, bounded(maskCredentialPatterns(input.shown ?? prompt), EXCERPT_CHARS), prompt, input.trust) > 0;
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

  /** Dépose ce qui attend dans la boîte de la session. */
  deposit(root: string): number {
    const rows = this.store.all<InboundRow>("SELECT * FROM inbound WHERE status = 'waiting' AND deposited = 0 ORDER BY at, id");
    for (const row of rows) {
      try { depositEvent(root, { schemaVersion: 1, id: row.id, source: row.origin === "hook" ? HOOK_SOURCE : SCHEDULE_SOURCE, at: row.at, text: row.prompt, ifActive: "hold", ifIdle: "wake" }); }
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

  inbound(id: string): InboundRow | undefined { return this.store.get<InboundRow>("SELECT * FROM inbound WHERE id = ?", id); }
  /** Personne ne lit ces tours en direct : un tour coupé ou en échec se signale. */
  settle(id: string, status: InboundRow["status"]): void {
    this.store.run("UPDATE inbound SET status = ? WHERE id = ?", status, id);
    const row = status === "failed" ? this.inbound(id) : undefined;
    if (row) this.store.notify("automation", `${row.source} did not finish`, "The turn was interrupted or failed. It will not run again on its own. Check what was already done.", { view: "activity", id });
  }
  /** Tours coupés par la mort du moteur, et événements lus sans lui : la conversation d'un bot peut être rouverte comme une session ordinaire. */
  cut(root: string): void {
    const inbox = new EventInbox(root, () => {});
    // Une boîte illisible ne prouve rien : l'événement attend toujours.
    const spent = (id: string) => { try { return inbox.spent(id); } catch { return false; } };
    for (const { id, status } of this.store.all<InboundRow>("SELECT id, status FROM inbound WHERE status IN ('working', 'waiting')"))
      if (status === "working" || spent(id)) this.settle(id, "failed");
  }

  static activity(row: InboundRow): BotActivity { return { type: "in", id: row.id, at: row.at, source: row.source, text: row.text, status: row.status }; }
}
