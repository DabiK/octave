// Sessions qu'un bot lance pour travailler à sa place : des sessions ordinaires, que la personne voit et ouvre dans Octave. L'agent
// demande, le service lance et suit. Le réveil est écrit avec le changement d'état : ni oublié, ni redit après une coupure.
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { BotSession, Trust } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { EFFORT_LEVELS } from "../models.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { Inbound } from "./inbound.ts";
import { oneLine, shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

const MISSION_CHARS = 32_000, REPLY_CHARS = 40_000, TOLD_CHARS = 6000, LISTED = 50, STARTED = 200;
const refuse = (message: string): never => { throw new AgentRunError(message); };

/** `starting` : un message attend de partir. `working` : son tour est ouvert. `done`, `failed` : son tour est fini. `stopped` : arrêtée ou coupée. Les trois derniers se poursuivent par un message. */
export type SessionState = "starting" | "working" | "done" | "failed" | "stopped";
const OPEN: readonly SessionState[] = ["starting", "working"];
interface Question { id: string; text: string; options: string[] }
export interface SessionRow { id: string; created_at: string; changed_at: string; title: string; mission: string; folder: string; model: string | null; effort: string | null; status: SessionState;
  /** Session d'Octave, la dernière reprise. Absente tant qu'elle n'a pas démarré. */ session: string | null;
  /** La dernière dont un tour a fini : sa conversation est enregistrée. */ saved: string | null;
  questions: string; reply: string | null; problem: string | null;
  /** La plus basse des confiances des tours qui lui ont écrit : ce qu'elle rapporte n'en vaut pas plus. */ trust: Trust;
  /** Réveils déjà écrits, et le dernier. */ wakes: number; event: string | null }
/** `id` : celui de la demande au moteur. Une demande renvoyée après une coupure n'ouvre pas un second tour. */
export interface SessionOrder { seq: number; id: string; session: string; kind: "send" | "answer" | "stop"; text: string | null; question: string | null }

const questions = (row: SessionRow) => JSON.parse(row.questions) as Question[];
const cut = (text: string, max: number, rest: string) => text.length > max ? `${text.slice(0, max)}\n[${text.length - max} more characters. ${rest}]` : text;
export const sessionState = (row: SessionRow): BotSession["status"] => row.status === "working" && questions(row).length ? "asking" : row.status;

export class BotSessions {
  private readonly store: BotStore;
  private readonly inbound: Inbound;
  private readonly mask: (text: string) => string;
  constructor(store: BotStore, mask: (text: string) => string = text => text) { this.store = store; this.inbound = new Inbound(store); this.mask = mask; }

  row(id: unknown): SessionRow { return (typeof id === "string" ? this.store.get<SessionRow>("SELECT * FROM sessions WHERE id = ?", id) : undefined) ?? refuse("This session does not exist."); }
  open(): SessionRow[] { return this.store.all<SessionRow>(`SELECT * FROM sessions WHERE status IN (${OPEN.map(() => "?").join(", ")}) ORDER BY created_at, id`, ...OPEN); }
  /** De la plus récente à la plus ancienne ; celles qui travaillent y sont toujours. */
  rows(): SessionRow[] {
    return this.store.all<SessionRow>(`SELECT * FROM sessions WHERE status IN ('starting', 'working') OR id IN (SELECT id FROM sessions ORDER BY changed_at DESC, id DESC LIMIT ${LISTED}) ORDER BY changed_at DESC, id DESC`);
  }
  view(row: SessionRow): BotSession {
    const [question] = questions(row);
    return { id: row.id, title: row.title, folder: row.folder, status: sessionState(row), createdAt: row.created_at, changedAt: row.changed_at, ...(row.session ? { sessionId: row.session } : {}),
      ...(question ? { question: question.text } : {}), ...(row.reply ? { reply: oneLine(row.reply, 300) } : {}), ...(row.problem ? { problem: row.problem } : {}), ...(row.trust === "external" ? { fromOutside: true } : {}) };
  }
  /** Ce que lit l'agent. `full` : la mission et toute la réponse. */
  forAgent(row: SessionRow, full = false): Record<string, unknown> {
    const asked = questions(row);
    return { id: row.id, title: row.title, folder: row.folder, status: sessionState(row), changed_at: row.changed_at, ...(asked.length ? { questions: asked } : {}), ...(row.problem ? { problem: row.problem } : {}),
      ...(full ? { mission: row.mission, reply: row.reply, session: row.session } : {}), ...(row.trust === "external" ? { trust: row.trust } : {}) };
  }

  private patch(id: string, change: Partial<Omit<SessionRow, "id">>): void {
    const row = { ...change, changed_at: this.store.iso() };
    this.store.run(`UPDATE sessions SET ${Object.keys(row).map(name => `${name} = ?`).join(", ")} WHERE id = ?`, ...Object.values(row), id);
  }

  // ---------------------------------------------------------------- Demandes de l'agent

  private text(value: unknown, name: string): string {
    if (typeof value !== "string" || !value.trim() || value.length > MISSION_CHARS) return refuse(`${name} must be 1 to ${MISSION_CHARS} characters long.`);
    if (maskCredentialPatterns(value) !== value || this.mask(value) !== value) return refuse(`${name} refuses passwords, keys and tokens. A session reads the project's own configuration.`);
    return value.trim();
  }
  /** Place prise par les sessions qui travaillent. La personne règle le nombre. */
  private room(): void {
    const { sessions: max } = this.store.settings, open = this.open();
    if (max === 0) refuse("The person turned off the sessions you start. Do the work yourself or ask them.");
    if (open.length >= max) refuse(`${open.length} of your sessions are already open, the most the person allows: ${open.map(row => `${row.id} “${row.title}”`).join(", ")}. Wait for one to finish or stop one.`);
  }
  private order(session: string, kind: SessionOrder["kind"], text: string | null = null, question: string | null = null): void {
    this.store.insert("session_orders", { id: randomUUID(), session, at: this.store.iso(), kind, text, question });
  }

  /** `home` : dossier du bot, d'où partent les chemins relatifs. */
  start(input: { mission: unknown; folder?: unknown; title?: unknown; model?: unknown; effort?: unknown }, home: string, trust: Trust): SessionRow {
    const mission = this.text(input.mission, "The mission"), given = input.folder ?? "";
    if (typeof given !== "string") return refuse("folder must be the path of an existing directory.");
    const folder = resolve(home, given === "~" ? homedir() : given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) refuse(`This folder does not exist: ${folder}`);
    const model = input.model ?? null, effort = input.effort ?? null;
    if (model !== null && (typeof model !== "string" || !/^[a-z0-9][\w.-]*\/\S{1,127}$/.test(model))) refuse("model must look like 'provider/model'.");
    if (effort !== null && !EFFORT_LEVELS.some(level => level === effort)) refuse(`effort must be one of ${EFFORT_LEVELS.join(", ")}.`);
    // Un caractère de contrôle ferait refuser le nom de la session.
    const title = oneLine((typeof input.title === "string" && input.title.trim() || mission).replace(/[\x00-\x1f\x7f]+/g, " "), 80);
    return this.store.write(() => {
      this.room();
      const id = shortId("s"), at = this.store.iso();
      this.store.insert("sessions", { id, created_at: at, changed_at: at, title, mission, folder, model: model as string | null, effort: effort as string | null, status: "starting", trust });
      this.order(id, "send", mission);
      return this.row(id);
    });
  }

  /** Répond à sa question s'il y en a une, la corrige si elle travaille, la poursuit sinon. */
  send(id: unknown, message: unknown, question: unknown, trust: Trust): SessionRow {
    const text = this.text(message, "The message");
    return this.store.write(() => {
      const row = this.row(id), asked = questions(row), target = question === undefined || question === null ? asked[0] : asked.find(item => item.id === question) ?? refuse("This question is no longer waiting.");
      if (!OPEN.includes(row.status)) this.room();
      this.order(row.id, target ? "answer" : "send", text, target?.id);
      this.patch(row.id, { ...(target ? { questions: JSON.stringify(asked.filter(item => item !== target)) } : {}), ...(OPEN.includes(row.status) ? {} : { status: "starting", problem: null }),
        ...(trust === "external" ? { trust } : {}) });
      return this.row(row.id);
    });
  }

  /** Ce qui n'est pas parti ne partira plus. Sa conversation reste. */
  halt(id: unknown): SessionRow {
    return this.store.write(() => {
      const row = this.row(id);
      if (!OPEN.includes(row.status)) return row;
      this.store.run("DELETE FROM session_orders WHERE session = ?", row.id);
      this.order(row.id, "stop");
      this.patch(row.id, { status: "stopped", questions: "[]", problem: null });
      return this.row(row.id);
    });
  }

  /** La personne l'arrête dans la page. Le bot l'attendait : il l'apprend. */
  dismiss(id: unknown): SessionRow {
    return this.store.write(() => {
      const row = this.row(id);
      if (!OPEN.includes(row.status)) refuse("This session is not working.");
      this.store.run("DELETE FROM session_orders WHERE session = ?", row.id);
      this.order(row.id, "stop");
      this.wake(row, { status: "stopped", questions: "[]", problem: "You stopped it." }, "was stopped by the person. Do not start it again unless they ask.", "Stopped by you.");
      return this.row(row.id);
    });
  }

  // ---------------------------------------------------------------- Suivi par le service

  /** Sessions d'Octave ouvertes par ce bot, les plus récentes d'abord. */
  started(): string[] { return this.store.all<{ session: string }>(`SELECT session FROM sessions WHERE session IS NOT NULL ORDER BY changed_at DESC LIMIT ${STARTED}`).map(row => row.session); }
  /** La première demande en attente de chaque session. */
  orders(): SessionOrder[] { return this.store.all<SessionOrder>("SELECT * FROM session_orders WHERE seq IN (SELECT min(seq) FROM session_orders GROUP BY session) ORDER BY seq"); }
  /** Son moteur la sert sous cet identifiant : écrit avant l'envoi, une coupure reprend la bonne conversation. */
  opened(id: string, session: string): void { this.store.write(() => this.patch(id, { session })); }
  carried(order: SessionOrder): void {
    this.store.write(() => {
      this.store.run("DELETE FROM session_orders WHERE seq = ?", order.seq);
      if (order.kind === "send") this.store.run("UPDATE sessions SET status = 'working' WHERE id = ? AND status = 'starting'", order.session);
    });
  }

  private wake(row: SessionRow, change: Partial<SessionRow>, prompt: string, shown: string): void {
    const wakes = row.wakes + 1, event = `${row.id}:${wakes}`;
    this.patch(row.id, { ...change, wakes, event });
    this.inbound.receive({ id: event, source: row.title, origin: "session", ref: row.id, prompt: `Session ${row.id} “${row.title}” ${prompt}`, shown, trust: row.trust });
  }
  /** Faux si le bot l'a arrêtée entre-temps : il n'attend plus rien d'elle. */
  private during(id: string, work: (row: SessionRow) => void): void { this.store.write(() => { const row = this.store.get<SessionRow>("SELECT * FROM sessions WHERE id = ?", id); if (row && OPEN.includes(row.status)) work(row); }); }

  asked(id: string, question: Question): void {
    this.during(id, row => {
      const known = questions(row);
      if (known.some(item => item.id === question.id)) return;
      const options = question.options.length ? `\nOptions: ${question.options.join(" / ")}` : "";
      this.wake(row, { questions: JSON.stringify([...known, { id: question.id, text: question.text, options: question.options }]) },
        `asks (${question.id}): ${question.text}${options}\nIt waits. Answer with await sessions.send('${row.id}', 'answer', question='${question.id}').`, `Asks: ${question.text}`);
    });
  }
  /** La personne a répondu dans la session, ou la question a expiré. */
  answered(id: string, question: string): void {
    this.during(id, row => { const left = questions(row).filter(item => item.id !== question); if (left.length !== questions(row).length) this.patch(row.id, { questions: JSON.stringify(left) }); });
  }
  finished(id: string, reply: string): void {
    this.during(id, row => this.wake(row, { status: this.next(row), questions: "[]", problem: null, reply: reply.slice(0, REPLY_CHARS), saved: row.session },
      `finished its turn. Its answer:\n${cut(reply.trim() || "[Empty answer]", TOLD_CHARS, `(await sessions.get('${row.id}')).reply has them`)}`, reply.trim() || "Finished."));
  }
  /** Un message écrit pendant la fin de son tour attend encore : elle n'a pas fini. */
  private next(row: SessionRow): SessionState { return this.store.get("SELECT 1 FROM session_orders WHERE session = ? AND kind = 'send'", row.id) ? "starting" : "done"; }
  /** `stopped` : son moteur n'est plus là. */
  failed(id: string, reason: string, status: "failed" | "stopped" = "failed"): void {
    this.during(id, row => {
      this.store.run("DELETE FROM session_orders WHERE session = ?", row.id);
      this.wake(row, { status, questions: "[]", problem: reason }, `did not finish: ${reason}${row.session ? ` Its conversation and files are kept. await sessions.send('${row.id}', 'message') continues it.` : ""}`, reason);
    });
  }
  /** La personne a parlé elle-même à cette session, après la fin du travail demandé. */
  heard(id: string, reply: string): void { this.store.write(() => this.store.run("UPDATE sessions SET reply = ?, saved = session WHERE id = ? AND status NOT IN ('starting', 'working')", reply.slice(0, REPLY_CHARS), id)); }
  /** Au démarrage du service : aucun moteur n'a survécu. Une session dont la demande n'est pas partie sera simplement lancée. */
  recover(): void {
    for (const row of this.open()) if (row.status === "working") this.failed(row.id, "Octave restarted during its turn.", "stopped");
  }
}
