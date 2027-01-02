// Le profil garde soit son propre accès OAuth, soit une référence au droit de recherche
// d’un bot. Le second cas passe toujours par la façade du bot, même après redémarrage.
import { randomUUID } from "node:crypto";
import type { MailReplies, MailRequest } from "../../gui/plugin-mail-contract.ts";
import type { Gmail } from "../../gui/server/bot-integrations.ts";
import { AgentRunError } from "../agent-run.ts";
import { access, forgetAccess, keepAccess } from "../bot/access.ts";
import { invoke as invokeBot } from "../bot/actions.ts";
import type { BotStore } from "../bot/store.ts";
import { maskCredentialPatterns } from "../secrets.ts";
import { fingerprint } from "./saved.ts";

type Store = Pick<BotStore, "directory" | "meta" | "setMeta" | "write">;
type Owner = { id: string; name: string; store: BotStore };
type Binding = { account: string; revision: string } & ({ ref: string } | { source: string; grant: string });
type Attempt = {
  id: string; abort: AbortController; timer: NodeJS.Timeout; work: Promise<void>;
  reply: MailReplies["plugin-mail-authorization"]; failed?: boolean;
};
const key = "profileGmail";
const refuse = (message = "Gmail access changed. Review the connection and permissions."): never => { throw new AgentRunError(message); };
const clientField = (v: unknown) => typeof v === "string" && v.length <= 512 && v.trim() && !/[\p{Cc}\u2028\u2029]/u.test(v);

function sourceOf({ id, name, store }: Owner) {
  const row = store.get<{ account: string; credentials: string; grants: string }>(
    "SELECT account, credentials, grants FROM integrations WHERE type = 'gmail' AND disabled = 0");
  if (!row) return;
  const grants: unknown = JSON.parse(row.grants);
  if (!Array.isArray(grants) || !grants.includes("search")) return;
  const revision = fingerprint([id, store.directory, row.account, row.credentials, grants, store.meta("gmailEpoch")]);
  return { source: id, name, account: row.account, revision };
}

export class ProfileMail {
  private readonly store: Store;
  private readonly bots: () => Owner[];
  private readonly gmail: Gmail;
  private attempt?: Attempt;
  private closed = false;
  private removing = false;
  private active = new AbortController();

  private readonly shared: (client: string) => Promise<boolean>;

  constructor(store: Store, bots: () => Owner[], gmail: Gmail = () => import("../connectors/gmail.ts"), shared: (client: string) => Promise<boolean> = async () => false) {
    this.store = store; this.bots = bots; this.gmail = gmail; this.shared = shared;
  }

  private binding(): Binding | undefined {
    const saved = this.store.meta(key);
    return saved ? JSON.parse(saved) : undefined;
  }
  private owner(binding: Extract<Binding, { source: string }>) {
    const bot = this.bots().find(item => item.id === binding.source);
    const source = bot && sourceOf(bot);
    if (source && source.account === binding.account && source.revision === binding.grant) return bot;
  }
  epoch(): string | undefined {
    if (this.closed) return;
    const binding = this.binding();
    if (binding && ("ref" in binding || this.owner(binding))) return binding.revision;
  }
  account() { return this.binding()?.account; }
  available(): boolean { return !!this.epoch(); }

