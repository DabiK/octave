// Faux service des bots persistants : il tient l'état d'un scénario et répond à `/api/bots` selon le contrat de la page (gui/bot-contract.ts).
// Ni planification, ni recherche fine, ni consolidation : seulement ce que la page peut voir changer. Les conversations sont de faux moteurs.
import { After } from "@cucumber/cucumber";
import { Cron } from "croner";
import type { Route } from "playwright";
import type { BotAnswer, BotAutomation, BotCall, BotConnector, BotFact, BotGoal, BotLink, BotNotification, BotPass, BotSession, BotState, BotSummary, CallOf, FreshNotification, PassOperation } from "../../../gui/src/protocol/bots.ts";
import { discordLogo, telegramLogo, whatsappLogo } from "../../../src/connectors/logos.ts";
import { BOT_NOW, BOT_ZONE, defaults, emptyBot, seasonedBot } from "./bot-seed.ts";
import type { Seed } from "./bot-seed.ts";
import { homeLauncher, settledTurn } from "./home-launcher.ts";
import type { FakeEngine } from "./fake-engine.ts";
import type { OctaveWorld } from "./world.ts";

const LIMIT = 1200, PAGE = 100, LINES = 50;
const tokens = (text: string) => Math.ceil(text.length / 4);
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
class Refused extends Error { readonly status: number; constructor(text: string, status = 422) { super(text); this.status = status; } }
const refuse = (text: string): never => { throw new Refused(text); };
/** Une page de lignes, de la plus récente à la plus ancienne, après celle que nomme `before` : le tri, la taille et le refus du vrai service. */
function paged<T extends { id: string; at: string }>(rows: T[], before: string | undefined, missing: string): { items: T[]; more: boolean } {
  const sorted = [...rows].sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);
  const from = before === undefined ? 0 : sorted.findIndex(row => row.id === before) + 1 || refuse(missing);
  return { items: sorted.slice(from, from + LINES), more: sorted.length > from + LINES };
}

interface Kept extends Seed { engine?: string; /** Pourquoi il ne démarre pas, tant que son modèle n'a pas changé. */ broken?: string; /** Échanges déjà dans la conversation à sa première ouverture. */ past: [asked: string, answered: string][] }

export class FakeBots {
  readonly bots = new Map<string, Kept>();
  /** Raison du refus d'une action, tant que le scénario ne la retire pas. */
  readonly refusals = new Map<BotCall["action"], string>();
  /** Retient les réponses de cette action jusqu'à `release`. */
  private readonly held = new Map<BotCall["action"], { answered: Promise<void>; answer(): void }>();
  /** Un passage lancé reste en cours jusqu'à `finishPass`. */
  holdPasses = false;
  /** Service d'une version sans bots. */
  unknown = false;
  private revision = 1;
  private fresh: { revision: number; item: FreshNotification }[] = [];
  private waiters = new Map<() => void, Route>();
  /** Le service ne répond plus à personne, jusqu'à `recover`. */
  private down = false;
  /** Lectures de la page qui n'ont rien attendu. */
  passing = 0;
  private ended = false;
  private made = 0;
  private readonly world: OctaveWorld;
  constructor(world: OctaveWorld) { this.world = world; }

