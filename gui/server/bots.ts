// Bots persistants du service : il garde leur moteur ouvert, sonne leurs échéances, reçoit leurs hooks, envoie leurs messages et
// lance leurs passages de mémoire. Une page ne lui parle que par `request`. Chaque bot a son dossier privé et sa base.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { AgentRunError } from "../../src/agent-run.ts";
import { Consolidation } from "../../src/bot/consolidation.ts";
import type { Ask } from "../../src/bot/consolidation.ts";
import { Goals } from "../../src/bot/goals.ts";
import { Inbound } from "../../src/bot/inbound.ts";
import { factView, Memory } from "../../src/bot/memory.ts";
import type { Origin } from "../../src/bot/memory.ts";
import { Outbox } from "../../src/bot/outbox.ts";
import { BotStore, DEFAULT_SETTINGS, oneLine } from "../../src/bot/store.ts";
import type { Row } from "../../src/bot/store.ts";
import { publish } from "../../src/execution-store.ts";
import type { BotDetail, BotNotification, BotReply, BotRequest, BotSettings, BotState, BotSummary, NotificationKind } from "../bot-contract.ts";
import { resolveFolder, sessionDefaults } from "./home.ts";
import { choiceFlags } from "./launch.ts";

export const MAX_BOTS = 8;
const TICK_MS = 1000, WATCH_MS = 25_000, SOUL_CHARS = 8000, NOTIFICATIONS = 50, RECENT = 200;
/** Attentes avant de relancer un moteur sorti de lui-même. Au-delà, la personne décide. Un moteur qui a tenu repart de zéro. */
const RETRY_MS = [5_000, 30_000, 120_000], STEADY_MS = 600_000;
/** Un hook emballé ne doit pas remplir la file ni payer des centaines de tours. */
const HOOK_BYTES = 256 * 1024, HOOKS_PER_MINUTE = 60, HOOKS_WAITING = 50;
/** Refus du moteur qui disent que la session enregistrée n'est plus lisible. */
const LOST = /Cannot resume|Unknown session|No saved session|session lineage\./;
const KINDS: readonly NotificationKind[] = ["message", "approval", "goal", "memory", "automation", "error"];
const OWNER: Origin = { trust: "owner", author: "owner", label: "Written by you" };
const refuse = (message: string): never => { throw new AgentRunError(message); };

export interface BotEngine { id: string; stop(): Promise<void> }
export interface BotsOptions {
  settings: string;
  /** Clés et réglages que liront les moteurs, pour annoncer leur modèle par défaut. */
  envFile?: string;
  /** Lance un moteur. `ended` reçoit `true` si son arrêt a été demandé hors d'ici. */
  launch(folder: string, flags: readonly string[], ended: (requested: boolean) => void): Promise<BotEngine>;
  /** Appel sans outil d'un modèle, pour la consolidation. */
  ask(model: string, ...call: Parameters<Ask>): ReturnType<Ask>;
  /** Étapes et identifiants, jamais un texte. */
  trace?(line: string): void;
  now?: () => number; fetch?: typeof fetch; tickMs?: number; retryMs?: readonly number[]; watchMs?: number;
}
interface Bot {
  id: string; directory: string; store: BotStore; memory: Memory; goals: Goals; inbound: Inbound; outbox: Outbox; consolidation: Consolidation;
  engine?: BotEngine; startedAt?: number; starting?: Promise<void>; stopping?: Promise<void>; problem?: string;
  failures: number; retryAt?: number; /** Réglages lus au lancement seulement, changés depuis. */ restart?: boolean;
  revision: string; seen: number; last?: BotSummary; flushing?: Promise<void>; removed?: true;
}
type Fresh = BotReply<"watch">["fresh"][number];
interface NotificationRow { seq: number; id: string; at: string; kind: NotificationKind; title: string; text: string; read: number; view: string | null; ref: string | null }
const notification = (row: NotificationRow): BotNotification => ({ id: row.id, at: row.at, kind: row.kind, title: row.title, text: row.text, read: !!row.read,
  ...(row.view ? { target: { view: row.view as NonNullable<BotNotification["target"]>["view"], ...(row.ref ? { id: row.ref } : {}) } } : {}) });