  async invoke(args: unknown, current: () => boolean): Promise<{ ids: string[] }> {
    const binding = this.binding();
    const query = (args as { query?: unknown } | null)?.query;
    if (!binding || !args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length !== 1 ||
        !Object.hasOwn(args, "query") || typeof query !== "string" || !query.trim() || query.length > 500 ||
        /[\p{Cc}\u2028\u2029]/u.test(query) || maskCredentialPatterns(query) !== query) return refuse("Enter a Gmail search query without credentials.");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.active.signal, AbortSignal.timeout(30_000)]);
    const valid = () => !signal.aborted && current() && this.epoch() === binding.revision;
    const watch = setInterval(() => {
      try { if (!valid()) controller.abort(); } catch { controller.abort(); }
    }, 250).unref();
    try {
      if (!valid()) return refuse();
      let result: unknown;
      if ("source" in binding) {
        const bot = this.owner(binding);
        if (!bot) return refuse();
        result = await invokeBot(bot.store, "gmail.search", { query }, valid);
      } else {
        const api = await this.gmail();
        if (!valid()) return refuse();
        result = await api.execute(access(this.store, binding.ref), "search", { query }, signal);
      }
      if (!valid()) return refuse();
      const ids = (result as { ids: unknown }).ids;
      if (!Array.isArray(ids) || ids.length > 20 || ids.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) return refuse();
      return { ids };
    } catch { return refuse("Gmail search failed. Check the connection and permissions."); }
    finally { clearInterval(watch); }
  }

  async request(request: MailRequest): Promise<MailReplies[keyof MailReplies]> {
    if (this.closed || request.bot !== "profile") return refuse();
    const saved = this.binding();
    if (request.action === "plugin-mail") {
      const sources = this.bots().map(sourceOf).filter(source => source !== undefined);
      return { sources, ...(saved && { connection: { account: saved.account, revision: saved.revision,
        available: this.available(), ...("source" in saved && { source: saved.source }) } }) };
    }
    if (request.action === "plugin-mail-authorization") {
      const task = this.attempt;
      if (!task || task.id !== request.id) return refuse("This Google sign-in expired.");
      if (request.cancel === true || task.failed || task.reply.done) {
        await this.cancel(task);
        if (request.cancel === true) return {};
        if (task.failed) return refuse("Could not connect Gmail. Check the Desktop app client, Gmail API and Google consent.");
      }
      return task.reply;
    }
    if (this.attempt || this.removing) return refuse("Finish or cancel the current connection first.");
    if (request.action === "plugin-mail-disconnect") {
      if (!saved || request.confirmed !== true || request.revision !== saved.revision) return refuse();
      this.store.write(() => this.store.setMeta(key, undefined));
      this.active.abort(); this.active = new AbortController();
      if ("ref" in saved) {
        this.removing = true;
        try {
          const credentials = access(this.store, saved.ref);
          forgetAccess(this.store, saved.ref);
          // Google peut révoquer tous les jetons du même projet. Ne pas couper un bot du même compte, ni les plugins de la même app.
          if (!await this.needed(saved.account, credentials)) await (await this.gmail()).revoke(credentials);
        } catch { return refuse("Disconnected locally. Check Gmail access in your Google account too."); }
        finally { this.removing = false; }
      }
      return {};
    }
    if (saved) return refuse("Disconnect the current Gmail account first.");
    if (request.action === "plugin-mail-reuse") {
      const bot = this.bots().find(item => item.id === request.source);
      const source = bot && sourceOf(bot);
      if (!source || request.revision !== source.revision) return refuse();
      this.save({ source: source.source, account: source.account, grant: source.revision, revision: randomUUID() });
      return {};
    }
    if (request.action === "plugin-mail-authorize") return this.authorize(request.clientId, request.clientSecret);
    return refuse();
  }

  private save(binding: Binding) {
    this.store.write(() => {
      if (this.binding()) return refuse();
      this.store.setMeta(key, JSON.stringify(binding));
    });
  }
  private async needed(account: string, credentials: string) {
    let client: unknown;
    try { ({ clientId: client } = JSON.parse(credentials)); } catch { /* Forme inconnue : rien à comparer. */ }
    return typeof client === "string" && await this.shared(client) || this.bots().some(({ store }) => store.get("SELECT 1 FROM integrations WHERE type = 'gmail' AND account = ? COLLATE NOCASE", account));
  }
  private authorize(clientId: string, clientSecret: string) {
    if (!clientField(clientId) || !clientField(clientSecret)) return refuse("Import a Google Desktop app OAuth client JSON file.");
    const abort = new AbortController(), { signal } = abort;
    const task: Attempt = { id: randomUUID(), abort, reply: {}, work: Promise.resolve(),
      timer: setTimeout(() => { void this.cancel(task); }, 240_000).unref() };
    this.attempt = task;
    const setup = async () => {
      const api = await this.gmail();
      signal.throwIfAborted();
      const { account, credentials } = await api.authorize(clientId, clientSecret, ["search"], signal, url => {
        if (!signal.aborted && url.startsWith("https://accounts.google.com/")) task.reply = { url };
      });
      if (signal.aborted) {
        if (!await this.needed(account, credentials)) await api.revoke(credentials);
        return;
      }
      const ref = keepAccess(this.store, credentials);
      try { this.save({ account, ref, revision: randomUUID() }); }
      catch (error) { forgetAccess(this.store, ref); throw error; }
      task.reply = { done: true };
    };
    task.work = setup().catch(() => { task.failed = true; task.reply = {}; });
    return { id: task.id };
  }
  private async cancel(task: Attempt) {
    clearTimeout(task.timer); task.abort.abort();
    await task.work;
    if (this.attempt === task) this.attempt = undefined;
  }
  async close(): Promise<void> {
    this.closed = true; this.active.abort();
    if (this.attempt) await this.cancel(this.attempt);
  }
}
