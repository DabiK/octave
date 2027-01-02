import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BotReply, BotRequest } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";
import { ensurePrivateDirectory } from "../private-entry.ts";
import { PluginArchive, type PluginStore } from "./archive.ts";
import type { Credentials } from "./oauth.ts";
import type { Identity } from "./jira-mcp.ts";
import type { PluginTool } from "./types.ts";
import type { PluginVault } from "./vault.ts";

export const jiraTools: PluginTool[] = [
  { name: "my_open_issues", original: "searchJiraIssuesUsingJql", description: "Find up to 10 of my open Jira issues on the connected site, most recently updated first.", signature: "()", example: "", fields: [] },
  { name: "get_issue", original: "getJiraIssue", description: "Read a Jira issue by key on the connected site, for example TEAM-42.", signature: "(*, key: str)", example: "TEAM-42",
    fields: [{ name: "key", original: "key", type: "string", required: true }] },
];
export type JiraRequest = Extract<BotRequest, { action: "plugin-jira" }>;
type Connection = { who: Identity; auth: Credentials };
type Attempt = { id: string; abort: AbortController; work: Promise<void>; timer?: NodeJS.Timeout;
  link?: string; connection?: Connection; error?: string; revokeFailed?: boolean };
const denied = (message = "Jira changed. Review the connection again."): never => { throw new AgentRunError(message); };
async function revoke(auth: Credentials) {
  const { atlassian } = await import("./jira-mcp.ts");
  return (await import("./oauth.ts")).revoke(atlassian, auth).catch(() => false);
}

/** Independent archive: no recovery phrase shared with imported servers, no token in SQLite. */
export class Jira {
  private readonly directory: string;
  private readonly archive: PluginArchive;
  private saved?: Connection;
  private attempt?: Attempt;
  private ending?: Promise<void>;
  private running?: Promise<string[]>;
  private stop = new AbortController();
  private closed = false;
  constructor(store: PluginStore, vault?: PluginVault) {
    const directory = join(store.directory, "jira");
    this.directory = directory;
    this.archive = new PluginArchive({ directory, write: work => store.write(work),
      meta: key => store.meta(`jira:${key}`), setMeta: (key, value) => store.setMeta(`jira:${key}`, value) }, vault);
  }
  async open() {
    try { ensurePrivateDirectory(this.directory); await this.archive.retryCleanup(); }
    catch { this.archive.damaged = true; return; }
    const data = await this.archive.open();
    if (Array.isArray(data) && data.length === 1 && data[0]?.who && data[0]?.auth) this.saved = data[0];
    else if (this.archive.state === "saved") await this.clear().catch(() => { this.archive.damaged = true; });
  }
  get blocked() {
    if (this.archive.state === "locked" || this.archive.damaged) return "Check your system vault and private storage, then restart Octave. You can revoke access in Atlassian.";
    if (!this.saved) return "Connect one Atlassian site first.";
  }
  get account() { return this.saved && `${this.saved.who.name} · ${this.saved.who.site}`; }
  get removable() { return !this.saved && !this.attempt && !this.ending && this.archive.state === "new"; }

