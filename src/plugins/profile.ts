// Installation privée par environnement. Aucun BotStore, moteur ou historique n’est créé pour le profil.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BotRequest } from "../../gui/bot-contract.ts";
import { SESSION_ID } from "../../gui/session-id.ts";
import type { Gmail } from "../../gui/server/bot-integrations.ts";
import { AgentRunError } from "../agent-run.ts";
import type { BotStore } from "../bot/store.ts";
import { ensurePrivateDirectory, privateEntry } from "../private-entry.ts";
import { installable } from "./catalog.ts";
import { previousSetup, previousURLs } from "./previous.ts";
import { googleApp, hasGoogleApp } from "./google-app.ts";
import { ProfileMail } from "./mail.ts";
import { ownerTurn, PluginRegistry, type RegistryRequest } from "./registry.ts";
import type { Plugin } from "./types.ts";
import type { PluginVault } from "./vault.ts";

class Metadata {
  readonly directory: string;
  private readonly db: DatabaseSync;
  constructor(settings: string) {
    this.directory = join(settings, "plugins");
    ensurePrivateDirectory(this.directory);
    const path = join(this.directory, "library.db");
    if (!privateEntry(path, false, true)) writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    this.db = new DatabaseSync(path);
    this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
  }
  write<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = work(); this.db.exec("COMMIT"); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  meta(key: string) { return this.db.prepare("SELECT value FROM meta WHERE key=?").get(key)?.value as string | undefined; }
  setMeta(key: string, value: string | undefined) {
    if (value === undefined) this.db.prepare("DELETE FROM meta WHERE key=?").run(key);
    else this.db.prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)").run(key, value);
  }
  close() { this.db.close(); }
}

type Recipient = { id: string; name: string };
type Legacy = Recipient & { store: BotStore; plugins: PluginRegistry };
type Grant = { plugin: string; session: string; revision: string; token: string };
type Use = Extract<RegistryRequest, { action: "plugins" | "plugin-tools" | "plugin-call" }>;
type Change = Extract<BotRequest, { action: "plugin-install" | "plugin-grant" }>;
type Connect = Extract<BotRequest, { action: "plugin-connect" }>;
const everywhere = "all";
const denied = (): never => { throw new AgentRunError("Plugin access changed. Review Plugins in this local profile."); };

