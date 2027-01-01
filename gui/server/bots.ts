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
import { asksOf } from "../../src/bot/asks.ts";
import { Consolidation } from "../../src/bot/consolidation.ts";
import type { Ask } from "../../src/bot/consolidation.ts";
import { Goals } from "../../src/bot/goals.ts";
import { Inbound } from "../../src/bot/inbound.ts";
import { Links } from "../../src/bot/links.ts";
import { factView, Memory } from "../../src/bot/memory.ts";
import type { Origin } from "../../src/bot/memory.ts";
import { Outbox } from "../../src/bot/outbox.ts";
import { BotSessions } from "../../src/bot/sessions.ts";
import { BotStore, DEFAULT_SETTINGS, oneLine } from "../../src/bot/store.ts";
import type { Row } from "../../src/bot/store.ts";
import type { BotControls } from "../../src/connectors/commands.ts";
import { CONNECTORS, trackedFetch } from "../../src/connectors/index.ts";
import type { Connector } from "../../src/connectors/index.ts";
import type { CommandGuard, EngineControl } from "../../src/engine/command.ts";
import type { EngineMessage } from "../../src/engine/protocol.ts";
import { lineageRoot, publish } from "../../src/execution-store.ts";
import type { BotDetail, BotNotification, BotReply, BotRequest, BotSettings, BotSettingsChange, BotState, BotSummary, NotificationKind } from "../bot-contract.ts";
import { ProfilePlugins } from "../../src/plugins/profile.ts";
import { PluginRegistry } from "../../src/plugins/registry.ts";
import { BotIntegrations, type Gmail } from "./bot-integrations.ts";
import { BotLinks } from "./bot-links.ts";
import { resolveFolder, sessionDefaults } from "./home.ts";
import { SessionFollower } from "./bot-sessions.ts";
import type { FollowerOptions } from "./bot-sessions.ts";
import { choiceFlags, conversationChain, MAX_ENGINES, resumable } from "./launch.ts";

export const MAX_BOTS = 8;
const TICK_MS = 1000, WATCH_MS = 25_000, SOUL_CHARS = 8000, NOTIFICATIONS = 50, RECENT = 200;
/** Attentes avant de relancer un moteur sorti de lui-même. Au-delà, la personne décide. Un moteur qui a tenu repart de zéro. */
const RETRY_MS = [5_000, 30_000, 120_000], STEADY_MS = 600_000;
/** Attente d'un verrou tenu par un moteur : tout le service attend avec lui. Le battement suivant réessaie. */
const BUSY_MS = 500, SQLITE_BUSY = 5;
const UNREADABLE = "This bot's data cannot be read.";
/** Un hook emballé ne doit pas remplir la file ni payer des centaines de tours. */
const HOOK_BYTES = 256 * 1024, HOOKS_PER_MINUTE = 60, HOOKS_WAITING = 50;
/** Refus du moteur qui disent que la session enregistrée n'est plus lisible. */
const LOST = /Cannot resume|Unknown session|No saved session|session lineage\./;
const KINDS: readonly NotificationKind[] = ["message", "approval", "goal", "memory", "automation", "error"];
const OWNER: Origin = { trust: "owner", author: "owner", label: "Written by you" };
const refuse = (message: string): never => { throw new AgentRunError(message); };