  /** Bot déjà là quand la page s'ouvre. */
  add(name: string, kind: "seasoned" | "empty" = "seasoned", past: Kept["past"] = []): Kept {
    const id = `b_${String(++this.made).padStart(12, "0")}`, kept = { ...(kind === "seasoned" ? seasonedBot(id, name) : emptyBot(id, name)), past };
    this.bots.set(id, kept);
    return kept;
  }
  named(name: string): Kept { return [...this.bots.values()].find(kept => kept.bot.name === name) ?? refuse(`Aucun bot « ${name} » dans ce scénario.`); }
  /** Moteur qui sert la conversation du bot, une fois ouverte. */
  engineOf(name: string): FakeEngine {
    const { engine } = this.named(name), found = engine && this.world.engines.get(engine);
    if (!found) throw new Error(`La conversation de « ${name} » n'est pas encore ouverte.`);
    return found;
  }
  /** L'heure de consolidation change sans passer par cette page. */
  consolidateAt(name: string, time: string): void { this.named(name).bot.settings.consolidation.time = time; this.touch(); }
  setState(name: string, state: BotState, problem?: string): void {
    const kept = this.named(name), { bot } = kept;
    bot.state = state;
    if (state === "error") kept.broken = problem;
    if (problem) bot.problem = problem; else delete bot.problem;
    this.touch();
  }
  /** Sa base ne s'ouvre plus : le service refuse tout, sauf de le supprimer. */
  damage(name: string): void { this.setState(name, "error", "This bot's data cannot be read."); this.named(name).bot.unreadable = true; }
  /** Le service ferme le moteur du bot et en démarre un autre, comme après un changement de modèle. */
  async relaunch(name: string): Promise<void> {
    const kept = this.named(name), engine = this.engineOf(name);
    delete kept.engine;
    this.setState(name, "starting");
    await engine.close();
    this.setState(name, "idle");
  }
  /** Le moteur du bot reçoit les messages sans jamais les accuser. */
  ignoreMessages(name: string): void {
    const { hub } = this.engineOf(name), handle = hub.handle.bind(hub);
    hub.handle = (peer, text) => { if (!text.includes('"type":"send"')) handle(peer, text); };
  }
  /** Le moteur du bot meurt sans prévenir, puis le service en démarre un autre. */
  async crash(name: string): Promise<void> {
    const kept = this.named(name), engine = this.engineOf(name);
    delete kept.engine;
    await engine.crash();
    this.setState(name, "starting");
    await new Promise(done => setTimeout(done, 300));
    this.setState(name, "idle");
  }
  notify(name: string, notification: Omit<BotNotification, "id" | "at" | "read">): void {
    const kept = this.named(name), entry: BotNotification = { id: `n_${++this.made}`, at: BOT_NOW, read: false, ...notification };
    kept.notifications.unshift(entry);
    this.touch();
    this.fresh.push({ revision: this.revision, item: { ...entry, bot: kept.bot.id, desktop: kept.bot.settings.notifications.desktop } });
  }
  /** Notifications déjà lues et demandes déjà traitées, toutes de la même minute : seul leur identifiant les range. */
  bury(name: string, count: number): void {
    const { notifications, activity } = this.named(name), at = "2026-12-01T08:00:00.000Z";
    for (let i = 1; i <= count; i++) {
      const row = String(i).padStart(3, "0");
      notifications.push({ id: `vieille${row}`, at, kind: "message", title: `Ancienne nouvelle ${row}`, text: "", read: true });
      activity.push({ type: "in", id: `ancienne${row}`, at, source: "Conversation", text: `Ancienne demande ${row}`, status: "answered" });
    }
    this.touch();
  }
  /** Le bot note des faits de lui-même, pendant que la page est ouverte. */
  learn(name: string, texts: string[]): void {
    const kept = this.named(name);
    for (const text of texts) this.fact(kept, { text, subject: "projet", kind: "fact", trust: "agent", source: { label: "Conversation", at: BOT_NOW } });
    this.touch();
  }
  /** Le bot a lancé une session, du même titre que celle du lanceur quand il y en a une. */
  launched(name: string, title: string, change: Partial<BotSession> & Pick<BotSession, "status">): void {
    const { bot } = this.named(name), sessionId = homeLauncher(this.world).sessionNamed(title);
    bot.sessions.unshift({ id: `s_${++this.made}`, title, folder: "/projets/boutique", createdAt: BOT_NOW, changedAt: BOT_NOW, ...(sessionId ? { sessionId } : {}), ...change });
    if (sessionId) bot.started.push(sessionId);
    this.touch();
  }
  sessionFinished(name: string, title: string, reply: string): void {
    const session = this.named(name).bot.sessions.find(item => item.title === title)!;
    Object.assign(session, { status: "done", reply } satisfies Partial<BotSession>);
    delete session.question;
    this.touch();
  }
  /** Le bot a lu un message extérieur, puis propose cet objectif et crée cette automatisation. */
  readOutside(name: string, goal: string, automation: string): void {
    const { bot } = this.named(name);
    bot.goals.unshift({ id: "dehors", status: "proposed", title: goal, why: "", doneWhen: "C’est en ligne.", review: "weekly", budget: 5, used: 0, stalled: 0, createdAt: BOT_NOW, fromOutside: true, log: [] });
    bot.automations.unshift({ id: "dehors", name: automation, instruction: "Relance la personne.", enabled: true, trigger: { type: "cron", expression: "0 9 * * 1", timezone: BOT_ZONE }, createdBy: "agent", fromOutside: true });
    this.touch();
  }
  /** Tout ce qui attend l'accord de la personne vient d'un tour ouvert par l'extérieur. */
  swayed(name: string): void {
    const { bot, facts, activity } = this.named(name);
    for (const fact of facts) if (fact.essential === "proposed") fact.trust = "external";
    for (const item of activity) if (item.type === "out") item.fromOutside = true;
    for (const goal of bot.goals) if (goal.status === "claimed") goal.fromOutside = true; else if (goal.nextStep) { goal.stepFromOutside = true; if (goal.log[0]) goal.log[0].fromOutside = true; }
    this.touch();
  }
  /** Un passage qui n'a rien changé, et ce que le modèle n'a pas su lire. */
  misread(name: string, rejected: BotPass["rejected"], summary = ""): void {
    this.named(name).bot.passes.unshift({ id: `c_${++this.made}`, kind: "week", status: "nothing", startedAt: BOT_NOW, finishedAt: BOT_NOW, summary, operations: [], rejected, undoable: false });
    this.touch();
  }
  fail(): void { this.down = true; this.wake(); }
  recover(): void { this.down = false; }
  /** Demandes que la page laisse en attente. Celles qu'elle a abandonnées ne comptent pas. */
  get waiting(): number { return [...this.waiters.values()].filter(route => !route.request().failure()).length; }
  hold(action: BotCall["action"]): void {
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    this.held.set(action, { answered, answer });
  }
  release(action: BotCall["action"]): void { this.held.get(action)?.answer(); this.held.delete(action); }
  /** Le passage lancé aboutit : il garde un souvenir de plus. */
  finishPass(name: string): void {
    const kept = this.named(name), pass = kept.bot.passes.find(item => item.status === "running");
    if (!pass) throw new Error("Aucun passage en cours.");
    const added = this.fact(kept, { text: "Les hôtes répondent surtout le soir.", subject: "clients/hôtes", kind: "fact", trust: "agent", source: { label: "Nightly pass", at: BOT_NOW } });
    for (const other of kept.bot.passes) other.undoable = false;
    Object.assign(pass, { status: "done", finishedAt: BOT_NOW, summary: "One learned.", operations: [{ op: "add", fact: added.id, text: added.text }], undoable: true } satisfies Partial<BotPass>);
    this.touch();
  }

