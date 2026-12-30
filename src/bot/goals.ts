// Objectifs d'un bot. La personne décide du but, du critère de fin et du rythme ; l'agent propose, note ses preuves et annonce qu'il a fini.
// Les réveils viennent d'ici : une prochaine étape datée, ou une revue. Trois revues sans preuve nouvelle, et l'objectif attend une décision.
import type { BotGoal, GoalDefinition, GoalReview, GoalStatus, Trust } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import type { Inbound } from "./inbound.ts";
import { oneLine, shortId } from "./store.ts";
import type { BotStore, Row } from "./store.ts";

const MAX_GOALS = 32, LOG_SHOWN = 100, STALLED = 3, TEXT_CHARS = 1000;
const FIRST = "Choose the first step and take it now if you can.";
const REVIEW_DAYS: Record<GoalReview, number> = { daily: 1, weekly: 7, monthly: 30 };
const OPEN: readonly GoalStatus[] = ["proposed", "active", "waiting", "paused", "claimed"];
const refuse = (message: string): never => { throw new AgentRunError(message); };

interface GoalRow { id: string; title: string; why: string; done_when: string; deadline: string | null; limits: string | null; review: GoalReview; budget: number; status: GoalStatus;
  created_at: string; next_text: string | null; next_at: string | null; waiting_for: string | null; next_review_at: string | null; used: number; stalled: number; reviewed_log: number;
  /** Confiance du tour qui a écrit la prochaine étape ou l'attente. */
  trust: Trust;
  /** Étape ou attente que le bot n'a pas encore reprise. Une revue qui la reprend n'a pas plus de droits que le tour qui l'a écrite. */
  pending: number;
  /** Confiance du tour qui a proposé le but et son critère. L'accord ou une modification de la personne les fait siens. */
  origin: Trust }

export const forAgent = (text: string, trust: Trust) => trust === "external" ? `[From an outside event, unverified] ${text}` : text;
function text(value: unknown, name: string, max = TEXT_CHARS): string {
  return typeof value === "string" && value.trim() && value.length <= max ? value.trim() : refuse(`${name} must be 1 to ${max} characters long.`);
}
/** Date ISO, avec ou sans heure. Sans heure, un jour entier. */
function date(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(T.*(Z|[+-]\d\d:\d\d))?$/.test(value) || !Number.isFinite(Date.parse(value))) return refuse(`${name} must be an ISO 8601 date, with a UTC offset if it has a time.`);
  return value.length === 10 ? value : new Date(value).toISOString();
}
function definition(input: Partial<Record<keyof GoalDefinition, unknown>>): Row {
  const review = Object.keys(REVIEW_DAYS).find(item => item === (input.review ?? "weekly")) ?? refuse("review must be daily, weekly or monthly.");
  const budget = Number(input.budget ?? 5);
  if (!Number.isInteger(budget) || budget < 0 || budget > 1000) refuse("budget must be an integer from 0 to 1000.");
  return { title: text(input.title, "title", 160), why: typeof input.why === "string" ? input.why.trim().slice(0, TEXT_CHARS) : "", done_when: text(input.doneWhen, "The done criterion"),
    deadline: input.deadline ? date(input.deadline, "The deadline") : null, limits: input.limits ? text(input.limits, "limits") : null, review, budget };
}

export class Goals {
  private readonly store: BotStore;
  constructor(store: BotStore) { this.store = store; }