export interface BotEngine { id: string; stop(): Promise<void>; /** Donne une commande au moteur, comme une page le ferait. */ command?(command: EngineControl, guard?: CommandGuard): Promise<EngineMessage[]> }
export interface BotsOptions {
  pluginSessions?: () => { id: string; name: string }[];
  pluginVault?: import("../../src/plugins/vault.ts").PluginVault;
  /** Transport remplaçable pour les essais hors ligne. */ gmail?: Gmail;
  settings: string;
  /** Clés et réglages que liront les moteurs, pour annoncer leur modèle par défaut. */
  envFile?: string;
  /** Lance un moteur. `ended` reçoit `true` si son arrêt a été demandé hors d'ici. */
  launch(folder: string, flags: readonly string[], ended: (requested: boolean) => void): Promise<BotEngine>;
  /** Lance ou rouvre une session ordinaire, à qui un bot confie un travail. */
  session: FollowerOptions["open"];
  /** Remplacé dans les tests. */ connect?: FollowerOptions["connect"];
  /** Appel sans outil d'un modèle, pour la consolidation. */
  ask(model: string, ...call: Parameters<Ask>): ReturnType<Ask>;
  /** Étapes et identifiants, jamais un texte. */
  trace?(line: string): void;
  now?: () => number; fetch?: typeof fetch; /** Messageries connues, remplacées dans les essais. */ connectors?: readonly Connector[]; tickMs?: number; retryMs?: readonly number[]; watchMs?: number;
}
interface Bot {
  plugins: PluginRegistry;
  integrations: BotIntegrations;
  id: string; directory: string; store: BotStore; memory: Memory; goals: Goals; inbound: Inbound; outbox: Outbox; links: Links; sessions: BotSessions; follower: SessionFollower; consolidation: Consolidation;
  engine?: BotEngine; startedAt?: number; starting?: Promise<void>; stopping?: Promise<void>; problem?: string;
  failures: number; retryAt?: number; /** Réglages lus au lancement seulement, changés depuis. */ restart?: boolean;
  revision: string; seen: number; last?: BotSummary; flushing?: Promise<void>; removed?: true;
  /** Étapes en échec déjà dites au journal. */ failing?: Set<string>; /** Envois et passages coupés par l'arrêt du service, réglés une fois. */ recovered?: true;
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
export function settingsChange(current: BotSettings, change: BotSettingsChange): BotSettings {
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
  if (change.sessions !== undefined) next.sessions = Number.isInteger(change.sessions) && change.sessions >= 0 && change.sessions <= MAX_ENGINES ? change.sessions : refuse(`A bot can keep 0 to ${MAX_ENGINES} sessions at work.`);
  return next;
}

export class Bots {
  private readonly root: string;
  private readonly bots = new Map<string, Bot>();
  /** Bots dont la base ne s'ouvre pas : ils restent dans la liste, pour être rouverts ou supprimés. */
  private readonly broken = new Set<string>();
  private readonly options: BotsOptions;
  private library?: ProfilePlugins;
  private profile() {
    if (this.stop.signal.aborted) return refuse("Service unavailable.");
    const options = this.options;
    return this.library ??= new ProfilePlugins(options.settings, options.pluginSessions ?? (() => []),
      () => [...this.bots.values()].filter(b => !b.removed).map(({ id, store, plugins }) => ({ id, store, name: store.settings.name, plugins })),
      options.pluginVault, options.gmail);
  }
  private readonly now: () => number;
  private readonly stop = new AbortController();
  private started = false;
  private timer?: ReturnType<typeof setInterval>;
  /** Part de l'heure du service : une page ouverte avant son redémarrage voit une révision plus ancienne, jamais une égale. */
  private revision: number;
  private readonly watchers = new Set<() => void>();
  private readonly recent: { revision: number; item: Fresh; read: () => boolean }[] = [];
  private server?: Server;
  private listening?: Promise<void>;
  private port?: number;
  private readonly calls = new Map<string, number[]>();
  private readonly links: BotLinks;

  constructor(options: BotsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.revision = Date.now();
    this.root = join(options.settings, "bots");
    const known = (id: string) => this.find(id);
    this.links = new BotLinks({ connectors: options.connectors ?? CONNECTORS, fetch: options.fetch ?? trackedFetch, now: this.now, ...(options.retryMs ? { retryMs: options.retryMs[0] ?? 0 } : {}), trace: line => this.trace(line),
      controls: ({ id }, guard, mark) => this.controls(known(id), guard, mark), removed: ({ id }) => this.bots.get(id)?.removed ?? !this.bots.has(id), asks: ({ id }) => this.asks(known(id)), quiet: ({ store }) => quiet(store.settings, this.now()),
      idle: ({ id }) => { const bot = known(id), state = this.state(bot); return state === "stopped" ? `${bot.store.settings.name} is stopped.` : state === "error" ? `${bot.store.settings.name} cannot answer now. ${bot.problem ?? bot.store.meta("problem") ?? ""}`.trim() : undefined; },
      // Hors de l'appel en cours : un connecteur ne doit pas attendre la base d'un autre bot.
      moved: () => { setImmediate(() => { if (!this.stop.signal.aborted) this.tick(); }); } });
  }

  /** Ouvre les bots connus et relance ceux que la personne n'a pas arrêtés. Un bot illisible n'empêche pas les autres. */
  async start(): Promise<void> {
    for (const id of existsSync(this.root) ? readdirSync(this.root).filter(name => /^b_[0-9a-f]{12}$/.test(name)).sort() : []) {
      try { this.load(id); } catch { this.broken.add(id); this.trace(`${id} unreadable`); }
    }
    if (existsSync(join(this.options.settings, "plugins", "library.db"))) {
      try { this.profile(); } catch { this.trace("plugin storage unavailable"); }
    }
    // Un port refusé prive des hooks, pas des bots.
    await this.listen().catch(() => this.trace("hooks unavailable"));
    this.each("start", bot => { if (this.wanted(bot)) this.keep(bot); });
    this.started = true;
    this.updateTimer();
  }

  // Une simple consultation de la liste ouvre ce service, même sans bot.
  private updateTimer(): void {
    if (!this.started || this.stop.signal.aborted) return;
    if (!this.bots.size) {
      clearInterval(this.timer);
      this.timer = undefined;
    } else this.timer ??= setInterval(() => this.tick(), this.options.tickMs ?? TICK_MS).unref();
  }