  /** Branche le faux service avant le chargement de la page. */
  async route(route: Route): Promise<void> {
    const body = route.request().postDataJSON() as BotCall & { launcher?: string };
    try {
      if (this.unknown) throw new Refused("Not found.", 404);
      if (!body.launcher) throw new Refused("Unknown page.", 403);
      if (this.down) throw new Refused("The service is restarting.", 503);
      await this.held.get(body.action)?.answered;
      const refusal = this.refusals.get(body.action);
      if (refusal) throw new Refused(refusal);
      const reply = await this.handle(body, route);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
    } catch (cause) {
      if (this.ended || route.request().failure()) return;
      const status = cause instanceof Refused ? cause.status : 500;
      await route.fulfill({ status, contentType: "text/plain; charset=utf-8", body: cause instanceof Error ? cause.message : String(cause) }).catch(() => {});
    }
  }
  close(): void { this.ended = true; for (const action of [...this.held.keys()]) this.release(action); this.wake(); }

  private wake(): void { for (const waiter of this.waiters.keys()) waiter(); this.waiters.clear(); }
  private touch(): void { this.revision++; for (const kept of this.bots.values()) this.count(kept); this.wake(); }
  private count({ bot, facts, activity, notifications }: Kept): void {
    bot.proposals = facts.filter(fact => fact.essential === "proposed" && fact.status === "active");
    bot.outbox = activity.filter(item => item.type === "out").filter(item => item.status === "waiting" && !item.decidedAt);
    bot.unread = notifications.filter(item => !item.read).length;
    bot.waiting = bot.proposals.length + bot.outbox.length + bot.goals.filter(goal => goal.status === "proposed" || goal.status === "claimed" || goal.stalled >= 3).length;
  }
  private list(): BotSummary[] {
    return [...this.bots.values()].map(kept => {
      this.count(kept);
      const { id, name, state, problem, unreadable, model, sessionId, unread, waiting, started, nextAt } = kept.bot;
      return { id, name, state, model, unread, waiting, started, ...(problem ? { problem } : {}), ...(unreadable ? { unreadable } : {}), ...(sessionId ? { sessionId } : {}), ...(nextAt ? { nextAt } : {}) };
    });
  }
  private detail(kept: Kept) { this.count(kept); return { bot: kept.bot }; }
  private get(id: string): Kept { return this.bots.get(id) ?? refuse("This bot no longer exists."); }
  private fact(kept: Kept, values: Pick<BotFact, "text" | "subject" | "kind" | "trust" | "source">): BotFact {
    const added: BotFact = { id: `f_${++this.made}`, status: "active", essential: "no", createdAt: BOT_NOW, validFrom: BOT_NOW, reads: 0, ...values };
    kept.facts.unshift(added);
    return added;
  }