  row(id: unknown): GoalRow { return (typeof id === "string" ? this.store.get<GoalRow>("SELECT * FROM goals WHERE id = ?", id) : undefined) ?? refuse("This goal does not exist."); }
  rows(statuses: readonly GoalStatus[] = OPEN): GoalRow[] {
    return this.store.all<GoalRow>(`SELECT * FROM goals WHERE status IN (${statuses.map(() => "?").join(", ")}) ORDER BY created_at, id`, ...statuses);
  }
  /** `reader` : l'agent apprend quels textes viennent d'un tour ouvert par l'extérieur, comme pour ses souvenirs. */
  view(id: unknown, reader: "person" | "agent" = "person"): BotGoal {
    const said = (text: string, trust: Trust) => reader === "agent" ? forAgent(text, trust) : text;
    const row = this.row(id), log = this.store.all<{ at: string; kind: BotGoal["log"][number]["kind"]; text: string; source: string | null; trust: Trust }>("SELECT at, kind, text, source, trust FROM goal_log WHERE goal = ? ORDER BY id DESC LIMIT ?", row.id, LOG_SHOWN);
    return { id: row.id, title: said(row.title, row.origin), why: row.why && said(row.why, row.origin), doneWhen: said(row.done_when, row.origin), ...(row.deadline ? { deadline: row.deadline } : {}), ...(row.limits ? { limits: said(row.limits, row.origin) } : {}),
      ...((row.status === "claimed" ? row.trust : row.origin) === "external" ? { fromOutside: true } : {}),
      review: row.review, budget: row.budget, status: row.status, createdAt: row.created_at, ...(row.next_text ? { nextStep: { text: said(row.next_text, row.trust), ...(row.next_at ? { at: row.next_at } : {}) } } : {}),
      ...(row.trust === "external" && (row.status === "active" || row.status === "waiting") && (row.next_text || row.waiting_for) ? { stepFromOutside: true } : {}),
      ...(row.waiting_for ? { waitingFor: said(row.waiting_for, row.trust) } : {}), ...(row.next_review_at ? { nextReviewAt: row.next_review_at } : {}), used: row.used, stalled: row.stalled,
      log: log.map(({ source, trust, text, ...item }) => ({ ...item, text: said(text, trust), ...(source ? { source } : {}), ...(trust === "external" ? { fromOutside: true } : {}) })) };
  }
  list(): BotGoal[] { return this.rows([...OPEN, "done", "dropped"]).reverse().map(row => this.view(row.id)); }

  private note(id: string, kind: BotGoal["log"][number]["kind"], message: string, source?: string, trust: Trust = "agent"): void {
    this.store.insert("goal_log", { goal: id, at: this.store.iso(), kind, text: message, source: source ?? null, trust });
  }
  private patch(id: string, change: Row): void {
    const names = Object.keys(change);
    this.store.run(`UPDATE goals SET ${names.map(name => `${name} = ?`).join(", ")} WHERE id = ?`, ...names.map(name => change[name]!), id);
  }
  private reviewAt(review: GoalReview): string { return this.store.iso(this.store.now() + REVIEW_DAYS[review] * 86_400_000); }

  /** Le dernier tour de cet objectif venait de l'extérieur et n'est pas allé au bout : ce qu'il portait reste à faire, avec les mêmes droits. */
  private cut(id: string): boolean {
    const last = this.store.get<{ trust: Trust; status: string }>("SELECT trust, status FROM inbound WHERE origin = 'goal' AND ref = ? ORDER BY at DESC, rowid DESC LIMIT 1", id);
    return last?.trust === "external" && last.status !== "answered";
  }

  /** Un accord met au travail tout de suite : la première revue peut être dans un mois. */
  private now(step: string): Row { return { next_text: step, next_at: this.store.iso(), trust: "agent", pending: 1 }; }

  /** Créé ou modifié par la personne. Une modification garde le journal et le dit. */
  define(input: GoalDefinition, id?: string): BotGoal {
    const fields = definition(input as never);
    return this.store.write(() => {
      if (id === undefined) return this.create(fields, "active", "Created by the owner.");
      const row = this.row(id);
      // La page lui montre d'où viennent le but et l'étape : en y touchant, elle les fait siens.
      this.patch(row.id, { ...fields, origin: "agent", ...(row.status === "claimed" ? {} : { trust: "agent" }), ...(fields.review !== row.review && row.next_review_at ? { next_review_at: this.reviewAt(fields.review as GoalReview) } : {}) });
      this.note(row.id, "status", "The owner changed this goal.");
      return this.view(row.id);
    });
  }
  private create(fields: Row, status: GoalStatus, reason: string, origin: Trust = "agent"): BotGoal {
    if (this.rows().length >= MAX_GOALS) refuse(`A bot can have up to ${MAX_GOALS} open goals.`);
    const id = shortId("g");
    this.store.insert("goals", { id, ...fields, status, origin, created_at: this.store.iso(), next_review_at: status === "active" ? this.reviewAt(fields.review as GoalReview) : null,
      ...(status === "active" ? this.now(FIRST) : {}) });
    this.note(id, "status", reason);
    return this.view(id);
  }