/** `HH:MM` dans le fuseau du bot, bornes comprises au début et exclues à la fin ; la plage peut passer minuit. */
export function quiet({ notifications: { quiet: range }, timezone }: BotSettings, now: number): boolean {
  if (!range) return false;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return range.from <= range.to ? time >= range.from && time < range.to : time >= range.from || time < range.to;
}

/** Forme d'une demande avant toute lecture : une page fautive reçoit un refus clair, pas une erreur de JavaScript. */
function checkShape(request: Record<string, unknown>): void {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const field = ({ create: "settings", update: "change", automation: "draft", goal: "definition" } as Record<string, string>)[String(request.action)], { ids } = request;
  if (field) {
    const value = request[field];
    if (!record(value) || ["consolidation", "notifications", "trigger"].some(name => value[name] !== undefined && !record(value[name]))) refuse("Invalid request.");
  }
  if (ids !== undefined && !(Array.isArray(ids) && ids.every(id => typeof id === "string"))) refuse("Invalid request.");
}

/** Réglages reçus d'une page : chaque valeur est vérifiée, un champ absent garde la sienne. */
export function settingsChange(current: BotSettings, change: Partial<BotSettings>): BotSettings {
  const next = { ...current }, clock = (value: unknown) => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : refuse("Times must look like 03:00.");
  const flag = (value: unknown, known: boolean) => value === undefined ? known : typeof value === "boolean" ? value : refuse("Invalid setting.");
  const model = (value: unknown) => { if (value !== "") choiceFlags([], { model: String(value) }); return String(value); };
  if (change.name !== undefined) next.name = (typeof change.name === "string" && oneLine(change.name, 60)) || refuse("Give the bot a name.");
  if (change.soul !== undefined) next.soul = typeof change.soul === "string" && change.soul.length <= SOUL_CHARS ? change.soul : refuse(`The identity can have up to ${SOUL_CHARS} characters.`);
  if (change.model !== undefined) next.model = model(change.model);
  if (change.effort !== undefined) { if (change.effort !== "") choiceFlags([], { effort: String(change.effort) }); next.effort = String(change.effort); }
  if (change.timezone !== undefined) {
    try { new Intl.DateTimeFormat("en", { timeZone: change.timezone }); } catch { refuse("Unknown time zone."); }
    next.timezone = String(change.timezone);
  }
  if (change.recall !== undefined) next.recall = Number.isInteger(change.recall) && change.recall >= 0 && change.recall <= 20 ? change.recall : refuse("Recall must be from 0 to 20 memories.");
  if (change.consolidation !== undefined) {
    const { consolidation: known } = current, wanted = change.consolidation;
    next.consolidation = { model: wanted.model === undefined ? known.model : model(wanted.model), time: wanted.time === undefined ? known.time : clock(wanted.time),
      nightly: flag(wanted.nightly, known.nightly), weekly: flag(wanted.weekly, known.weekly), monthly: flag(wanted.monthly, known.monthly) };
  }
  if (change.notifications !== undefined) {
    const { notifications: known } = current, wanted = change.notifications, range = "quiet" in wanted ? wanted.quiet : known.quiet;
    if (wanted.muted !== undefined && !(Array.isArray(wanted.muted) && wanted.muted.every(kind => KINDS.includes(kind)))) refuse("Unknown notification type.");
    next.notifications = { desktop: flag(wanted.desktop, known.desktop), muted: [...new Set(wanted.muted ?? known.muted)], ...(range ? { quiet: { from: clock(range.from), to: clock(range.to) } } : {}) };
  }
  if (change.outbox !== undefined) next.outbox = change.outbox === "ask" || change.outbox === "allow" ? change.outbox : refuse("Unknown outbox setting.");
  return next;
}

export class Bots {
  private readonly root: string;
  private readonly bots = new Map<string, Bot>();
  private readonly options: BotsOptions;
  private readonly now: () => number;
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  /** Part de l'heure du service : une page ouverte avant son redémarrage voit une révision plus ancienne, jamais une égale. */
  private revision: number;
  private readonly watchers = new Set<() => void>();
  private readonly recent: { revision: number; item: Fresh; read: () => boolean }[] = [];
  private server?: Server;
  private listening?: Promise<void>;
  private port?: number;
  private readonly calls = new Map<string, number[]>();

  constructor(options: BotsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.revision = Date.now();
    this.root = join(options.settings, "bots");
  }

