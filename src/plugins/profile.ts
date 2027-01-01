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
import { ProfileMail } from "./mail.ts";
import { ownerTurn, PluginRegistry, type RegistryRequest } from "./registry.ts";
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
const denied = (): never => { throw new AgentRunError("Plugin access changed. Review Plugins in this local profile."); };

export class ProfilePlugins {
  private readonly store: Metadata;
  private readonly registry: PluginRegistry;
  readonly mail: ProfileMail;
  private readonly sessions: () => Recipient[];
  private readonly bots: () => Legacy[];
  // Les accords de partage ne survivent ni à la session, ni au service, ni à une révision de l’outil.
  private readonly grants = new Set<Grant>();
  constructor(settings: string, sessions: () => Recipient[], bots: () => Legacy[], vault?: PluginVault, gmail?: Gmail) {
    this.store = new Metadata(settings);
    this.sessions = sessions; this.bots = bots;
    this.mail = new ProfileMail(this.store, bots, gmail);
    this.registry = new PluginRegistry({ store: this.store, mail: this.mail }, vault);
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
  private prune() {
    for (const grant of this.grants) if (!this.valid(grant)) this.grants.delete(grant);
    for (const bot of this.bots()) {
      const shared = [...this.grants].some(g => g.session === bot.id);
      if (shared !== !!bot.store.meta("pluginsShared")) bot.store.setMeta("pluginsShared", shared ? randomUUID() : undefined);
    }
  }
  private async library() {
    const result = await this.registry.request({ action: "plugins", bot: "profile" });
    if (!result.plugins) return denied();
    this.prune();
    return { ...result, installed: this.installed(), sessions: this.sessions(), plugins: result.plugins.map(p => ({ ...p,
      granted: [...this.grants].filter(g => g.plugin === p.id).map(g => g.session) })) };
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
    if (typeof enabled !== "boolean" || !version || this.registry.consent(plugin) !== revision || !this.eligible(session, plugin)) return denied();
    for (const grant of this.grants) if (grant.session === session && grant.plugin === plugin) this.grants.delete(grant);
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
    const result = await this.registry.request(request, connected);
    if (request.action === "plugin-remove") this.store.setMeta(`added:${request.plugin}`, undefined);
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
    this.prune();
    const allowed = [...this.grants].filter(g => g.session === id);
    if (request.action === "plugins") return { plugins: allowed.map(({ plugin }) => ({ id: plugin, enabled: true, label: plugin, access: "", source: "" })) };
    const grant = allowed.find(g => g.plugin === request.plugin);
    if (!grant) return denied();
    const current = () => connected() && this.valid(grant);
    const base = { bot: "profile", plugin: grant.plugin, revision: grant.revision };
    if (request.action === "plugin-call") {
      if (request.revision !== grant.token) return denied();
      const result = await this.registry.request({ ...base, action: "plugin-call", tool: request.tool, args: request.args }, current);
      if (!current() || !("result" in result) || !result.result) return denied();
      return { result: result.result };
    }
    const result = await this.registry.request({ ...base, action: "plugin-tools" }, current);
    if (!current() || !("tools" in result) || !result.tools) return denied();
    return { tools: result.tools.map(tool => ({ ...tool, revision: grant.token })) };
  }
  async close() {
    this.grants.clear();
    await Promise.all([this.registry.close(), this.mail.close()]);
    this.store.close();
  }
}