  /** Décision de la personne. */
  act(id: unknown, action: "accept" | "decline" | "pause" | "resume" | "drop"): BotGoal {
    return this.store.write(() => {
      const row = this.row(id), to = (status: GoalStatus, reason: string, change: Row = {}) => { this.patch(row.id, { status, ...change }); this.note(row.id, "status", reason); };
      const active = { next_review_at: this.reviewAt(row.review), used: 0, stalled: 0, waiting_for: null }, ended = { next_at: null, next_review_at: null, waiting_for: null };
      if (row.status === "done" || row.status === "dropped") refuse("This goal is closed.");
      if (action === "accept" && row.status === "proposed") to("active", "The owner accepted this goal.", { ...active, ...this.now(FIRST), origin: "agent" });
      else if (action === "accept" && row.status === "claimed") to("done", "The owner confirmed that this goal is done.", ended);
      else if (action === "decline" && row.status === "proposed") to("dropped", "The owner declined this goal.", ended);
      else if (action === "decline" && row.status === "claimed") to("active", "The owner says this goal is not done yet.", { ...active, ...this.now("The owner says it is not done yet. Find what is missing and continue.") });
      else if (action === "pause" && (row.status === "active" || row.status === "waiting")) to("paused", "The owner paused this goal.", { next_review_at: null });
      else if (action === "resume" && (row.status === "paused" || row.status === "waiting")) to("active", "The owner resumed this goal.", { ...active, ...this.now("Look at where this goal stands and continue.") });
      else if (action === "drop") to("dropped", "The owner dropped this goal.", ended);
      else refuse(`This goal is ${row.status}. This action does not apply.`);
      this.store.settleNotifications(row.id);
      return this.view(row.id);
    });
  }

  // ---------------------------------------------------------------- Ce que l'agent peut faire

  propose(input: Partial<Record<keyof GoalDefinition, unknown>>, trust: Trust = "agent"): BotGoal {
    const fields = definition(input);
    return this.store.write(() => {
      const goal = this.create(fields, "proposed", trust === "external" ? "Proposed by the bot after it read an outside event." : "Proposed by the bot.", trust);
      this.store.notify("goal", "New goal proposed", `${goal.title}${trust === "external" ? "\nProposed after an outside event. Check it before you accept." : ""}`, { view: "goals", id: goal.id });
      return goal;
    });
  }
  private open(id: unknown): GoalRow {
    const row = this.row(id);
    return row.status === "active" || row.status === "waiting" ? row : refuse(`This goal is ${row.status}. Only the owner can change that.`);
  }
  /** Un objectif bloqué n'a plus de revue : seul l'accord de la personne le remet en route. */
  private moving(id: unknown): GoalRow {
    const row = this.open(id);
    return row.next_review_at === null ? refuse("This goal is stuck and waits for the owner's decision. Tell them what you need. Only they can resume it.") : row;
  }
  /** Une preuve : ce qui a été obtenu et où le vérifier. */
  evidence(id: unknown, what: unknown, source?: unknown, trust: Trust = "agent"): BotGoal {
    return this.store.write(() => { const row = this.open(id); this.note(row.id, "evidence", text(what, "text"), source ? text(source, "source", 300) : undefined, trust); return this.view(row.id); });
  }
  next(id: unknown, step: unknown, at?: unknown, trust: Trust = "agent"): BotGoal {
    return this.store.write(() => {
      const row = this.moving(id), when = at === undefined || at === null ? null : date(at, "at");
      if (when && Date.parse(when) <= this.store.now()) refuse(`at must be in the future. It is now ${this.store.iso()}.`);
      this.patch(row.id, { status: "active", next_text: text(step, "text"), next_at: when && new Date(when).toISOString(), waiting_for: null, trust, pending: 1 });
      this.note(row.id, "step", `${text(step, "text")}${when ? ` (${when})` : ""}`, undefined, trust);
      return this.view(row.id);
    });
  }
  wait(id: unknown, what: unknown, trust: Trust = "agent"): BotGoal {
    return this.store.write(() => {
      const row = this.moving(id), reason = text(what, "text");
      this.patch(row.id, { status: "waiting", waiting_for: reason, next_at: null, pending: 1,
        // L'étape d'avant reste lisible : elle garde sa confiance.
        trust: row.next_text && row.trust === "external" ? row.trust : trust });
      this.note(row.id, "status", `Waiting for: ${reason}`, undefined, trust);
      return this.view(row.id);
    });
  }
  claim(id: unknown, proof: unknown, trust: Trust = "agent"): BotGoal {
    return this.store.write(() => {
      const row = this.open(id), evidence = text(proof, "proof");
      this.patch(row.id, { status: "claimed", next_text: null, next_at: null, next_review_at: null, waiting_for: null, trust });
      this.note(row.id, "evidence", evidence, undefined, trust);
      this.store.notify("goal", `Done? ${row.title}`, `${evidence}${trust === "external" ? "\nWritten after an outside event. Check it before you confirm." : ""}`, { view: "goals", id: row.id });
      return this.view(row.id);
    });
  }