  private trace(line: string): void { this.options.trace?.(`bot ${line}`); }
  /** La base d'un bot peut échouer à tout moment, disque plein par exemple. Ni les autres bots ni les sessions ne doivent en souffrir. */
  private guard(bot: Bot, step: string, work: () => void): void {
    try { work(); bot.failing?.delete(step); }
    catch (error) {
      // Une base abîmée échoue à chaque battement : une ligne suffit au journal.
      if (!(bot.failing ??= new Set()).has(step)) this.trace(`${bot.id} ${step} failed (${(error as NodeJS.ErrnoException).code ?? "error"})`);
      bot.failing.add(step);
    }
  }
  private each(step: string, work: (bot: Bot) => void): void { for (const bot of [...this.bots.values()]) this.guard(bot, step, () => work(bot)); }

  private connectionOwner(id: string, type: string, account: string, reservation?: string): string | undefined {
    let owner: string | undefined;
    if (this.broken.size) refuse("Recover unreadable bots before linking another account.");
    for (const item of this.bots.values()) {
      if (item.id === id) continue;
      const taken = type === "gmail" ? item.store.get("SELECT 1 FROM integrations WHERE type = 'gmail' AND account = ? COLLATE NOCASE", account)
        : item.links.all().some(link => link.type === type && (link.account.id === account || reservation && link.account.reservation === reservation));
      if (taken) owner = item.store.settings.name;
    }
    return owner;
  }
  private load(id: string, create = false): Bot {
    const directory = join(this.root, id), store = new BotStore(directory, { create, now: this.now, busyMs: BUSY_MS }), sessions = new BotSessions(store);
    const linked = { id, store, inbound: new Inbound(store), outbox: new Outbox(store), links: new Links(store) };
    const bot: Bot = { ...linked, directory, memory: new Memory(store), goals: new Goals(store), sessions,
      plugins: new PluginRegistry(store, this.options.pluginVault),
      integrations: new BotIntegrations(linked, this.links, (type, account) => this.connectionOwner(id, type, account), this.options.gmail),
      follower: new SessionFollower({ sessions, name: () => store.settings.name, open: this.options.session, guard: (step, work) => this.guard(bot, step, work), changed: () => this.changed(), ...(this.options.connect ? { connect: this.options.connect } : {}) }),
      consolidation: new Consolidation(store, (...call) => this.options.ask(this.passModel(bot), ...call)), failures: 0, revision: store.revision,
      seen: 0 };
    this.guard(bot, "load", () => { bot.seen = store.get<{ seq: number | null }>("SELECT max(seq) AS seq FROM notifications")!.seq ?? 0; });
    if (create) bot.recovered = true; else this.guard(bot, "recovery", () => this.recover(bot));
    for (const key of ["pluginsShared", "pluginsSharedNames"]) store.setMeta(key, undefined);
    this.bots.set(id, bot);
    this.updateTimer();
    this.broken.delete(id);
    return bot;
  }

  private recover(bot: Bot): void { if (bot.recovered) return; bot.outbox.recover(); bot.sessions.recover(); bot.consolidation.recover(); bot.recovered = true; }

  private find(id: unknown): Bot {
    const bot = typeof id === "string" ? this.bots.get(id) : undefined;
    if (bot) return bot.removed ? refuse("This bot is being deleted.") : bot;
    if (typeof id !== "string" || !this.broken.has(id)) return refuse("This bot does not exist.");
    // La personne a pu réparer ou restaurer son dossier.
    let back: Bot;
    try { back = this.load(id); } catch { return refuse(UNREADABLE); }
    // Son hook était peut-être le seul : rien n'écoutait sans lui.
    this.listen().then(() => this.changed(), () => this.trace("hooks unavailable"));
    this.guard(back, "start", () => { if (this.wanted(back)) this.keep(back); });
    return back;
  }
  private wanted(bot: Bot): boolean { return bot.store.meta("wanted") !== "stopped"; }
  /** Un réglage vide suit le choix par défaut d'Octave du moment, dans l'ordre du moteur. */
  private choice(bot: Bot): { model: string; effort: string } {
    const { model, effort } = bot.store.settings, standard = sessionDefaults({ settings: this.options.settings, ...(this.options.envFile ? { envFile: this.options.envFile } : {}) });
    return { model: model || standard.model, effort: effort || standard.effort };
  }
  private model(bot: Bot): string { return this.choice(bot).model; }
  private passModel(bot: Bot): string { return bot.store.settings.consolidation.model || this.model(bot); }

  // ---------------------------------------------------------------- Moteur

  /** Lance le moteur, ou attend celui qui démarre. Un arrêt en cours emporterait aussi celui-là : le suivant part après lui. */
  private async launch(bot: Bot): Promise<void> {
    while (bot.stopping) await bot.stopping.catch(() => { /* Dit à qui a demandé l'arrêt. */ });
    if (bot.engine) return;
    await (bot.starting ??= this.boot(bot).finally(() => { bot.starting = undefined; this.changed(); }));
  }