  /** Un nom à la fois, sans regarder la casse ni les espaces autour. */
  private unique(name: string, self?: Kept): void {
    const same = (other: string) => other.trim().toLowerCase() === name.trim().toLowerCase();
    if ([...this.bots.values()].some(kept => kept !== self && same(kept.bot.name))) refuse(`A bot is already named ${name.trim()}.`);
  }

  private async handle(body: BotCall, route: Route): Promise<unknown> {
    if (body.action === "list") return { revision: this.revision, bots: this.list() } satisfies BotAnswer<"list">;
    if (body.action === "watch") {
      if (body.wait === false) this.passing++;
      else if (body.revision === this.revision && !this.ended) await new Promise<void>(resolve => { this.waiters.set(resolve, route); });
      if (this.down) throw new Refused("The service is restarting.", 503);
      const fresh = this.fresh.filter(({ revision, item }) => revision > body.revision && !this.bots.get(item.bot)?.notifications.find(({ id }) => id === item.id)?.read).map(({ item }) => item);
      return { revision: this.revision, bots: this.list(), fresh } satisfies BotAnswer<"watch">;
    }
    if (body.action === "create") {
      this.unique(body.settings.name);
      const kept = this.add(body.settings.name, "empty");
      kept.bot.settings = { ...defaults(body.settings.name), ...body.settings };
      if (body.settings.model) kept.bot.model = body.settings.model;
      this.touch();
      return this.detail(kept);
    }
    if (body.action === "connectors") return { connectors: this.connectors } satisfies BotAnswer<"connectors">;
    if (body.action === "notifications" || body.action === "read") {
      const chosen = body.bot ? [this.get(body.bot)] : [...this.bots.values()];
      if (body.action === "read") {
        for (const { notifications } of chosen) for (const item of notifications) if (!body.ids || body.ids.includes(item.id)) item.read = true;
        this.touch();
        return {};
      }
      const items = chosen.flatMap(kept => kept.notifications.map(item => ({ ...item, bot: kept.bot.id })));
      return paged(items, body.before, "This notification does not exist.") satisfies BotAnswer<"notifications">;
    }
    const kept = this.get(body.bot), before = this.revision;
    const reply = await this.about(kept, body);
    if (!READS.has(body.action) && this.revision === before) this.touch();
    return reply;
  }

  /** Messageries que ce service sait relier. */
  readonly connectors: BotConnector[] = [{ type: "telegram", label: "Telegram", logo: telegramLogo, steps: ["In Telegram, open @BotFather and send /newbot.", "BotFather answers with a token. Give it to Octave."],
    fields: [{ name: "token", label: "Bot token", help: "From @BotFather. It looks like 123456:ABC-DEF.", secret: true }] },
    { type: "discord", logo: discordLogo, mentions: true, prefix: "!", label: "Discord", steps: [], fields: [{ name: "token", label: "Bot token", help: "From Discord.", secret: true }] },
    { type: "whatsapp", logo: whatsappLogo, qr: "I understand that Baileys is unofficial and I risk account suspension. I will link a separate WhatsApp account dedicated to this bot.", label: "WhatsApp (experimental)", steps: ["Use a dedicated number."], fields: [] }];
  private readonly setups = new Map<string, { id: string; type: string; grants: string[]; filter: string; confirmed: boolean }>();
  authorize(name: string): void {
    const setup = this.setups.get(this.named(name).bot.id) ?? refuse("No setup pending.");
    setup.confirmed = true;
  }
  proposeDraft(name: string): void {
    this.named(name).bot.gmail!.drafts.push({ id: "another", to: "lea@example.org", subject: "Projet", body: "Bonjour" });
    this.touch();
  }
  /** Messagerie déjà reliée, puis refusée. */
  cut(name: string, label: string, person: string): void {
    const { bot, notifications } = this.named(name);
    const id = `l_${++this.made}`;
    notifications.unshift({ id: `n_${++this.made}`, at: BOT_NOW, kind: "error", title: `${label} is disconnected`, text: `${label} refused this token.`, read: false, target: { view: "connections", id } });
    bot.links = [{ id, type: label.toLowerCase(), label, account: "@nova_essai_bot", person, linkedAt: BOT_NOW, state: "offline", problem: `${label} refused this token.` }];
    this.touch();
  }
  private invite(type?: string) { return { code: "ABCDE23456", until: "2099-01-01T00:00:00.000Z", ...(type === "telegram" && { url: "https://t.me/nova_essai_bot?start=ABCDE23456" }) }; }
  /** La personne a envoyé son code depuis sa messagerie. */
  pair(name: string, person: string): void {
    const { bot } = this.named(name), [link] = bot.links;
    delete link!.pairing;
    link!.person = person;
    this.touch();
  }