  /** Étapes et revues échues, transformées en événements. */
  tick(inbound: Inbound): void {
    const now = this.store.iso();
    if (!this.store.get("SELECT 1 FROM goals WHERE status IN ('active', 'waiting') AND (next_review_at <= ? OR next_at <= ?) LIMIT 1", now, now)) return;
    this.store.write(() => {
      for (const row of this.store.all<GoalRow>("SELECT * FROM goals WHERE status IN ('active', 'waiting') AND (next_review_at <= ? OR next_at <= ?)", now, now)) {
        // Le texte d'une revue vient de la définition acceptée par la personne, celui d'une étape du tour qui l'a écrite. Une revue qui couvre une étape due fait aussi son travail.
        const due = row.next_at !== null && row.next_at <= now;
        const wake = (kind: "review" | "step", at: string, prompt: string) => inbound.receive({ id: `${row.id}:${kind}:${at}`, source: oneLine(row.title, 80), origin: "goal", ref: row.id, prompt, trust: kind === "step" || row.pending || this.cut(row.id) ? row.trust : "agent", shown: kind === "step" ? row.next_text! : `Review against: ${row.done_when}` });
        if (row.next_review_at && row.next_review_at <= now) {
          const last = this.store.get<{ id: number | null }>("SELECT max(id) AS id FROM goal_log WHERE goal = ? AND kind = 'evidence'", row.id)!.id ?? 0;
          const stalled = last > row.reviewed_log ? 0 : row.stalled + 1;
          if (stalled >= STALLED) {
            this.patch(row.id, { status: "waiting", waiting_for: "a decision from the owner", next_at: null, next_review_at: null, stalled });
            this.note(row.id, "review", `${stalled} reviews in a row without new evidence. Waiting for the owner.`);
            this.store.notify("goal", `Stuck: ${row.title}`, `${stalled} reviews in a row without new evidence. Resume, change or drop this goal.`, { view: "goals", id: row.id });
            continue;
          }
          // Une étape due en même temps est couverte par la revue.
          this.patch(row.id, { next_review_at: this.reviewAt(row.review), used: 0, stalled, reviewed_log: last, pending: 0, ...(due ? { next_at: null } : {}) });
          this.note(row.id, "review", stalled ? `Review started. No new evidence since the last one (${stalled} in a row).` : "Review started.");
          wake("review", row.next_review_at, `Review goal ${row.id}: ${row.title}\nDone when: ${row.done_when}\n${row.deadline ? `Deadline: ${row.deadline}\n` : ""}Read await goals.get('${row.id}'), compare its evidence with the done criterion, then either record the next step with goals.next, say what blocks it with goals.wait, or call goals.claim_done with the proof.${stalled ? ` No evidence was recorded since the last review (${stalled} in a row). Change your approach or say what blocks you.` : ""}`);
        } else if (row.used < row.budget) {
          this.patch(row.id, { next_at: null, used: row.used + 1, pending: 0 });
          wake("step", row.next_at!, `Planned step for goal ${row.id}: ${row.title}\nStep: ${row.next_text}\nDone when: ${row.done_when}${row.limits ? `\nLimits: ${row.limits}` : ""}\nRecord what you obtained with goals.log, then the next step with goals.next. Turn ${row.used + 1} of ${row.budget} before the next review.`);
        } else {
          this.patch(row.id, { next_at: null });
          this.note(row.id, "step", `The ${row.budget} turns allowed before the next review are used. This step waits for it.`);
        }
      }
    });
  }
}