  /** Lancement sans personne qui attend : un échec est retenté, comme un moteur qui tombe. */
  private keep(bot: Bot): void { this.launch(bot).catch(() => this.guard(bot, "retry", () => { if (!this.stop.signal.aborted && !bot.removed && !bot.stopping && this.wanted(bot)) { this.crashed(bot, bot.problem); this.changed(); } })); }

  private async boot(bot: Bot): Promise<void> {
    if (this.stop.signal.aborted || bot.removed) return refuse("Octave is shutting down.");
    if (!this.wanted(bot)) return refuse("This bot was stopped.");
    bot.retryAt = bot.problem = undefined;
    bot.restart = false;
    this.changed();
    try {
      const settings = bot.store.settings, own = join(bot.directory, "home");
      if (!settings.folder) mkdirSync(own, { recursive: true, mode: 0o700 });
      const folder = await resolveFolder(settings.folder || own), session = this.spoken(bot);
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

  /** Conversation à rouvrir. Une reprise où personne n'a parlé n'a rien enregistré : tout est encore dans celle qu'elle reprenait. */
  private spoken(bot: Bot): string | undefined {
    const session = bot.store.meta("session"), inbox = bot.store.meta("inbox"), root = inbox && dirname(inbox);
    return root ? conversationChain(root, session).find(id => resumable(join(root, id), true)) ?? session : session;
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
    this.each("tick", bot => this.beat(bot));
    this.changed();
  }

  private beat(bot: Bot): void {
    // Sa suppression attend la fin de ses écoutes et de son moteur : rien ne doit repartir d'ici là.
    if (bot.removed) return;
    this.recover(bot);
    this.announce(bot);
    const running = this.wanted(bot), idle = bot.store.meta("busy") === undefined;
    if (bot.retryAt !== undefined && this.now() >= bot.retryAt && running) { bot.retryAt = undefined; this.keep(bot); }
    // Arrêté, il ne sonne pas : ses échéances passées arriveront en un seul événement à son retour.
    if (running) {
      bot.integrations.beat();
      bot.inbound.tick();
      bot.goals.tick(bot.inbound);
      this.deposit(bot);
      if (idle && !bot.consolidation.active) {
        const [kind, ...later] = bot.consolidation.due();
        if (kind) void [kind, ...later].reduce((done, next) => done.then(async () => { if (!this.stop.signal.aborted) await bot.consolidation.run(next, { signal: this.stop.signal }); }), Promise.resolve()).catch(() => this.trace(`${bot.id} memory pass failed`));
      }
    }
    this.guard(bot, "sessions start", () => bot.follower.beat(running));
    if (bot.restart && idle && bot.engine && !bot.stopping) this.relaunch(bot);
    // Arrêté, il reste joignable : la personne peut le relancer d'où elle est.
    this.links.beat(bot);
    // Un accord donné part même si le bot est arrêté : la personne vient de le demander.
    bot.flushing ??= bot.outbox.flush(this.options.fetch, this.stop.signal).then(() => this.guard(bot, "outbox", () => {}), error => this.guard(bot, "outbox", () => { throw error; })).finally(() => { bot.flushing = undefined; });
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
    bot.store.write(() => { bot.inbound.redeposit(bot.store.meta("inbox")); for (const key of ["session", "inbox", "shown", "fresh"]) bot.store.setMeta(key, undefined); });
  }

  /** Une base a changé, par ce service ou par un moteur : les pages en attente reçoivent la nouvelle liste. */
  private changed(moved = false): void {
    this.each("state", bot => {
      const { revision } = bot.store, state = this.state(bot), mark = `${revision} ${state} ${bot.problem ?? ""} ${this.links.mark(bot)}`;
      if (mark === bot.revision) return;
      bot.revision = mark;
      moved = true;
    });
    if (!moved) return;
    this.revision++;
    this.each("notifications", bot => {
      const rows = bot.store.all<NotificationRow>("SELECT * FROM notifications WHERE seq > ? ORDER BY seq", bot.seen);
      if (!rows.length) return;
      const settings = bot.store.settings, calm = quiet(settings, this.now());
      for (const row of rows) if (!row.read) this.recent.push({ revision: this.revision, item: { ...notification(row), bot: bot.id, desktop: settings.notifications.desktop && !calm },
        read: () => { try { return bot.removed === true || !!bot.store.get<{ read: number }>("SELECT read FROM notifications WHERE id = ?", row.id)?.read; } catch { return true; } } });
      bot.seen = rows.at(-1)!.seq;
    });
    this.recent.splice(0, Math.max(0, this.recent.length - RECENT));
    for (const wake of this.watchers) wake();
  }

  // ---------------------------------------------------------------- Hooks

  private get hookUrl(): string { return this.port === undefined ? "" : `http://127.0.0.1:${this.port}`; }
  private hooked(): boolean {
    let found = false;
    this.each("hooks", bot => { found ||= bot.store.get("SELECT 1 FROM automations WHERE type = 'hook' LIMIT 1") !== undefined; });
    return found;
  }

  /** Rien n'écoute tant qu'aucun hook n'existe. Le port est gardé d'un démarrage à l'autre : l'adresse donnée à un autre logiciel reste bonne. */
  private listen(): Promise<void> {
    if (this.server || !this.hooked()) return this.listening ?? Promise.resolve();
    const path = join(this.root, "gateway.json"), server = this.server = createServer((request, response) => {
      // Une base occupée ou un disque plein ne sont pas la faute de l'appelant : il peut réessayer.
      this.receive(request, response).catch(error => { if (response.headersSent) response.destroy(); else if (error instanceof AgentRunError) response.writeHead(400).end("Invalid request."); else response.writeHead(503, { "Retry-After": "5" }).end("Try again in a moment."); });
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

  /** L'autre logiciel appelle encore l'ancienne adresse, avec son secret, chez un inconnu : seule la personne peut la changer. La base du bot retient la dernière adresse dite. */
  private announce({ store }: Bot): void {
    const names = store.all<{ name: string }>("SELECT name FROM automations WHERE type = 'hook' ORDER BY created_at, id").map(row => row.name);
    if (names.length && this.port === undefined) return;
    const known = store.meta("port"), port = names.length ? String(this.port) : undefined;
    if (known !== port) store.write(() => {
      store.setMeta("port", port);
      if (known && port) store.notify("error", "Hook address changed", `Octave could not keep port ${known}. Copy the new address and a new secret of ${names.join(", ")} into the software that calls ${names.length === 1 ? "it" : "them"}.`, { view: "automations" });
    });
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
    let bot: Bot | undefined;
    if (id) this.each("hooks", item => { if (item.store.get("SELECT 1 FROM automations WHERE id = ?", id)) bot = item; });
    if (!id || !secret) return reply(401, "Missing or invalid secret.");
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) { if ((size += chunk.length) > HOOK_BYTES) return reply(413, "Body too large."); chunks.push(chunk); }
    if (!bot || bot.removed) return reply(401, "Missing or invalid secret.");
    const recent = (this.calls.get(id) ?? []).filter(at => at > this.now() - 60_000);
    if (recent.length >= HOOKS_PER_MINUTE) return reply(429, "Too many calls. Try again in a minute.");
    if (bot.store.get<{ n: number }>("SELECT count(*) AS n FROM inbound WHERE status = 'waiting' AND origin = 'hook'")!.n >= HOOKS_WAITING) return reply(429, "The bot already has many events waiting.");
    const key = request.headers["idempotency-key"], result = bot.inbound.hook(id, secret, Buffer.concat(chunks).toString("utf8"), typeof key === "string" ? key.slice(0, 200) : undefined);
    if (result === "denied") return reply(401, "Missing or invalid secret.");
    // Un appel sans le bon secret ne prend pas la place des vrais.
    if (result === "accepted") this.calls.set(id, [...recent, this.now()]);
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
      started: bot.sessions.started(), unread: count("notifications WHERE read = 0"), waiting: bot.outbox.waiting() + count("facts WHERE status = 'active' AND essential = 'proposed'") + count("goals WHERE status IN ('proposed', 'claimed') OR status = 'waiting' AND next_review_at IS NULL"),
      ...(next && this.wanted(bot) ? { nextAt: next } : {}) };
  }
  /** Une base illisible laisse son bot dans la liste, en panne, au lieu de vider la liste. */
  private summaries(): BotSummary[] {
    const unreadable = (id: string, last?: BotSummary): BotSummary => ({ id, name: "Bot", model: "", unread: 0, waiting: 0, started: [], ...last, state: "error", problem: UNREADABLE, unreadable: true });
    return [...[...this.bots.values()].map(bot => { try { return bot.last = this.summary(bot); } catch { return unreadable(bot.id, bot.last); } }), ...[...this.broken].map(id => unreadable(id))];
  }
  private detail(bot: Bot): BotDetail {
    return { ...this.summary(bot), settings: bot.store.settings, goals: bot.goals.list(), sessions: bot.sessions.rows().map(row => bot.sessions.view(row)), automations: bot.inbound.rows().map(row => bot.inbound.view(row, this.hookUrl)), channels: bot.outbox.channels(), links: this.links.view(bot), gmail: bot.integrations.view(),
      passes: bot.consolidation.list(), proposals: bot.memory.proposals().map(factView), outbox: bot.outbox.pending() };
  }

  private asks(bot: Bot) { return asksOf({ id: bot.id, outbox: bot.outbox.pending(), proposals: bot.memory.proposals().map(factView), goals: bot.goals.list() }); }

  /** Ce que les commandes d'une messagerie peuvent faire. Elles passent par les mêmes demandes que la page et le terminal. */
  private controls(bot: Bot, guard: CommandGuard, mark?: number): BotControls {
    const { check } = guard;
    const { name } = bot.store.settings;
    // Après une attente (modèles, demandes, arrêt…), la commande peut avoir perdu ses droits.
    const engine = async (command: EngineControl) => {
      check();
      return (bot.engine?.command && !bot.stopping ? bot.engine : refuse(!this.wanted(bot) ? `${name} is stopped. Start it first.` : this.state(bot) === "error" ? `${name} cannot answer now. ${bot.problem ?? ""}`.trim() : `${name} is starting. Try again in a moment.`)).command!(command, guard);
    };
    const settings = async () => (await engine({ type: "settings" })).findLast(frame => frame.type === "settings")?.settings ?? refuse("The settings are unavailable. Try again in a moment.");
    return { name,
      status: async () => {
        const { state, problem, nextAt } = this.summary(bot), frames: EngineMessage[] = state === "idle" || state === "working" ? await engine({ type: "context" }).catch(() => []) : [], context = frames.findLast(frame => frame.type === "context")?.context;
        check();
        return { state, ...(problem ? { problem } : {}), ...this.choice(bot), ...(context ? { context: context.percent } : {}),
          ...(nextAt ? { next: new Intl.DateTimeFormat("en-GB", { timeZone: bot.store.settings.timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(nextAt)) } : {}) };
      },
      start: async () => { check(); const { bot: after } = await this.answer({ action: "start", bot: bot.id }) as BotReply<"start">; if (after.state === "error") refuse(`${name} did not start. ${after.problem ?? ""}`.trim()); },
      stop: async () => {
        check();
        // Les messages d'abord : l'un d'eux ouvrirait un tour juste après l'arrêt.
        const dropped = bot.inbound.withdraw({ ...(mark === undefined ? {} : { upTo: mark }) }), open = !!bot.engine?.command && !bot.stopping, running = open && bot.store.meta("busy") !== undefined;
        // Un moteur qui redémarre n'a pas de réponse en cours, et écartera ce qui vient d'être retiré.
        if (running || dropped && open) await engine({ type: "interrupt" });
        return { running, dropped };
      },
      models: async () => {
        const { model, models, favoriteModels = [] } = await settings(), rank = (id: string) => { const at = favoriteModels.indexOf(id); return at < 0 ? favoriteModels.length : at; };
        return { current: model, models: models.filter(item => item.connected).sort((a, b) => rank(a.id) - rank(b.id)).map(({ id, name }) => ({ id, name })) };
      },
      efforts: async () => { const { effort, efforts } = await settings(); return { current: effort, levels: efforts }; },
      configure: async change => { await engine({ type: "configure", ...change }); },
      compact: async instructions => { await engine({ type: "compact", ...(instructions ? { instructions } : {}) }); },
      renew: async () => {
        check();
        await this.halt(bot);
        // En cas de révocation pendant l’arrêt, reprendre la conversation au lieu de l’effacer.
        try { check(); this.forgetSession(bot); }
        finally { if (!bot.removed && !this.stop.signal.aborted && this.wanted(bot)) await this.launch(bot); }
      },
      asks: async () => { check(); return this.asks(bot); },
      blocked: () => bot.goals.list().filter(goal => goal.status === "waiting" && goal.nextReviewAt === undefined).map(({ title }) => title),
      sessions: () => bot.sessions.open().map(row => bot.sessions.view(row)),
      answer: async (id, yes) => { check(); const ask = this.asks(bot).find(item => item.id === id); if (ask) await this.answer(ask.reply(yes)); return ask !== undefined; },
    };
  }

  /** Bot dont c'est la conversation, à ce jour ou avant une reprise : l'ouvrir comme une session ordinaire lui prendrait ses événements. `session` : ce que `--resume` accepte. */
  owner(session: string): string | undefined { return this.conversation(session)?.bot; }
  /** `root` : dossier des journaux où lire cette session. */
  conversation(session: string): { bot: string; root: string } | undefined {
    const start = session.replace(/@(complete|python)$/, "").toLowerCase();
    let owner: { bot: string; root: string } | undefined;
    if (start) this.each("owner", bot => {
      const inbox = bot.store.meta("inbox"), root = inbox && dirname(inbox);
      if (!root || !existsSync(root)) return;
      const [found, ...others] = readdirSync(root).filter(name => name.startsWith(start));
      try { if (found && !others.length && lineageRoot(join(root, found)) === inbox) owner = { bot: bot.id, root }; } catch { /* Session illisible, donc pas la sienne. */ }
    });
    return owner;
  }

  /** Un plugin déjà réglé par la personne ne se modifie que depuis la page. */
  pluginAccepted(plugin: string) { return this.profile().accepted(plugin); }

  /** Une page demande, la réponse suit le contrat. `open` rend l'identifiant du moteur : seul le serveur de la page fabrique un lien. */
  async request(request: BotRequest, connected = () => true): Promise<BotReply<BotRequest["action"]> | { engine: string }> {
    try { return await this.answer(request, connected); }
    catch (error) {
      if ((((error as { errcode?: number }).errcode ?? 0) & 255) === SQLITE_BUSY) refuse("This bot is busy. Try again in a moment.");
      throw error;
    }
    finally {
      // Les consentements du profil doivent aussi réveiller les autres fenêtres sans bot.
      this.changed(typeof request?.action === "string" && request.action.startsWith("plugin-") &&
        !((request.action === "plugin-jira" || request.action === "plugin-signin") && request.operation === "poll") && !["plugin-tools", "plugin-call", "plugin-mail", "plugin-mail-authorize"].includes(request.action));
    }
  }

  private async answer(request: BotRequest, connected = () => true): Promise<BotReply<BotRequest["action"]> | { engine: string }> {
    checkShape(request as unknown as Record<string, unknown>);
    switch (request.action) {
      case "plugin-mail": case "plugin-mail-authorize": case "plugin-mail-authorization": case "plugin-mail-reuse": case "plugin-mail-disconnect":
        if (request.bot !== "profile") return refuse("Select the local profile.");
        return this.profile().mail.request(request);
      case "plugin-jira": {
        const reply = await this.profile().jira(request);
        if (request.operation === "poll" && reply.done) this.changed(true);
        return reply;
      }
      case "plugin-install": case "plugin-grant": return this.profile().change(request);
      case "plugin-connect": return this.profile().connect(request, connected);
      case "plugin-signin": {
        const reply = await this.profile().signIn(request);
        if (request.operation === "poll" && reply.done) this.changed(true);
        return reply;
      }
      case "plugins": case "plugin-unlock": case "plugin-import": case "plugin-inspect": case "plugin-remove": case "plugin-toggle": case "plugin-tools": case "plugin-call":
        if (request.bot === "profile") return this.profile().request(request, connected);
        break;
      case "list": this.changed(); return { revision: this.revision, bots: this.summaries() };
      case "watch": return this.watch(Number(request.revision), request.wait !== false);
      case "notifications": return this.notifications(request.bot, request.before);
      case "read": {
        const read = ({ store }: Bot) => store.write(() => {
          if (request.ids === undefined) store.run("UPDATE notifications SET read = 1 WHERE read = 0");
          else for (const id of request.ids) store.run("UPDATE notifications SET read = 1 WHERE id = ?", String(id));
        });
        if (request.bot === undefined) this.each("read", read); else read(this.find(request.bot));
        return {};
      }
      case "remove": await this.remove(request.bot); return {};
      case "connectors": return { connectors: (this.options.connectors ?? CONNECTORS).map(({ type, label, prefix, setup }) => ({ type, label, prefix, ...setup })) };
      case "create": {
        const full = () => { if (this.bots.size + this.broken.size >= MAX_BOTS) refuse(`Octave can keep up to ${MAX_BOTS} bots. Remove one first.`); };
        full();
        const settings = settingsChange({ name: "", ...DEFAULT_SETTINGS }, { ...request.settings, name: request.settings?.name ?? "" });
        settings.folder = request.settings.folder ? await resolveFolder(request.settings.folder) : "";
        full();
        this.named(settings.name);
        const bot = this.load(`b_${randomBytes(6).toString("hex")}`, true);
        bot.store.saveSettings(settings);
        this.keep(bot);
        return { bot: this.detail(bot) };
      }
    }
    const bot = this.find(request.bot), { store, memory, goals, inbound, outbox, consolidation, sessions } = bot;
    switch (request.action) {
      case "plugins": case "plugin-unlock": case "plugin-import": case "plugin-inspect": case "plugin-remove": case "plugin-toggle": case "plugin-tools": case "plugin-call": {
        if (this.stop.signal.aborted || bot.removed) return refuse("Bot unavailable.");
        if (this.library && ((request.action === "plugins" && (request.scope || request.active)) ||
          ((request.action === "plugin-tools" || request.action === "plugin-call") && !bot.plugins.has(request.plugin)))) {
          return this.library.forBot({ ...bot, name: store.settings.name }, request, connected);
        }
        return bot.plugins.request(request, connected);
      }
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
        return { engine: (bot.engine ?? refuse("This bot was stopped.")).id };
      case "update": {
        const folder = request.change.folder ? await resolveFolder(request.change.folder) : request.change.folder;
        // Le moteur écrit aussi ces réglages, quand le modèle change depuis la conversation.
        const { old, next } = store.write(() => {
          const old = store.settings, next = { ...settingsChange(old, request.change), folder: folder ?? old.folder };
          if (next.name !== old.name) this.named(next.name, bot);
          store.saveSettings(next);
          return { old, next };
        });
        if (next.folder !== old.folder) {
          // Une session appartient à son dossier : la conversation repart, la mémoire reste.
          await this.halt(bot);
          this.forgetSession(bot);
          if (this.wanted(bot)) this.keep(bot);
        // La consigne et les fonctions Python d'un bot sont celles de son départ.
        } else if (next.model !== old.model || next.effort !== old.effort || !next.sessions !== !old.sessions) bot.restart = true;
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
      case "session-stop": {
        const row = sessions.dismiss(request.id);
        this.tick();
        return { session: sessions.view(row) };
      }
      case "automation": {
        const { row, secret } = inbound.save(request.draft, "owner");
        await this.listen();
        this.announce(bot);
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
      case "link": return bot.integrations.change(() => this.links.connect(bot, String(request.type), request.credentials,
        (type, account, reservation) => this.connectionOwner(bot.id, type, account, reservation), request.mentions));
      case "link-invite": return { invite: this.links.invite(bot, request.id) };
      case "link-remove": await bot.integrations.change(() => bot.integrations.unlink(request.id)); return {};
      case "integration": return bot.integrations.change(() => bot.integrations.manage(request));
      case "authorize": return bot.integrations.authorize(request);
      case "authorization": return bot.integrations.authorization(request);
      case "draft": return bot.integrations.change(() => bot.integrations.decide(request));
      case "activity": return outbox.activity(request.before);
      case "decide": {
        const item = outbox.decide(request.id, request.approve === true);
        this.tick();
        return { item };
      }
      default: return refuse("Unknown request.");
    }
  }

  /** Deux bots du même nom ne se distinguent ni dans la liste ni dans une notification. */
  private named(name: string, self?: Bot): void {
    const same = (other: string) => other.localeCompare(name, undefined, { sensitivity: "accent" }) === 0;
    let taken = false;
    this.each("name", bot => { taken ||= bot !== self && !bot.removed && same(bot.store.settings.name); });
    if (taken) refuse(`A bot is already named ${name}.`);
  }

  private async remove(id: unknown): Promise<void> {
    if (typeof id !== "string" || !this.broken.delete(id)) {
      const bot = this.find(id);
      // Avant l'attente : plus rien ne peut le relancer pendant qu'un envoi lent finit.
      bot.removed = true;
      try {
        this.guard(bot, "stop", () => bot.store.setMeta("wanted", "stopped"));
        await bot.plugins.close(true);
        await bot.integrations.close(true);
        await this.links.drop(bot);
        await this.halt(bot);
        await bot.flushing;
        bot.follower.drop();
      } catch (error) { bot.removed = undefined; throw error; }
      this.bots.delete(bot.id);
      this.updateTimer();
      this.guard(bot, "close", () => bot.store.close());
    }
    rmSync(join(this.root, id as string), { recursive: true, force: true });
    await this.unlisten();
    this.revision++;
    for (const wake of this.watchers) wake();
  }

  private notifications(id: string | undefined, before: string | undefined): BotReply<"notifications"> {
    // Une base abîmée ne prive pas des notifications des autres.
    const read = <T>(work: (bot: Bot) => T[]): T[] => {
      if (id !== undefined) return work(this.find(id));
      const found: T[] = [];
      this.each("notifications", bot => { found.push(...work(bot)); });
      return found;
    };
    const last = before === undefined ? { at: "9999", id: "" } : read(bot => bot.store.all<{ at: string; id: string }>("SELECT at, id FROM notifications WHERE id = ?", before))[0] ?? refuse("This notification does not exist.");
    const items = read(bot => bot.store.all<NotificationRow & Row>("SELECT * FROM notifications WHERE at < ? OR at = ? AND id < ? ORDER BY at DESC, id DESC LIMIT ?", last.at, last.at, last.id, NOTIFICATIONS + 1).map(row => ({ ...notification(row), bot: bot.id })))
      .sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);
    return { items: items.slice(0, NOTIFICATIONS), more: items.length > NOTIFICATIONS };
  }

  /** Attend qu'une base change. Une révision inconnue, d'un service redémarré par exemple, répond tout de suite. */
  private async watch(since: number, wait: boolean): Promise<BotReply<"watch">> {
    this.changed();
    if (wait && since === this.revision && !this.stop.signal.aborted) await new Promise<void>(done => {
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
    for (const bot of this.bots.values()) bot.follower.close();
    await Promise.all([this.library?.close(), this.links.close(), ...[...this.bots.values()].flatMap(bot => [bot.plugins.close(), bot.integrations.close()])]);
    await Promise.all([...this.bots.values()].map(bot => bot.flushing));
  }
  /** Une fois les moteurs sortis. */
  release(): void { for (const bot of this.bots.values()) bot.store.close(); this.bots.clear(); }
}