export class ProfilePlugins {
  private readonly store: Metadata;
  private readonly registry: PluginRegistry;
  readonly mail: ProfileMail;
  private readonly settings: string;
  private readonly sessions: () => Recipient[];
  private readonly bots: () => Legacy[];
  // Un accord donné à une session ou à un bot ne survit ni à celle-ci, ni au service, ni à une révision de l’outil.
  // « Toutes les sessions » est gardé, lié à la cible acceptée : chaque session reçoit alors son propre accord à l’usage.
  private readonly grants = new Set<Grant>();
  /** Se reconnecter à son compte coupe le serveur un instant : les accès donnés attendent le même serveur, jamais un autre. */
  private readonly held = new Map<string, { place: string; sessions: string[] }>();
  private holders(plugin: string) { return [...this.grants].filter(g => g.plugin === plugin).map(g => g.session); }
  private hold(plugin: string) {
    const place = this.registry.place(plugin), held = this.held.get(plugin), sessions = [...new Set([...this.holders(plugin), ...(held && held.place === place ? held.sessions : [])])];
    if (place && sessions.length) this.held.set(plugin, { place, sessions }); else this.held.delete(plugin);
  }
  /** Un accès retiré par la personne n'attend plus son retour. */
  private drop(plugin: string, gone: (session: string) => boolean) {
    for (const grant of this.grants) if (grant.plugin === plugin && gone(grant.session)) this.grants.delete(grant);
    const held = this.held.get(plugin);
    if (held) held.sessions = held.sessions.filter(id => !gone(id));
  }
  constructor(settings: string, sessions: () => Recipient[], bots: () => Legacy[], vault?: PluginVault, gmail?: Gmail) {
    this.store = new Metadata(settings);
    this.settings = settings; this.sessions = sessions; this.bots = bots;
    this.mail = new ProfileMail(this.store, bots, gmail, client => this.registry.sharesGoogle(client));
    this.registry = new PluginRegistry({ store: this.store, mail: this.mail, google: () => googleApp(settings) }, vault);
  }
  private installed() { return [...installable, ...previousURLs.keys(), ...previousSetup.map(p => p.id)].filter(id => this.store.meta(`added:${id}`) === "yes"); }
  private eligible(id: string, plugin: string) {
    if (SESSION_ID.test(id)) return this.sessions().some(s => s.id === id);
    // Un partage MCP ne supplante jamais une intégration ou un import du bot.
    const bot = this.bots().find(b => b.id === id);
    return !!bot && !this.registry.sessionOnly(plugin) && !bot.plugins.has(plugin);
  }
  private valid(grant: Grant) {
    return this.grants.has(grant) && this.registry.version(grant.plugin) === grant.revision && this.eligible(grant.session, grant.plugin);
  }
  private open(plugin: string) {
    const identity = this.registry.identity(plugin);
    return !!identity && this.store.meta(`everywhere:${plugin}`) === identity;
  }
  private prune() {
    for (const grant of this.grants) if (!this.valid(grant)) this.grants.delete(grant);
    for (const plugin of this.registry.active()) if (this.open(plugin)) for (const { id } of this.sessions()) {
      if (![...this.grants].some(g => g.plugin === plugin && g.session === id)) this.grants.add({ plugin, session: id, revision: this.registry.version(plugin)!, token: randomUUID() });
    }
    // Revenu seul après un essai abandonné ou une panne : les sessions qui l'avaient le retrouvent.
    for (const [plugin, { place, sessions }] of this.held) {
      const revision = this.registry.version(plugin);
      if (revision && place === this.registry.place(plugin)) for (const session of sessions) {
        if (this.eligible(session, plugin) && !this.holders(plugin).includes(session)) this.grants.add({ plugin, session, revision, token: randomUUID() });
      }
    }
    for (const bot of this.bots()) {
      const names = [...this.grants].filter(g => g.session === bot.id).map(g => g.plugin).sort().join(" ") || undefined;
      if (!names !== !bot.store.meta("pluginsShared")) bot.store.setMeta("pluginsShared", names && randomUUID());
      if (names !== bot.store.meta("pluginsSharedNames")) bot.store.setMeta("pluginsSharedNames", names);
    }
  }
  private async library() {
    const result = await this.registry.request({ action: "plugins", bot: "profile" });
    if (!result.plugins) return denied();
    this.prune();
    // Gardé à part des fonctions choisies : les revoir, ou changer un réglage, n'ouvre pas le plugin aux autres sessions.
    const limited = (p: Plugin) => this.store.meta(`limited:${p.id}`) === "yes" || !!p.mcp?.selected && this.store.meta(`everywhere:${p.id}`) === undefined;
    return { ...result, ...(hasGoogleApp(this.settings) ? { google: true as const } : {}), installed: this.installed(), sessions: this.sessions(), plugins: (result.plugins as Plugin[]).map(p => ({ ...p, ...(limited(p) ? { limited: true as const } : {}),
      granted: [...(this.open(p.id) ? [everywhere] : []), ...[...this.grants].filter(g => g.plugin === p.id).map(g => g.session)] })) };
  }
  /** Un seul accord : vérifier le serveur, allumer ses lectures et choisir qui s’en sert. */
  async connect(request: Connect, connected: () => boolean) {
    const { plugin, session } = request, base = { bot: "profile", plugin } as const;
    if (request.bot !== "profile" || request.consent !== true || session !== undefined && session !== everywhere && !this.eligible(session, plugin)) return denied();
    const find = async () => (await this.library()).plugins.find(p => p.id === plugin) ?? denied();
    const before = this.registry.identity(plugin), only = session !== undefined && session !== everywhere,
      // « Seulement cette session » retire les autres sessions ; un bot a son propre accord.
      live = this.holders(plugin), waiting = (this.held.get(plugin)?.sessions ?? []).filter(id => !live.includes(id));
    this.hold(plugin);
    // Choisir d'autres fonctions ne relance rien : sinon un paquet passerait à une nouvelle version sans que la personne l'ait demandé.
    const choosing = request.tools !== undefined && !Object.keys(request.bindings ?? {}).length && this.registry.live(plugin);
    if (!choosing) await this.registry.request({ ...base, action: "plugin-inspect", revision: request.revision, consent: true, bindings: request.bindings ?? {} }, connected);
    let row = await find();
    if (choosing && row.revision !== request.revision) return denied();
    // Un choix déjà fait et toujours valable prime. Sinon, rien qui puisse modifier quoi que ce soit sans une case cochée.
    const tools = request.tools ?? row.mcp?.selected ?? row.mcp?.tools?.filter(tool => !tool.writes).map(tool => tool.name) ?? [];
    if (session !== undefined) this.share(plugin, session === everywhere);
    if (tools.length) await this.registry.request({ ...base, action: "plugin-toggle", revision: row.revision, enabled: true, tools }, connected);
    const version = this.registry.version(plugin);
    // Revoir ses fonctions ne retire pas l’accès déjà donné à ce même serveur.
    const held = this.held.get(plugin), kept = [...(before !== undefined && before === this.registry.identity(plugin) ? live : []), ...(held && held.place === this.registry.place(plugin) ? waiting : [])];
    const again = new Set([...kept.filter(id => !(only && SESSION_ID.test(id))), ...(only ? [session] : [])]);
    if (only) for (const grant of this.grants) if (grant.plugin === plugin && SESSION_ID.test(grant.session)) this.grants.delete(grant);
    if (tools.length && version) for (const id of again) {
      if (!this.eligible(id, plugin)) continue;
      for (const grant of this.grants) if (grant.session === id && grant.plugin === plugin) this.grants.delete(grant);
      this.grants.add({ session: id, plugin, revision: version, token: randomUUID() });
    }
    this.held.delete(plugin);
    row = await find();
    return { plugin: row };
  }
  /** Vrai dès que la personne a accepté ce serveur une première fois. */
  async accepted(plugin: string) { await this.registry.settled(); return this.registry.identity(plugin) !== undefined; }
  async signIn(request: Extract<BotRequest, { action: "plugin-signin" }>) {
    if (request.bot !== "profile") return denied();
    this.prune(); this.hold(request.plugin);
    return this.registry.signIn(request);
  }
  private share(plugin: string, all: boolean) {
    this.store.setMeta(`everywhere:${plugin}`, all ? this.registry.identity(plugin) : undefined);
    this.store.setMeta(`limited:${plugin}`, all ? undefined : "yes");
  }
  async change(request: Change) {
    const { plugin } = request;
    if (request.bot !== "profile") return denied();
    if (request.action === "plugin-install") {
      const pending = request.remove === true && previousSetup.some(p => p.id === plugin) && this.installed().includes(plugin);
      if ((!installable.has(plugin) && !pending) || this.registry.version(plugin)) return denied();
      await this.registry.install(plugin, request.remove);
      return {};
    }
    const { session, revision, enabled } = request;
    const version = this.registry.version(plugin);
    if (session === everywhere) {
      if (typeof enabled !== "boolean" || !version || this.registry.consent(plugin) !== revision) return denied();
      this.share(plugin, enabled);
      // Retirer l’accès général retire aussi les accords qu’il a donnés aux sessions, pas ceux des bots.
      if (!enabled) this.drop(plugin, id => SESSION_ID.test(id));
      this.prune();
      return {};
    }
    if (SESSION_ID.test(session) && this.open(plugin)) return denied();
    if (typeof enabled !== "boolean" || !version || this.registry.consent(plugin) !== revision || !this.eligible(session, plugin)) return denied();
    this.drop(plugin, id => id === session);
    if (enabled) this.grants.add({ session, plugin, revision: version, token: randomUUID() });
    this.prune();
    return {};
  }
  async jira(request: import("./jira.ts").JiraRequest) {
    try { return await this.registry.jira(request); }
    finally { this.prune(); }
  }
  async request(request: RegistryRequest, connected: () => boolean) {
    if ("scope" in request) return denied();
    if ("session" in request) return this.use(request, request.session!, connected);
    if (request.action === "plugins") return request.active ? denied() : this.library();
    if (request.action === "plugin-tools" && request.plugin === "gmail" &&
      (!request.revision || request.revision !== this.registry.consent("gmail"))) return denied();
    const before = request.action === "plugin-import" && request.replace ? (await this.library()) : undefined, known = new Set(before?.plugins.map(p => p.id));
    const result = await this.registry.request(request, connected);
    if (request.action === "plugin-remove" || request.action === "plugin-toggle") this.held.delete(request.plugin);
    if (request.action === "plugin-remove") for (const key of ["added", "everywhere", "limited"]) this.store.setMeta(`${key}:${request.plugin}`, undefined);
    if (request.action === "plugin-import" && request.replace) {
      const { replace } = request, renamed = result.plugins?.find(p => !known.has(p.id))?.id ?? replace;
      this.held.delete(replace);
      for (const key of ["everywhere", "limited"]) this.store.setMeta(`${key}:${replace}`, undefined);
      // Le nouveau réglage n'hérite d'aucun accès, mais reste réservé aux sessions que la personne choisira.
      if (before!.plugins.find(p => p.id === replace)?.limited) this.store.setMeta(`limited:${renamed}`, "yes");
    }
    if (request.action === "plugin-toggle" && request.enabled && (request.plugin === "gmail" || request.plugin === "notes")) this.store.setMeta(`added:${request.plugin}`, "yes");
    this.prune();
    return result;
  }
  async forBot(bot: Legacy, request: Use, connected: () => boolean) {
    const current = () => connected() && (request.scope === undefined || ownerTurn(bot.store, request.scope));
    if (request.action !== "plugins") return this.use(request, bot.id, current);
    const local = await bot.plugins.request(request, connected);
    const shared = await this.use(request, bot.id, current);
    if (!local.plugins || !shared.plugins) return denied();
    return { plugins: [...local.plugins, ...shared.plugins] };
  }
  private async use(request: Use, id: string, connected: () => boolean) {
    if (!connected() || typeof id !== "string" || (request.bot === "profile" && (!SESSION_ID.test(id) || !this.sessions().some(s => s.id === id)))) return denied();
    // Juste après un démarrage, les plugins reprennent encore : sans cette attente, la première cellule n'en verrait aucun.
    await this.registry.settled();
    if (!connected()) return denied();
    this.registry.wake();
    this.prune();
    const allowed = [...this.grants].filter(g => g.session === id);
    if (request.action === "plugins") return { plugins: allowed.map(({ plugin }) => ({ id: plugin, enabled: true, label: plugin, access: "", source: "" })) };
    const grant = allowed.find(g => g.plugin === request.plugin);
    if (!grant) return denied();
    const current = () => connected() && this.valid(grant);
    const base = { bot: "profile", plugin: grant.plugin, revision: grant.revision };
    // Partagé avec un bot, un plugin ne lui donne que ses lectures.
    const reads = (tool: string) => SESSION_ID.test(id) || !this.registry.writes(grant.plugin, tool);
    if (request.action === "plugin-call") {
      if (request.revision !== grant.token || !reads(request.tool)) return denied();
      const result = await this.registry.request({ ...base, action: "plugin-call", tool: request.tool, args: request.args }, current);
      if (!current() || !("result" in result) || !result.result) return denied();
      return { result: result.result };
    }
    const result = await this.registry.request({ ...base, action: "plugin-tools" }, current);
    if (!current() || !("tools" in result) || !result.tools) return denied();
    return { tools: result.tools.filter(tool => reads(tool.name)).map(tool => ({ ...tool, revision: grant.token })) };
  }
  async close() {
    this.grants.clear();
    await Promise.all([this.registry.close(), this.mail.close()]);
    this.store.close();
  }
}