  private async signIn(task: Attempt) {
    const signal = task.abort.signal;
    let message = "A working system vault is required. Check Keychain on macOS or Secret Service on Linux.";
    let auth: Credentials | undefined;
    try {
      ensurePrivateDirectory(this.directory);
      if (this.archive.state === "new") {
        await this.archive.create(randomBytes(32).toString("hex")); this.archive.save([null]);
      }
      signal.throwIfAborted();
      message = "Could not start sign-in. Check your network and Atlassian MCP client policy.";
      const { atlassian, readJira } = await import("./jira-mcp.ts");
      const { authorize } = await import("./oauth.ts");
      auth = await authorize(atlassian, signal, link => {
        task.link = link; message = "Sign-in declined or incomplete. Check loopback access and Jira read/search consent.";
      });
      task.link = undefined;
      message = "Atlassian did not answer in time. Check your network, then connect again.";
      const { who } = await readJira(auth, signal);
      signal.throwIfAborted(); task.connection = { who, auth };
    } catch (error) {
      if (auth && !await revoke(auth)) task.revokeFailed = true;
      // Avant la connexion, l'étape suffit. Après, la lecture dit elle-même ce qui a manqué.
      task.link = undefined; task.error = auth && error instanceof AgentRunError ? error.message : message;
    }
  }
  private async clear() {
    if (this.archive.state === "saved") this.archive.save([]);
    await this.archive.retryCleanup();
  }
  private async cancel(task: Attempt) {
    this.attempt = undefined; clearTimeout(task.timer); task.abort.abort();
    await task.work;
    if (task.connection && !await revoke(task.connection.auth)) task.revokeFailed = true;
    await this.clear();
  }
  private finish(work: Promise<void>) {
    return this.ending = work.finally(() => { this.ending = undefined; });
  }
  async request(req: JiraRequest, changed: () => void): Promise<BotReply<"plugin-jira">> {
    if (this.closed || this.ending || req.bot !== "profile") return denied();
    const task = this.attempt;
    if (req.operation === "poll" || req.operation === "cancel") {
      if (!task || task.id !== req.attempt) return denied("Jira sign-in expired. Try again.");
      if (req.operation === "cancel" || task.error) {
        await this.finish(this.cancel(task));
        if (task.revokeFailed) return denied(`${task.error ?? "Sign-in stopped."} Also revoke access in Atlassian Connected apps.`);
        if (req.operation === "poll") return denied(task.error);
        return {};
      }
      if (!task.connection) return { launch: task.link };
      try { this.archive.save([task.connection]); }
      catch { await this.finish(this.cancel(task)); return denied("Check your system vault and private storage."); }
      clearTimeout(task.timer); this.attempt = undefined; this.saved = task.connection; changed();
      return { done: true };
    }
    if (task || !("confirmed" in req) || req.confirmed !== true) return denied();
    if (req.operation === "connect" && !this.saved && this.archive.state === "new") {
      const start: Attempt = { id: randomUUID(), abort: new AbortController(), work: Promise.resolve() };
      this.attempt = start;
      start.timer = setTimeout(() => { void this.finish(this.cancel(start)).catch(() => {}); }, 180_000).unref();
      start.work = this.signIn(start);
      return { attempt: start.id };
    }
    if (req.operation !== "disconnect" || !this.saved) return denied();
    const saved = this.saved; this.saved = undefined; this.stop.abort(); changed();
    await this.finish((async () => {
      await this.running?.catch(() => {});
      this.stop = new AbortController();
      const remote = revoke(saved.auth);
      await this.clear();
      if (!await remote) return denied("Disconnected locally. Also revoke Octave in Atlassian Connected apps.");
    })());
    return { done: true };
  }
  async call(tool: PluginTool, args: Record<string, unknown>, current: () => boolean) {
    const saved = this.saved, key = args.key;
    if (!saved || this.closed || this.running || !current() || this.blocked ||
        (tool.name === "get_issue" && (typeof key !== "string" || !/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,17}$/.test(key)))) return denied();
    const lost = new AbortController(), signal = AbortSignal.any([this.stop.signal, lost.signal, AbortSignal.timeout(28_000)]);
    const watch = setInterval(() => { try { if (!current()) lost.abort(); } catch { lost.abort(); } }, 200).unref();
    try {
      this.running = (async () => {
        const { atlassian, readJira } = await import("./jira-mcp.ts");
        const { refresh } = await import("./oauth.ts");
        if (!current()) return denied();
        if (saved.auth.expires <= Date.now() + 60_000) {
          saved.auth = await refresh(atlassian, saved.auth, signal);
          if (this.saved !== saved || this.closed) return denied();
          this.archive.save([saved]);
        }
        if (!current()) return denied();
        const { text } = await readJira(saved.auth, signal, saved.who, { key: key as string | undefined }, current);
        if (!current()) return denied();
        return text;
      })();
      return await this.running;
    } finally { this.running = undefined; clearInterval(watch); }
  }
  async close() {
    this.closed = true; this.stop.abort();
    if (this.attempt) await this.finish(this.cancel(this.attempt)).catch(() => {});
    await Promise.allSettled([this.ending, this.running]); this.archive.close();
  }
}