  /** Ouvre les bots connus et relance ceux que la personne n'a pas arrêtés. Un bot illisible n'empêche pas les autres. */
  async start(): Promise<void> {
    for (const id of existsSync(this.root) ? readdirSync(this.root).filter(name => /^b_[0-9a-f]{12}$/.test(name)).sort() : []) {
      try {
        const bot = this.load(id);
        bot.outbox.recover();
        bot.consolidation.recover();
      } catch { this.trace(`${id} unreadable`); }
    }
    await this.listen();
    for (const bot of this.bots.values()) if (this.wanted(bot)) this.keep(bot);
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? TICK_MS);
    this.timer.unref();
  }

  private trace(line: string): void { this.options.trace?.(`bot ${line}`); }
  /** La base d'un bot peut échouer à tout moment, disque plein par exemple. Ni les autres bots ni les sessions ne doivent en souffrir. */
  private guard(bot: Bot, step: string, work: () => void): void {
    try { work(); } catch (error) { this.trace(`${bot.id} ${step} failed (${(error as NodeJS.ErrnoException).code ?? "error"})`); }
  }

  private load(id: string, create = false): Bot {
    const directory = join(this.root, id), store = new BotStore(directory, { create, now: this.now });
    const bot: Bot = { id, directory, store, memory: new Memory(store), goals: new Goals(store), inbound: new Inbound(store), outbox: new Outbox(store),
      consolidation: new Consolidation(store, (...call) => this.options.ask(this.passModel(bot), ...call)), failures: 0, revision: store.revision,
      seen: store.get<{ seq: number | null }>("SELECT max(seq) AS seq FROM notifications")!.seq ?? 0 };
    this.bots.set(id, bot);
    return bot;
  }

  private find(id: unknown): Bot { return (typeof id === "string" ? this.bots.get(id) : undefined) ?? refuse("This bot does not exist."); }
  private wanted(bot: Bot): boolean { return bot.store.meta("wanted") !== "stopped"; }
  /** Un réglage vide suit le choix par défaut d'Octave du moment, dans l'ordre du moteur. */
  private choice(bot: Bot): { model: string; effort: string } {
    const { model, effort } = bot.store.settings, standard = sessionDefaults({ settings: this.options.settings, ...(this.options.envFile ? { envFile: this.options.envFile } : {}) });
    return { model: model || standard.model, effort: effort || standard.effort };
  }
  private model(bot: Bot): string { return this.choice(bot).model; }
  private passModel(bot: Bot): string { return bot.store.settings.consolidation.model || this.model(bot); }

  // ---------------------------------------------------------------- Moteur

  /** Lance le moteur, ou attend celui qui démarre. */
  private launch(bot: Bot): Promise<void> {
    if (bot.engine && !bot.stopping) return Promise.resolve();
    return bot.starting ??= this.boot(bot).finally(() => { bot.starting = undefined; this.changed(); });
  }

  /** Lancement sans personne qui attend : un échec est retenté, comme un moteur qui tombe. */
  private keep(bot: Bot): void { this.launch(bot).catch(() => this.guard(bot, "retry", () => { if (!this.stop.signal.aborted && !bot.removed && !bot.stopping && this.wanted(bot)) { this.crashed(bot, bot.problem); this.changed(); } })); }

  private async boot(bot: Bot): Promise<void> {
    await bot.stopping;
    if (this.stop.signal.aborted || bot.removed) return refuse("Octave is shutting down.");
    if (!this.wanted(bot)) return refuse("This bot was stopped.");
    bot.retryAt = bot.problem = undefined;
    bot.restart = false;
    this.changed();
    try {
      const settings = bot.store.settings, own = join(bot.directory, "home");
      if (!settings.folder) mkdirSync(own, { recursive: true, mode: 0o700 });
      const folder = await resolveFolder(settings.folder || own), session = bot.store.meta("session");
      const flags = ["--bot", bot.directory, ...choiceFlags([], this.choice(bot))];
      try { await this.engine(bot, folder, [...flags, ...(session ? ["--resume", session] : [])]); }
      catch (error) {
        // Une session encore tenue par un moteur qui finit de sauvegarder, un délai ou un accès refusé ne coûtent pas la conversation.
        if (!session || !LOST.test(error instanceof Error ? error.message : "") || this.stop.signal.aborted || !this.wanted(bot)) throw error;
        // La conversation est perdue, pas la mémoire : c'est ce qui fait la continuité du bot.
        this.trace(`${bot.id} could not resume its session`);
        await this.engine(bot, folder, flags);
        // Un bot à qui personne n'a encore parlé n'a rien à reprendre.
        if (bot.store.get("SELECT 1 FROM exchanges LIMIT 1")) bot.store.notify("error", "New conversation", "The previous conversation could not be resumed. The memory, goals and automations are intact.", { view: "conversation" });
      }
      this.trace(`${bot.id} started`);
    } catch (error) {
      bot.problem = error instanceof Error ? error.message : "The engine did not start.";
      this.trace(`${bot.id} did not start`);
      throw error;
    }
  }

  private async engine(bot: Bot, folder: string, flags: readonly string[]): Promise<void> {
    let ended = false, current: BotEngine | undefined;
    current = await this.options.launch(folder, flags, requested => {
      ended = true;
      if (!current || bot.engine !== current) return;
      bot.engine = undefined;
      // Un moteur qui a tenu assez longtemps rend tous ses essais au bot. Un lancement raté, jamais.
      if (this.now() - bot.startedAt! > STEADY_MS) bot.failures = 0;
      if (this.stop.signal.aborted || bot.stopping || bot.removed) return;
      this.guard(bot, "engine end", () => {
        // `octave service stop SESSION` : la personne l'a arrêté elle-même.
        if (requested) bot.store.setMeta("wanted", "stopped");
        else this.crashed(bot);
      });
      this.changed();
    });
    if (ended) throw new AgentRunError("The engine stopped just after starting.");
    bot.engine = current;
    bot.startedAt = this.now();
  }

  private crashed(bot: Bot, reason = "The engine stopped."): void {
    const delays = this.options.retryMs ?? RETRY_MS;
    const delay = delays[bot.failures++];
    this.trace(`${bot.id} engine ended, ${delay === undefined ? "giving up" : `retry in ${delay} ms`}`);
    // L'essai suivant est fixé avant toute écriture : une base en panne ne l'annule pas.
    bot.problem = `${reason} ${delay === undefined ? "It failed several times in a row. Start the bot again to retry." : "It will restart shortly."}`;
    if (delay !== undefined) bot.retryAt = this.now() + delay;
    bot.store.setMeta("busy", undefined);
    if (delay !== undefined) return;
    bot.store.notify("error", `${bot.store.settings.name} stopped`, bot.problem);
  }

  /** Arrête le moteur, qui sauvegarde sa session. */
  private halt(bot: Bot): Promise<void> {
    return bot.stopping ??= (async () => {
      try {
        await bot.starting?.catch(() => { /* Dit dans l'état du bot. */ });
        const { engine } = bot;
        await engine?.stop();
        if (bot.engine === engine) bot.engine = undefined;
        bot.retryAt = bot.problem = undefined;
      } finally { bot.stopping = undefined; }
      this.changed();
    })();
  }

  private state(bot: Bot): BotState {
    // Un moteur met parfois du temps à sauvegarder : le dire encore au repos ferait rouvrir, donc relancer, le bot qu'on arrête.
    if (!this.wanted(bot)) return "stopped";
    if (bot.starting || bot.stopping) return "starting";
    if (bot.engine) return bot.store.meta("problem") ? "error" : bot.store.meta("busy") ? "working" : "idle";
    return bot.problem ? "error" : "starting";
  }

  // ---------------------------------------------------------------- Battement

  private tick(): void {
    for (const bot of this.bots.values()) {
      this.guard(bot, "tick", () => this.beat(bot));
    }
    this.changed();
  }

  private beat(bot: Bot): void {
    const running = this.wanted(bot), idle = bot.store.meta("busy") === undefined;
    if (bot.retryAt !== undefined && this.now() >= bot.retryAt && running) { bot.retryAt = undefined; this.keep(bot); }
    // Arrêté, il ne sonne pas : ses échéances passées arriveront en un seul événement à son retour.
    if (running) {
      bot.inbound.tick();
      bot.goals.tick(bot.inbound);
      this.deposit(bot);
      if (idle && !bot.consolidation.active) {
        const [kind, ...later] = bot.consolidation.due();
        if (kind) void [kind, ...later].reduce((done, next) => done.then(async () => { if (!this.stop.signal.aborted) await bot.consolidation.run(next, { signal: this.stop.signal }); }), Promise.resolve()).catch(() => this.trace(`${bot.id} memory pass failed`));
      }
    }
    if (bot.restart && idle && bot.engine && !bot.stopping) this.relaunch(bot);
    // Un accord donné part même si le bot est arrêté : la personne vient de le demander.
    bot.flushing ??= bot.outbox.flush(this.options.fetch, this.stop.signal).catch(() => this.trace(`${bot.id} outbox failed`)).finally(() => { bot.flushing = undefined; });
  }

  private relaunch(bot: Bot): void { bot.restart = false; void this.halt(bot).then(() => { if (this.wanted(bot)) this.keep(bot); }, () => {}).catch(() => this.trace(`${bot.id} did not stop`)); }

  private deposit(bot: Bot): void {
    const inbox = bot.store.meta("inbox");
    if (!inbox) return;
    if (existsSync(inbox)) { bot.inbound.deposit(inbox); return; }
    // La personne a supprimé la conversation : la suivante recevra ce qui attend. Un disque débranché emporte tout le dossier, pas une seule session.
    if (bot.engine || !existsSync(dirname(inbox))) return;
    this.forgetSession(bot);
  }
  private forgetSession(bot: Bot): void {
    bot.store.write(() => { for (const key of ["session", "inbox", "shown", "fresh"]) bot.store.setMeta(key, undefined); bot.inbound.redeposit(); });
  }

  /** Une base a changé, par ce service ou par un moteur : les pages en attente reçoivent la nouvelle liste. */
  private changed(): void {
    let moved = false;
    for (const bot of this.bots.values()) this.guard(bot, "read", () => {
      const { revision } = bot.store, state = this.state(bot), mark = `${revision} ${state} ${bot.problem ?? ""}`;
      if (mark === bot.revision) return;
      bot.revision = mark;
      moved = true;
    });
    if (!moved) return;
    this.revision++;
    for (const bot of this.bots.values()) this.guard(bot, "read", () => {
      const rows = bot.store.all<NotificationRow>("SELECT * FROM notifications WHERE seq > ? ORDER BY seq", bot.seen);
      if (!rows.length) return;
      const settings = bot.store.settings, calm = quiet(settings, this.now());
      for (const row of rows) if (!row.read) this.recent.push({ revision: this.revision, item: { ...notification(row), bot: bot.id, desktop: settings.notifications.desktop && !calm },
        read: () => bot.removed === true || !!bot.store.get<{ read: number }>("SELECT read FROM notifications WHERE id = ?", row.id)?.read });
      bot.seen = rows.at(-1)!.seq;
    });
    this.recent.splice(0, Math.max(0, this.recent.length - RECENT));
    for (const wake of this.watchers) wake();
  }

  // ---------------------------------------------------------------- Hooks

  private get hookUrl(): string { return this.port === undefined ? "" : `http://127.0.0.1:${this.port}`; }
  private hooked(): boolean { return [...this.bots.values()].some(bot => bot.store.get("SELECT 1 FROM automations WHERE type = 'hook' LIMIT 1") !== undefined); }

  /** Rien n'écoute tant qu'aucun hook n'existe. Le port est gardé d'un démarrage à l'autre : l'adresse donnée à un autre logiciel reste bonne. */
  private listen(): Promise<void> {
    if (this.server || !this.hooked()) return this.listening ?? Promise.resolve();
    const path = join(this.root, "gateway.json"), server = this.server = createServer((request, response) => {
      this.receive(request, response).catch(() => { if (response.headersSent) response.destroy(); else response.writeHead(400).end("Invalid request."); });
    });
    const bind = async (port: number) => { const ready = once(server, "listening"); server.listen(port, "127.0.0.1"); await ready; };
    return this.listening = (async () => {
      let saved = 0;
      try { const { port } = JSON.parse(readFileSync(path, "utf8")) as { port?: unknown }; if (Number.isInteger(port) && Number(port) > 1023 && Number(port) < 65_536) saved = Number(port); } catch { /* Premier hook. */ }
      try { await bind(saved); }
      catch (error) { if (!saved || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error; await bind(0); this.trace("hook port changed"); }
      this.port = (server.address() as AddressInfo).port;
      if (this.port !== saved) publish(path, { port: this.port });
    })();
  }

  /** Le dernier hook est parti : plus rien n'écoute. */
  private async unlisten(): Promise<void> {
    await this.listening?.catch(() => { /* Dit à qui créait le hook. */ });
    if (!this.server || this.hooked()) return;
    this.server.close();
    this.server = this.listening = this.port = undefined;
  }

  private async receive(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, text: string) => { response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(status < 300 ? { status: text } : { error: text })); };
    const id = /^\/hooks\/(a_[0-9a-f]{10})$/.exec(request.url ?? "")?.[1], secret = /^Bearer (.{1,200})$/.exec(request.headers.authorization ?? "")?.[1];
    // Une page web envoie toujours Origin sur un POST : aucune n'a de raison d'appeler un hook.
    if (request.headers.origin !== undefined) return reply(403, "Not allowed.");
    if (request.method !== "POST") return reply(405, "Send a POST request.");
    const bot = id && [...this.bots.values()].find(item => item.store.get("SELECT 1 FROM automations WHERE id = ?", id));
    if (!id || !secret) return reply(401, "Missing or invalid secret.");
    const recent = (this.calls.get(id) ?? []).filter(at => at > this.now() - 60_000);
    if (bot) this.calls.set(id, [...recent, this.now()]);
    if (recent.length >= HOOKS_PER_MINUTE) return reply(429, "Too many calls. Try again in a minute.");
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) { if ((size += chunk.length) > HOOK_BYTES) return reply(413, "Body too large."); chunks.push(chunk); }
    if (!bot || bot.removed) return reply(401, "Missing or invalid secret.");
    if (bot.store.get<{ n: number }>("SELECT count(*) AS n FROM inbound WHERE status = 'waiting' AND origin = 'hook'")!.n >= HOOKS_WAITING) return reply(429, "The bot already has many events waiting.");
    const key = request.headers["idempotency-key"], result = bot.inbound.hook(id, secret, Buffer.concat(chunks).toString("utf8"), typeof key === "string" ? key.slice(0, 200) : undefined);
    if (result === "denied") return reply(401, "Missing or invalid secret.");
    reply(202, result);
    this.tick();
  }

  // ---------------------------------------------------------------- Demandes d'une page

  private summary(bot: Bot): BotSummary {
    const { store } = bot, settings = store.settings, state = this.state(bot), problem = bot.problem ?? store.meta("problem"), sessionId = store.meta("session");
    const count = (sql: string) => store.get<{ n: number }>(`SELECT count(*) AS n FROM ${sql}`)!.n;
    const next = store.get<{ at: string | null }>(`SELECT min(at) AS at FROM (SELECT next_at AS at FROM automations WHERE enabled = 1 UNION ALL SELECT next_at FROM goals WHERE status IN ('active', 'waiting')
      UNION ALL SELECT next_review_at FROM goals WHERE status IN ('active', 'waiting')) WHERE at IS NOT NULL`)!.at;
    return { id: bot.id, name: settings.name, state, ...(problem && state === "error" ? { problem } : {}), model: this.model(bot), ...(sessionId ? { sessionId } : {}),
      unread: count("notifications WHERE read = 0"), waiting: bot.outbox.waiting() + count("facts WHERE status = 'active' AND essential = 'proposed'") + count("goals WHERE status IN ('proposed', 'claimed') OR status = 'waiting' AND next_review_at IS NULL"),
      ...(next && this.wanted(bot) ? { nextAt: next } : {}) };
  }
  /** Une base illisible laisse son bot dans la liste, en panne, au lieu de vider la liste. */
  private summaries(): BotSummary[] {
    return [...this.bots.values()].map(bot => {
      try { return bot.last = this.summary(bot); }
      catch { return { id: bot.id, name: "Bot", model: "", unread: 0, waiting: 0, ...bot.last, state: "error", problem: "This bot's data cannot be read." }; }
    });
  }
  private detail(bot: Bot): BotDetail {
    return { ...this.summary(bot), settings: bot.store.settings, goals: bot.goals.list(), automations: bot.inbound.rows().map(row => bot.inbound.view(row, this.hookUrl)), channels: bot.outbox.channels(),
      passes: bot.consolidation.list(), proposals: bot.memory.proposals().map(factView), outbox: bot.outbox.pending() };
  }

  /** Bot dont c'est la conversation : l'ouvrir comme une session ordinaire lui prendrait ses événements. */
  owner(sessionId: string): string | undefined {
    return [...this.bots.values()].find(bot => { try { return bot.store.meta("session") === sessionId; } catch { return false; } })?.id;
  }

  /** Une page demande, la réponse suit le contrat. `open` rend l'identifiant du moteur : seul le serveur de la page fabrique un lien. */
  async request(request: BotRequest): Promise<BotReply<BotRequest["action"]> | { engine: string }> {
    try { return await this.answer(request); }
    finally { this.changed(); }
  }

  private async answer(request: BotRequest): Promise<BotReply<BotRequest["action"]> | { engine: string }> {
    checkShape(request as unknown as Record<string, unknown>);
    switch (request.action) {
      case "list": this.changed(); return { revision: this.revision, bots: this.summaries() };
      case "watch": return this.watch(Number(request.revision));
      case "notifications": return this.notifications(request.bot, request.before);
      case "read": {
        for (const bot of request.bot === undefined ? this.bots.values() : [this.find(request.bot)]) bot.store.write(() => {
          if (request.ids === undefined) bot.store.run("UPDATE notifications SET read = 1 WHERE read = 0");
          else for (const id of request.ids) bot.store.run("UPDATE notifications SET read = 1 WHERE id = ?", String(id));
        });
        return {};
      }
      case "create": {
        if (this.bots.size >= MAX_BOTS) refuse(`Octave can keep up to ${MAX_BOTS} bots. Remove one first.`);
        const settings = settingsChange({ name: "", ...DEFAULT_SETTINGS }, { ...request.settings, name: request.settings?.name ?? "" });
        settings.folder = request.settings.folder ? await resolveFolder(request.settings.folder) : "";
        if (this.bots.size >= MAX_BOTS) refuse(`Octave can keep up to ${MAX_BOTS} bots. Remove one first.`);
        const bot = this.load(`b_${randomBytes(6).toString("hex")}`, true);
        bot.store.saveSettings(settings);
        this.keep(bot);
        return { bot: this.detail(bot) };
      }
    }
    const bot = this.find(request.bot), { store, memory, goals, inbound, outbox, consolidation } = bot;
    switch (request.action) {
      case "get": return { bot: this.detail(bot) };
      case "start":
        store.setMeta("wanted", undefined);
        bot.failures = 0;
        // Vivant mais sans accès au modèle : seul un nouveau moteur relit les clés.
        if (bot.engine && !bot.stopping && store.meta("problem")) await this.halt(bot);
        await this.launch(bot).catch(() => { /* Dit dans l'état du bot. */ });
        return { bot: this.detail(bot) };
      case "stop":
        store.setMeta("wanted", "stopped");
        await this.halt(bot);
        // Un départ demandé pendant cet arrêt voit qu'il n'est plus voulu ; s'il avait déjà commencé, il s'arrête aussi.
        await bot.starting?.catch(() => {});
        if (bot.engine && !this.wanted(bot)) await this.halt(bot);
        return { bot: this.detail(bot) };
      case "open":
        store.setMeta("wanted", undefined);
        await this.launch(bot);
        return { engine: bot.engine!.id };
      case "remove":
        store.setMeta("wanted", "stopped");
        await this.halt(bot);
        await bot.flushing;
        bot.removed = true;
        this.bots.delete(bot.id);
        store.close();
        rmSync(bot.directory, { recursive: true, force: true });
        await this.unlisten();
        this.revision++;
        for (const wake of this.watchers) wake();
        return {};
      case "update": {
        const folder = request.change.folder ? await resolveFolder(request.change.folder) : request.change.folder;
        // Le moteur écrit aussi ces réglages, quand le modèle change depuis la conversation.
        const { old, next } = store.write(() => {
          const old = store.settings, next = { ...settingsChange(old, request.change), folder: folder ?? old.folder };
          store.saveSettings(next);
          return { old, next };
        });
        if (next.folder !== old.folder) {
          // Une session appartient à son dossier : la conversation repart, la mémoire reste.
          await this.halt(bot);
          this.forgetSession(bot);
          if (this.wanted(bot)) this.keep(bot);
        } else if (next.model !== old.model || next.effort !== old.effort) bot.restart = true;
        return { bot: this.detail(bot) };
      }
      case "memory": return memory.view(request);
      case "page": return memory.page(request.subject);
      case "trace": return memory.trace(request.id);
      case "remember": {
        const { id, text, subject, kind, essential } = request;
        return { fact: factView(id === undefined ? memory.note({ text, subject, kind, ...(essential ? { essential } : {}) }, OWNER) : memory.replace(id, { text, subject, kind, ...(essential === undefined ? {} : { essential }) }, OWNER)) };
      }
      case "fact": {
        if (request.do === "erase") { memory.erase(request.id); return {}; }
        if (request.do === "forget") return { fact: factView(memory.forget(request.id, "owner")) };
        if (request.do === "restore") return { fact: factView(memory.restore(request.id)) };
        return { fact: factView(store.write(() => {
          if (!["accept", "decline", "promote", "demote"].includes(request.do)) refuse("Unknown memory operation.");
          memory.setEssential(memory.active(request.id), request.do === "accept" || request.do === "promote" ? "yes" : "no");
          return memory.fact(request.id);
        })) };
      }
      case "consolidate": {
        if (!["night", "week", "month"].includes(request.kind)) refuse("Unknown pass.");
        return { pass: await new Promise((started, failed) => { consolidation.run(request.kind, { manual: true, signal: this.stop.signal, started }).then(() => this.changed(), failed); }) };
      }
      case "undo": return { pass: consolidation.undo(request.pass) };
      case "goal": return { goal: goals.define(request.definition, request.id) };
      case "goal-status": return { goal: goals.act(request.id, request.do) };
      case "automation": {
        const { row, secret } = inbound.save(request.draft, "owner");
        await this.listen();
        return { automation: inbound.view(row, this.hookUrl), ...(secret ? { secret } : {}) };
      }
      case "automation-do": {
        const row = inbound.act(request.id, request.do);
        await this.unlisten();
        this.tick();
        return row ? { automation: inbound.view(row, this.hookUrl) } : {};
      }
      case "automation-secret": return { secret: inbound.rotate(request.id) };
      case "channel": return { channel: outbox.saveChannel(request) };
      case "channel-remove": outbox.removeChannel(request.id); return {};
      case "activity": return outbox.activity(request.before);
      case "decide": {
        const item = outbox.decide(request.id, request.approve === true);
        this.tick();
        return { item };
      }
      default: return refuse("Unknown request.");
    }
  }

  private notifications(id: string | undefined, before: string | undefined): BotReply<"notifications"> {
    const bots = id === undefined ? [...this.bots.values()] : [this.find(id)];
    const last = before === undefined ? { at: "9999", id: "" } : bots.map(bot => bot.store.get<{ at: string; id: string }>("SELECT at, id FROM notifications WHERE id = ?", before)).find(Boolean) ?? refuse("This notification does not exist.");
    const items = bots.flatMap(bot => bot.store.all<NotificationRow & Row>("SELECT * FROM notifications WHERE at < ? OR at = ? AND id < ? ORDER BY at DESC, id DESC LIMIT ?", last.at, last.at, last.id, NOTIFICATIONS + 1).map(row => ({ ...notification(row), bot: bot.id })))
      .sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);
    return { items: items.slice(0, NOTIFICATIONS), more: items.length > NOTIFICATIONS };
  }

  /** Attend qu'une base change. Une révision inconnue, d'un service redémarré par exemple, répond tout de suite. */
  private async watch(since: number): Promise<BotReply<"watch">> {
    this.changed();
    if (since === this.revision && !this.stop.signal.aborted) await new Promise<void>(done => {
      const wake = () => { clearTimeout(timeout); this.watchers.delete(wake); done(); }, timeout = setTimeout(wake, this.options.watchMs ?? WATCH_MS);
      this.watchers.add(wake);
    });
    return { revision: this.revision, bots: this.summaries(), fresh: this.recent.filter(item => item.revision > since && !item.read()).map(({ item }) => item) };
  }

  /** Avant l'arrêt des moteurs : plus rien n'est relancé, et un passage en cours est annulé. */
  async close(): Promise<void> {
    if (this.stop.signal.aborted) return;
    clearInterval(this.timer);
    this.stop.abort();
    for (const wake of this.watchers) wake();
    this.server?.close();
    this.server?.closeAllConnections();
    await Promise.all([...this.bots.values()].map(bot => bot.flushing));
  }
  /** Une fois les moteurs sortis. */
  release(): void { for (const bot of this.bots.values()) bot.store.close(); this.bots.clear(); }
}