  private async about(kept: Kept, body: Exclude<BotCall, { action: "list" | "watch" | "create" | "notifications" | "read" | "connectors" }>): Promise<unknown> {
    const { bot, facts } = kept;
    if (bot.unreadable && body.action !== "remove") refuse(bot.problem!);
    const known = (id: string) => facts.find(item => item.id === id) ?? refuse("This memory no longer exists.");
    switch (body.action) {
      case "get": return this.detail(kept);
      case "start": case "stop":
        bot.state = body.action === "start" ? "idle" : "stopped";
        // Son moteur se ferme, comme le vrai : la page perd la connexion à sa conversation.
        if (body.action === "stop") { const engine = kept.engine && this.world.engines.get(kept.engine); delete kept.engine; if (engine) setTimeout(() => void engine.close().catch(() => {}), 50); }
        delete bot.problem;
        return this.detail(kept);
      case "remove": this.bots.delete(bot.id); return {};
      case "open": return this.open(kept);
      case "update": {
        if (body.change.name !== undefined && !body.change.name.trim()) refuse("A bot needs a name.");
        if (body.change.name !== undefined) this.unique(body.change.name, kept);
        // Des heures de silence absentes du changement restent en place : seul `null` les retire, comme dans le vrai service.
        const { notifications: wanted, ...change } = body.change, { quiet: silence, ...former } = bot.settings.notifications;
        Object.assign(bot.settings, change);
        if (wanted) { const { quiet = silence, ...rest } = wanted; bot.settings.notifications = { ...former, ...rest, ...(quiet ? { quiet } : {}) }; }
        bot.name = bot.settings.name;
        if (body.change.model !== undefined) delete kept.broken;
        if (body.change.model !== undefined) bot.model = body.change.model || "openai/gpt-essai";
        return this.detail(kept);
      }
      case "memory": return this.memory(kept, body);
      case "trace": {
        const fact = known(body.id), before: BotFact[] = [];
        for (let next = fact; ;) { const old = facts.find(item => item.supersededBy === next.id && !next.mergedFrom?.includes(item.id)); if (!old) break; before.push(old); next = old; }
        return { fact, before, merged: facts.filter(item => fact.mergedFrom?.includes(item.id)) } satisfies BotAnswer<"trace">;
      }
      case "page": {
        const about = facts.filter(item => item.status === "active" && within(item.subject, body.subject));
        return { subject: body.subject, body: about.map(item => item.text).join(" "), generatedAt: BOT_NOW, facts: about } satisfies BotAnswer<"page">;
      }
      case "remember": {
        const old = body.id ? known(body.id) : undefined;
        const fact = this.fact(kept, { text: body.text, subject: body.subject, kind: body.kind, trust: "owner", source: { label: "Added by you", at: BOT_NOW } });
        fact.essential = body.essential || old?.essential === "yes" ? "yes" : "no";
        if (old) Object.assign(old, { status: "superseded", validTo: BOT_NOW, supersededBy: fact.id, essential: "no" } satisfies Partial<BotFact>);
        return { fact } satisfies BotAnswer<"remember">;
      }
      case "fact": {
        const fact = known(body.id);
        if (body.do === "erase") { facts.splice(facts.indexOf(fact), 1); return {}; }
        if (body.do === "accept" || body.do === "promote") Object.assign(fact, { essential: "yes", trust: "owner" } satisfies Partial<BotFact>);
        else if (body.do === "decline" || body.do === "demote") fact.essential = "no";
        else fact.status = body.do === "forget" ? "forgotten" : "active";
        return { fact } satisfies BotAnswer<"fact">;
      }
      case "link": {
        if (body.type === "telegram" && !/^\d+:/.test(body.credentials.token ?? "")) refuse("This is not a Telegram bot token. BotFather gives one that looks like 123456:ABC-DEF.");
        const label = this.connectors.find(item => item.type === body.type)!.label;
        const link: BotLink = { id: `l_${++this.made}`, type: body.type, label, account: "@nova_essai_bot", pairing: true, state: "online", ...(body.mentions && { mentions: true }) };
        bot.links = [link, ...bot.links.filter(item => item.type !== body.type)];
        return { link, invite: this.invite(link.type) } satisfies BotAnswer<"link">;
      }
      case "authorize": {
        if (this.setups.has(bot.id)) refuse("Cancel the previous setup first.");
        if (body.type === "gmail" && (!body.grants?.length || !body.clientId || !body.clientSecret)) refuse("Missing access.");
        const id = `setup_${++this.made}`;
        this.setups.set(bot.id, { id, type: body.type, grants: body.grants ?? [], filter: body.filter ?? "", confirmed: false });
        return { id } satisfies BotAnswer<"authorize">;
      }
      case "authorization": {
        const setup = this.setups.get(bot.id) ?? refuse("Unknown setup.");
        if (setup.id !== body.id) refuse("Unknown setup.");
        if (body.cancel || setup.confirmed) this.setups.delete(bot.id);
        if (body.cancel) return {};
        if (!setup.confirmed) return setup.type === "gmail" ? { url: "https://accounts.google.com/o/oauth2/v2/auth?test" }
          : { qr: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
        if (setup.type === "gmail") {
          bot.gmail = { account: "bot@example.org", grants: setup.grants, filter: setup.filter, lastSync: BOT_NOW,
            drafts: setup.grants.includes("draft") ? [{ id: "first", to: "camille@example.org", subject: "Projet", body: "Salut !" }] : [] };
          return { done: true };
        }
        const link: BotLink = { id: `l_${++this.made}`, type: "whatsapp", label: "WhatsApp (experimental)", account: "Bot", pairing: true, state: "online" };
        bot.links.unshift(link);
        return { done: true, link, invite: this.invite() } satisfies BotAnswer<"authorization">;
      }
      case "integration": {
        const link = bot.links.find(item => item.id === body.id);
        const target = (body.id === "gmail" ? bot.gmail : link) ?? refuse("No connection.");
        if (body.do === "disable") target.disabled = true;
        if (body.do === "enable") delete target.disabled;
        if (body.do === "remove" && body.id === "gmail") delete bot.gmail;
        if (body.do === "mentions-on" && link) link.mentions = true;
        if (body.do === "mentions-off" && link) delete link.mentions;
        if (body.do === "ping") return { message: `Test sent to ${link?.person}.` };
        return { message: body.do === "test" ? "Access verified." : "Updated." };
      }
      case "draft": {
        const gmail = bot.gmail ?? refuse("No Gmail connection.");
        if (body.approve !== (body.id === "another")) refuse("Unexpected draft decision.");
        gmail.drafts = gmail.drafts.filter(item => item.id !== body.id);
        return {};
      }
      case "link-invite": return { invite: this.invite(bot.links.find(link => link.id === body.id)?.type) } satisfies BotAnswer<"link-invite">;
      case "link-remove": bot.links = bot.links.filter(link => link.id !== body.id); return {};
      case "consolidate": {
        if (bot.passes.some(pass => pass.status === "running")) refuse("A pass is already running.");
        const pass: BotPass = { id: `c_${++this.made}`, kind: body.kind, status: "running", startedAt: BOT_NOW, summary: "", operations: [], rejected: [], undoable: false };
        bot.passes.unshift(pass);
        if (!this.holdPasses) setTimeout(() => { if (!this.ended && pass.status === "running") this.finishPass(bot.name); }, 900);
        return { pass } satisfies BotAnswer<"consolidate">;
      }
      case "undo": {
        const pass = bot.passes.find(item => item.id === body.pass) ?? refuse("This pass no longer exists.");
        for (const operation of pass.operations) this.revert(kept, operation);
        Object.assign(pass, { status: "undone", undoable: false } satisfies Partial<BotPass>);
        return { pass } satisfies BotAnswer<"undo">;
      }
      case "goal": {
        const old = body.id ? bot.goals.find(goal => goal.id === body.id) : undefined;
        const goal: BotGoal = old ? Object.assign(old, body.definition) : { ...body.definition, id: `g_${++this.made}`, status: "active", createdAt: BOT_NOW, used: 0, stalled: 0, log: [] };
        if (!old) bot.goals.unshift(goal);
        return { goal } satisfies BotAnswer<"goal">;
      }
      case "goal-status": {
        const goal = bot.goals.find(item => item.id === body.id) ?? refuse("This goal no longer exists.");
        goal.status = body.do === "accept" ? goal.status === "claimed" ? "done" : "active" : body.do === "decline" ? goal.status === "proposed" ? "dropped" : "active"
          : body.do === "pause" ? "paused" : body.do === "drop" ? "dropped" : "active";
        goal.stalled = 0;
        return { goal } satisfies BotAnswer<"goal-status">;
      }
      case "session-stop": {
        const session = bot.sessions.find(item => item.id === body.id) ?? refuse("This session does not exist.");
        Object.assign(session, { status: "stopped", problem: "You stopped it." } satisfies Partial<BotSession>);
        delete session.question;
        return { session } satisfies BotAnswer<"session-stop">;
      }
      case "automation": {
        const { draft } = body, old = draft.id ? bot.automations.find(item => item.id === draft.id) : undefined, id = old?.id ?? `a_${(++this.made).toString(16).padStart(10, "0")}`;
        const trigger: BotAutomation["trigger"] = draft.trigger.type === "hook" ? { type: "hook", url: `http://127.0.0.1:4517/hooks/${id}` } : draft.trigger;
        const nextAt = trigger.type === "cron" ? new Cron(trigger.expression, { timezone: trigger.timezone, paused: true }).nextRun(new Date(BOT_NOW))?.toISOString() : trigger.type === "once" ? trigger.at : undefined;
        const automation: BotAutomation = { id, name: draft.name, instruction: draft.instruction, enabled: draft.enabled, trigger, createdBy: old?.createdBy ?? "owner", ...(nextAt ? { nextAt } : {}) };
        if (old) bot.automations[bot.automations.indexOf(old)] = automation; else bot.automations.unshift(automation);
        return { automation, ...(!old && trigger.type === "hook" ? { secret: this.secret() } : {}) } satisfies BotAnswer<"automation">;
      }
      case "automation-do": {
        const automation = bot.automations.find(item => item.id === body.id) ?? refuse("This automation no longer exists.");
        if (body.do === "remove") { bot.automations.splice(bot.automations.indexOf(automation), 1); return {}; }
        if (body.do === "run") Object.assign(automation, { lastAt: BOT_NOW, lastResult: "delivered" } satisfies Partial<BotAutomation>);
        else automation.enabled = body.do === "enable";
        return { automation } satisfies BotAnswer<"automation-do">;
      }
      case "automation-secret": return { secret: this.secret() } satisfies BotAnswer<"automation-secret">;
      case "channel": {
        const old = body.id ? bot.channels.find(item => item.id === body.id) : undefined;
        const channel = { id: old?.id ?? `o_${++this.made}`, type: "webhook" as const, name: body.name, url: body.url, enabled: body.enabled };
        if (old) bot.channels[bot.channels.indexOf(old)] = channel; else bot.channels.push(channel);
        return { channel } satisfies BotAnswer<"channel">;
      }
      case "channel-remove": bot.channels = bot.channels.filter(item => item.id !== body.id); return {};
      case "activity": return paged(kept.activity, body.before, "This line does not exist.") satisfies BotAnswer<"activity">;
      case "decide": {
        const item = kept.activity.find(entry => entry.id === body.id);
        if (item?.type !== "out" || item.status !== "waiting") return refuse("This message is no longer waiting.");
        Object.assign(item, { status: body.approve ? "sent" : "rejected", decidedAt: BOT_NOW });
        return { item } satisfies BotAnswer<"decide">;
      }
    }
  }

  private memory({ facts }: Kept, { query, subject, status = "active", kind, essential, offset = 0 }: CallOf<"memory"> & { essential?: true }): BotAnswer<"memory"> {
    const words = plain(query ?? "").split(/\s+/).filter(Boolean), active = facts.filter(fact => fact.status === "active"), counts = new Map<string, number>();
    for (const fact of active) counts.set(fact.subject, (counts.get(fact.subject) ?? 0) + 1);
    const found = facts.filter(fact => fact.status === status && (!subject || within(fact.subject, subject)) && (!kind || fact.kind === kind) && (!essential || fact.essential === "yes")
      && words.every(word => plain(`${fact.text} ${fact.subject}`).includes(word))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { facts: found.slice(offset, offset + PAGE), total: found.length, subjects: [...counts].map(([name, count]) => ({ subject: name, facts: count })),
      essential: { tokens: active.filter(fact => fact.essential === "yes").reduce((sum, fact) => sum + tokens(fact.text), 0), limit: LIMIT } };
  }

  private revert({ facts }: Kept, operation: PassOperation): void {
    if (operation.op === "page") return;
    const fact = facts.find(item => item.id === operation.fact);
    if (!fact) return;
    if (operation.op === "retire") { fact.status = "active"; delete fact.validTo; return; }
    if (operation.op === "promote" || operation.op === "demote") { fact.essential = operation.op === "promote" ? "no" : "yes"; return; }
    fact.status = "forgotten";
    for (const old of facts) if (old.supersededBy === fact.id) { old.status = "active"; delete old.supersededBy; delete old.validTo; }
  }

  private secret(): string { return `secret-essai-${++this.made}`; }

  /** Démarre un faux moteur pour la conversation du bot, ou rejoint celui qui la sert. */
  private async open(kept: Kept): Promise<BotAnswer<"open">> {
    const { bot } = kept, launcher = homeLauncher(this.world);
    if (kept.broken) refuse(kept.broken);
    if (!kept.engine) {
      const id = await launcher.start({ folder: launcher.path(bot.settings.folder || `bot-${bot.id}`), model: bot.model }), engine = this.world.engines.get(id)!;
      for (const [asked, answered] of kept.past) { engine.userMessage(asked); engine.assistantMessage(answered); engine.trace({ type: "turn_settled", agentId: "main", durationMs: 0, resultStatus: null, reusable: true } as never); }
      engine.turn = async prompt => `${bot.name} a bien reçu : ${prompt}`;
      kept.engine = id;
      bot.sessionId = engine.log.identity.sessionId;
    }
    bot.state = "idle";
    delete bot.problem;
    this.touch();
    return { engine: kept.engine, link: this.world.gui!.mintLink(kept.engine, `/sessions/${encodeURIComponent(bot.sessionId!)}`) };
  }
}

const READS = new Set<BotCall["action"]>(["get", "memory", "page", "trace", "activity", "open"]);
const within = (subject: string, parent: string) => subject === parent || subject.startsWith(`${parent}/`);

const known = new WeakMap<OctaveWorld, FakeBots>();
/** Faux service du scénario, branché avant l'ouverture. La page y vit le 29 décembre 2026 à 14 h 20, heure de Paris. */
export function fakeBots(world: OctaveWorld): FakeBots {
  const existing = known.get(world);
  if (existing) return existing;
  if (world.gui) throw new Error("Les bots se préparent avant l'ouverture de l'interface.");
  const bots = new FakeBots(world), previous = world.beforeOpen;
  known.set(world, bots);
  world.contextOptions = { viewport: { width: 1440, height: 900 }, timezoneId: BOT_ZONE, ...world.contextOptions };
  world.beforeOpen = async page => {
    await previous?.(page);
    await page.route("**/api/bots", route => bots.route(route));
    // L'heure avance normalement : seule l'origine change. Les minuteurs du navigateur restent les vrais.
    await page.addInitScript(start => {
      const Real = Date, shift = start - Real.now();
      globalThis.Date = class extends Real {
        constructor(...values: unknown[]) { if (values.length) super(...values as [number]); else super(Real.now() + shift); }
        static override now() { return Real.now() + shift; }
      } as DateConstructor;
    }, Date.parse(BOT_NOW));
  };
  return bots;
}

After(function (this: OctaveWorld) { known.get(this)?.close(); });
