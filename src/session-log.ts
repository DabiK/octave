import { ensurePrivateDirectory, privateEntry } from "./private-entry.ts";
import { windowsStart } from "./windows-private.ts";
import { publicValue } from "./public-value.ts";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createReadStream } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import type { Agent } from "@earendil-works/pi-agent-core";
import { subagentPolicy } from "./subagents.ts";
import type { SubagentPolicy } from "./subagents.ts";
import type { ReplObserver } from "./repl-tool.ts";
import { addSecretVariants, environmentSecrets, maskCredentialPatterns, maskSecrets } from "./secrets.ts";
import { MAX_WORKER_VARIABLE_NAMES } from "./python-state.ts";
import { withoutResumeNotice } from "./resume-notice.ts";
import { FAILURE_LABELS, failureMessage, providerFailure } from "./model-retry.ts";

export const SESSION_EXCERPT_CHARS = 4096;
export const SESSION_STALE_MS = 10_000;
/** Fenêtre de `python_activity` : un quart de l'âge du flux, entre ces bornes. */
const PYTHON_ACTIVITY_MIN_MS = 100;
const PYTHON_ACTIVITY_MAX_MS = 10_000;
/** Au-delà, un nouveau flux fait oublier les plus anciens flux silencieux. Un flux actif est toujours gardé. */
const MAX_PYTHON_ACTIVITIES = 1024;
export class SessionLogError extends Error {}
type FinalStatus = "finished" | "error" | "cancelled";
const MAX_WAKE_EVENTS = 64;
type Wake = "btw" | { widgets: { widgetId: string; events: number }[] } | { events: { eventId: string; source: string }[]; count: number };
interface PythonActivity {
  agentId: string; cellId: string | null; channel: string; links: Record<string, unknown>; turnId: string | null;
  receivedChars: number; fragments: number; startedAt: number; timer?: ReturnType<typeof setTimeout>;
}
export interface SessionIdentity {
  schemaVersion: 1; sessionId: string; pid: number; processStarted: string | null; processStartedUtc?: string | null;
  cwd: string; startedAt: string; mode: "chat" | "one-shot"; model: string; subagents?: SubagentPolicy;
  resumedFrom?: string;
  /** Dossier de la session reprise, tel qu'elle l'a noté, quand celle-ci se poursuit dans un autre. */
  relocatedFrom?: string;
}
/** Dossier où la session reprise doit avoir été enregistrée : le même, sauf déplacement noté. */
export function sourceFolder(identity: { cwd?: unknown; relocatedFrom?: unknown }): unknown {
  return identity.relocatedFrom ?? identity.cwd;
}
export interface SessionEvent {
  schemaVersion: 1; sessionId: string; seq: number; at: string; turnId: string | null;
  type: string; agentId?: string; data: Record<string, unknown>;
}
export interface SessionInspection {
  identity: SessionIdentity; status: FinalStatus | "active" | "stale" | "crashed" | "log_error";
  activity: string; heartbeatAt: string | null; incompleteTail: boolean; loggingError: boolean;
  workers: Record<string, Record<string, unknown>>; events: SessionEvent[];
  lastUserMessageAt?: string;
}

export function sessionLogRoot(cwd = process.cwd(), environment = process.env): string {
  return resolve(cwd, environment.HARNESS_SESSION_LOG_DIR || ".harness-state/sessions");
}

// A PID alone is not an identity. A failed/unsupported probe never proves activity.
function processStarted(pid: number, override: NodeJS.ProcessEnv = {}): string | null {
  try { return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8", env: { ...process.env, ...override }, stdio: ["ignore", "pipe", "ignore"], timeout: 1000 }).trim() || null; }
  catch { return null; }
}
const UTC = { LC_ALL: "C", TZ: "UTC0" };
/** Départ de ce moteur, noté deux fois. `ps` suit la langue et le fuseau de l'appelant : seule la date UTC se compare d'un moteur à l'autre.
 * La date locale reste écrite pour les versions antérieures, qui ne lisent qu'elle. */
export function ownStart() {
  if (process.platform === "win32") {
    const start = windowsStart(process.pid);
    return { processStarted: start, processStartedUtc: start };
  }
  return { processStarted: processStarted(process.pid), processStartedUtc: processStarted(process.pid, UTC) };
}
/** Le processus qui a noté ce départ vit-il encore sous ce PID ? `null` si rien ne le prouve ni ne l'exclut. */
export function sameProcess(pid: number, local: string | null, utc?: string | null): boolean | null {
  try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; }
  const recorded = utc ?? local;
  if (!recorded) return null;
  if (process.platform === "win32") {
    const start = windowsStart(pid);
    return start === null ? null : start === recorded;
  }
  const start = processStarted(pid, utc ? UTC : {});
  if (!start) return null;
  // Sans date UTC, comparer jour, heure et année : `ps` les écrit dans cet ordre en toute langue, seul le mois change.
  const digits = (date: string) => (date.match(/\d+/g) ?? []).slice(-5).map(Number).join(" ");
  return start === recorded || !utc && digits(start) === digits(recorded);
}
function publicText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("");
}
const usageCounts = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "reasoning", "totalTokens"] as const;
/** Provider counts only, as reported; absent or malformed usage is omitted, never invented. */
function usageOf(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const usage = value as Record<string, unknown>, cost = usage.cost as Record<string, unknown> | undefined;
  const counts = Object.fromEntries(usageCounts.flatMap(key => Number.isFinite(usage[key]) ? [[key, usage[key]]] : []));
  if (!Object.keys(counts).length) return undefined;
  return { ...counts, ...(cost && Number.isFinite(cost.total) ? { cost: { total: cost.total, totalFromProvider: cost.totalFromProvider === true } } : {}) };
}
/** Shared metadata only. Space names are keys here, so they are cleaned like strings. */
function spaceMap(value: unknown, keep: (item: unknown) => boolean, clean: (text: string) => string): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => keep(item)).map(([name, item]) => [clean(name), item]));
}
/** Catégorie sûre et statut HTTP d'un échec du fournisseur ; rien de son message. */
function failureFields(value: unknown): { category?: string; httpStatus?: number; retryAt?: number } {
  const { category, status, retryAt } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  if (typeof category !== "string" || !(category in FAILURE_LABELS)) return {};
  return { category, ...(typeof retryAt === "number" && Number.isSafeInteger(retryAt) ? { retryAt } : {}), ...(typeof status === "number" && Number.isSafeInteger(status) ? { httpStatus: status } : {}) };
}
const names = (value: unknown): string[] => Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
const CHILD_PHASES = new Set(["authorize", "kernel", "bootstrap", "restore", "resources", "agent", "shutdown"]);
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const sharedRight = (item: unknown) => item === "read" || item === "append" || item === "write";

/** Passive, synchronous, ordered writes. No stream deltas, model context, payload or raw Python protocol. */
export class SessionLog {
  readonly identity: SessionIdentity;
  readonly directory: string;
  readonly path: string;
  private readonly fd: number;
  private secrets: string[] = [];
  private readonly unsubscribers = new Map<string, () => void>();
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private compactingPrincipal = false;
  private readonly deferredCellCode = new Map<string, ReturnType<SessionLog["excerpt"]>>();
  private heartbeat?: ReturnType<typeof setTimeout>;
  private readonly origins = new Map<string, string | null>();
  private readonly pythonActivity = new Map<string, PythonActivity>();
  /** Agent call awaiting its response; consumed once, so a response with no call of its own gets no callId. */
  private readonly calls = new Map<string, string>();
  /** Origine du réveil du principal : son premier message vient de l'hôte, pas de la personne. */
  private wake?: Wake;
  private attachmentMessage?: { prompt: string; display: string };

  /** Keep private paths out of the thread without parsing or rewriting arbitrary user text. */
  markAttachments(message?: { prompt: string; display: string }) { this.attachmentMessage = message; }
  private sequence = 0;
  private turn = 0;
  private turnId: string | null = null;
  private activity = "starting";
  private sideBusy = false;
  private failed = false;
  private closed = false;
  private finalStatus?: FinalStatus;
  private readonly onFailure?: () => void;

  constructor(options: { cwd?: string; root?: string; mode: "chat" | "one-shot"; model: string; subagents?: SubagentPolicy; environment?: NodeJS.ProcessEnv; secrets?: Iterable<string>; resumedFrom?: string;
    /** Dossier noté par la session reprise. */
    savedIn?: string; onFailure?: () => void }) {
    const cwd = resolve(options.cwd ?? process.cwd());
    const environment = options.environment ?? process.env;
    this.addSecrets([...environmentSecrets(environment), ...(options.secrets ?? [])]);
    this.onFailure = options.onFailure;
    const root = resolve(options.root ?? sessionLogRoot(cwd, environment));
    ensurePrivateDirectory(root);
    const sessionId = randomUUID();
    this.directory = join(root, sessionId);
    mkdirSync(this.directory, { mode: 0o700 });
    if (process.platform === "win32") privateEntry(this.directory, true);
    this.path = join(this.directory, "events.jsonl");
    this.identity = { schemaVersion: 1, sessionId, pid: process.pid, ...ownStart(), cwd: this.clean(cwd),
      startedAt: new Date().toISOString(), mode: options.mode, model: this.clean(options.model), subagents: subagentPolicy(options.subagents),
      ...(options.resumedFrom === undefined ? {} : { resumedFrom: options.resumedFrom }) };
    if (options.savedIn !== undefined && options.savedIn !== this.identity.cwd) this.identity.relocatedFrom = options.savedIn;
    writeFileSync(join(this.directory, "session.json"), JSON.stringify(this.identity, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
    this.fd = openSync(this.path, "wx", 0o600);
    if (!this.identity.resumedFrom) this.recordStarted();
    this.pulse();
    if (this.failed) { closeSync(this.fd); this.closed = true; throw new Error("Could not initialize the session log."); }
  }

  addSecrets(values: Iterable<string>): void { this.secrets = addSecretVariants(this.secrets, values); }

  mask(text: string): string { return this.clean(text); }

  /** Seulement les valeurs connues, pour un texte déjà vérifié dont les références doivent rester lisibles. */
  maskKnown(text: string): string { return maskSecrets(text, this.secrets, "[REDACTED]"); }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  get lastSeq(): number { return this.sequence; }

  private clean = (text: string): string => maskCredentialPatterns(maskSecrets(text, this.secrets, "[REDACTED]"));

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    try { writeFileSync(join(this.directory, "failure.json"), JSON.stringify({ at: new Date().toISOString(), error: "Journal persistence failed" }) + "\n", { flag: "wx", mode: 0o600 }); } catch { /* Disk failure may also prevent this marker; the heartbeat will expire. */ }
    try { this.onFailure?.(); } catch { /* Logging must never throw from an observer. */ }
  }
  /** Le service regarde la présence pour décider d’un arrêt. Ne rien journaliser du fil temporaire. */
  setSideBusy(busy: boolean): void {
    if (this.sideBusy === busy) return;
    this.sideBusy = busy;
    this.pulse();
  }

  private pulse(): void {
    if (this.closed || this.failed) return;
    clearTimeout(this.heartbeat);
    let delay = 2000;
    const pending = join(this.directory, `presence-${randomUUID()}.tmp`);
    try {
      const activity = this.sideBusy && !this.finalStatus ? "running" : this.activity;
      writeFileSync(pending, JSON.stringify({ at: new Date().toISOString(), activity, status: this.finalStatus ?? null }) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(pending, join(this.directory, "presence.json"));
      // Seulement après une écriture réussie au repos : même un échec au prochain
      // battement laisse une nouvelle tentative à 6 s, avant SESSION_STALE_MS (10 s).
      if (activity === "idle") delay = 4000;
    } catch {
      try { rmSync(pending, { force: true }); } catch { /* Le dossier entier peut être refusé. */ }
      // Aucun événement n'est perdu : le battement suivant réessaie. La première présence valide le dossier, la dernière n'a pas de suivante.
      if (!this.heartbeat || this.finalStatus) this.fail();
    }
    if (!this.failed && !this.finalStatus) this.heartbeat = setTimeout(() => this.pulse(), delay).unref();
  }
  private excerpt(value: string): { text: string; truncated: boolean; redactedChars: number } {
    // Redact before slicing, so a secret crossing the excerpt boundary cannot leak.
    const text = this.clean(value);
    return { text: text.slice(0, SESSION_EXCERPT_CHARS), truncated: text.length > SESSION_EXCERPT_CHARS, redactedChars: text.length };
  }
  /** Cause d’échec d’un worker : nom et code courts, nombres, message et pile en extraits masqués. */
  private causeFields(value: unknown): { cause?: Record<string, unknown> } {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const { name, code, stage, elapsedMs, stderrChars, message, stack } = value as Record<string, unknown>;
    const short = (text: unknown) => typeof text === "string" && text ? this.clean(text).slice(0, 120) : undefined;
    const fields = { name: short(name), code: short(code), stage: stage === "ready" ? stage : undefined,
      elapsedMs: count(elapsedMs), stderrChars: count(stderrChars),
      message: typeof message === "string" ? this.excerpt(message) : undefined, stack: typeof stack === "string" && stack ? this.excerpt(stack) : undefined };
    return { cause: Object.fromEntries(Object.entries(fields).filter(([, item]) => item !== undefined)) };
  }
  private rememberOrigin(key: string, turnId: string | null): void {
    this.origins.set(key, turnId);
    // Old detached output is left unassigned after eviction, never attributed to a newer turn.
    if (this.origins.size > 4096) this.origins.delete(this.origins.keys().next().value!);
  }
  private recordStarted(): void { this.record("session_started", { ...this.identity, excerptChars: SESSION_EXCERPT_CHARS }); }
  private record(type: string, data: Record<string, unknown> = {}, agentId?: string, turnId = agentId ? this.origins.get(`agent:${agentId}`) ?? this.turnId : this.turnId): void {
    if (this.closed || this.failed) return;
    if (!this.sequence && this.identity.resumedFrom && type !== "session_started" && type !== "session_resumed") this.recordStarted();
    let line: string;
    try {
      const event: SessionEvent = { schemaVersion: 1, sessionId: this.identity.sessionId, seq: this.sequence + 1, at: new Date().toISOString(),
        turnId, type, ...(agentId ? { agentId } : {}), data };
      const cleanStrings = (value: unknown): unknown => {
        if (typeof value === "string") return this.clean(value);
        if (Array.isArray(value)) return value.map(cleanStrings);
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanStrings(item)]));
        return value;
      };
      line = JSON.stringify(cleanStrings(event));
      const buffer = Buffer.from(line + "\n");
      let offset = 0;
      while (offset < buffer.length) {
        const written = writeSync(this.fd, buffer, offset, buffer.length - offset);
        if (!written) throw new Error("Journal write made no progress");
        offset += written;
      }
      this.sequence = event.seq;
    } catch { this.fail(); return; }
    for (const listener of [...this.listeners]) {
      try { listener(JSON.parse(line) as SessionEvent); } catch { /* Un auditeur ne doit pas interrompre le journal. */ }
    }
  }

  private writePythonActivity(activity: PythonActivity): void {
    const { agentId, channel, links, turnId, receivedChars, fragments } = activity;
    if (!fragments) return;
    activity.receivedChars = 0;
    activity.fragments = 0;
    this.record("python_activity", { ...links, channel, receivedChars, fragments, outputTextOmitted: true }, agentId, turnId);
  }

  private collectPythonActivity(agentId: string, cellId: string | null, channel: string, links: Record<string, unknown>, turnId: string | null, receivedChars: number): void {
    if (this.closed || this.failed) return;
    const key = JSON.stringify([agentId, cellId, channel]);
    let activity = this.pythonActivity.get(key);
    if (!activity) {
      // Une sortie détachée n'a pas de marqueur de fin. Un flux sans fenêtre ouverte n'a aucun cumul en attente.
      for (const [oldest, { timer }] of this.pythonActivity) {
        if (this.pythonActivity.size < MAX_PYTHON_ACTIVITIES) break;
        if (!timer) this.pythonActivity.delete(oldest);
      }
      activity = { agentId, cellId, channel, links, turnId, receivedChars: 0, fragments: 0, startedAt: performance.now() };
      this.pythonActivity.set(key, activity);
    }
    activity.receivedChars += receivedChars;
    activity.fragments++;
    if (!activity.timer) this.openPythonWindow(activity);
  }

  /** Écrit le cumul, puis retient la suite pendant une fenêtre. Un silence garde l'âge du flux : une ligne isolée est écrite aussitôt, sans rétrécir la fenêtre. */
  private openPythonWindow(activity: PythonActivity): void {
    activity.timer = undefined;
    if (!activity.fragments) return;
    const age = performance.now() - activity.startedAt;
    activity.timer = setTimeout(() => this.openPythonWindow(activity), Math.min(PYTHON_ACTIVITY_MAX_MS, Math.max(PYTHON_ACTIVITY_MIN_MS, age / 4))).unref();
    this.writePythonActivity(activity);
  }

  private flushPythonActivity(agentId?: string, cellId?: string | null): void {
    for (const [key, activity] of this.pythonActivity) {
      if (agentId !== undefined && activity.agentId !== agentId) continue;
      if (cellId !== undefined && activity.cellId !== cellId) continue;
      clearTimeout(activity.timer);
      this.pythonActivity.delete(key);
      this.writePythonActivity(activity);
    }
  }

  readonly onAgent = (agent: Agent, agentId: string): void => {
    const unsubscribe = agent.subscribe(event => {
      try {
        if (event.type === "message_start" && event.message.role === "user") {
          const wake = agentId === "main" && this.activity !== "running" ? this.wake : undefined;
          if (agentId === "main" && this.activity !== "running") {
            this.turnId = `${this.identity.sessionId}:${++this.turn}`;
            this.rememberOrigin("agent:main", this.turnId);
            this.activity = "running";
            this.record("turn_started", wake ? { origin: wake === "btw" ? "btw" : "widgets" in wake ? "widget" : "event" } : {}, agentId);
            this.pulse();
          }
          // Le message d'un tour réveillé vient de l'hôte : des ids et des compteurs, jamais un message de la personne.
          if (wake) {
            this.wake = undefined;
            if (wake !== "btw") this.record("widgets" in wake ? "widget_wake" : "event_wake", wake, agentId);
          } else {
            const text = publicText(withoutResumeNotice(event.message.content));
            const display = this.attachmentMessage?.prompt === text ? this.attachmentMessage.display : text;
            this.record("user_message", { excerpt: this.excerpt(display) }, agentId);
          }
        }
        if (event.type === "message_end" && event.message.role === "assistant") {
          const text = publicText(event.message.content);
          // Pi streams one model call at a time per agent, and every call ends with exactly one assistant message.
          // A failure raised before the call (budget, abort) also ends with one, but it has no pending call.
          const callId = this.calls.get(agentId), usage = usageOf(event.message.usage);
          this.calls.delete(agentId);
          const failure = providerFailure(event.message);
          this.record("assistant_message", { excerpt: this.excerpt(text), stopReason: event.message.stopReason,
            ...(callId ? { callId } : {}), ...(usage ? { usage } : {}),
            ...(event.message.stopReason === "error" ? { error: failure ? failureMessage(failure) : "Provider error (raw diagnostic omitted).", ...failureFields(failure), ...(failure?.retries ? { retries: failure.retries } : {}) } : {}) }, agentId);
        }
        if (event.type === "tool_execution_start") {
          const code = event.toolName === "python_repl" && typeof event.args?.code === "string" ? event.args.code : undefined;
          let excerpt = code === undefined ? undefined : this.excerpt(code);
          if (agentId === "main" && this.compactingPrincipal && code !== undefined) {
            // Une consigne peut passer par un alias Python. Attendre la fin de la cellule permet d'omettre son extrait.
            if (!/\bcompact\b/.test(code) && excerpt) this.deferredCellCode.set(event.toolCallId, excerpt);
            excerpt = undefined;
          }
          this.record("tool_started", { toolCallId: event.toolCallId, toolName: event.toolName, ...(excerpt ? { code: excerpt } : {}) }, agentId);
        }
        if (event.type === "tool_execution_end") {
          const code = agentId === "main" ? this.deferredCellCode.get(event.toolCallId) : undefined;
          if (agentId === "main") this.deferredCellCode.delete(event.toolCallId);
          this.record("tool_finished", { toolCallId: event.toolCallId, toolName: event.toolName,
            isError: event.isError, outputTextOmitted: true, ...(code ? { code } : {}) }, agentId);
        }
      } catch { this.fail(); }
    });
    this.unsubscribers.get(agentId)?.();
    this.unsubscribers.set(agentId, unsubscribe);
  };

  readonly onTrace: ReplObserver = event => {
    try {
      const agentId = typeof event.agentId === "string" ? event.agentId : "main";
      const cellId = typeof event.cellId === "string" ? event.cellId : null;
      const links = Object.fromEntries(["callId", "toolCallId", "cellId"].flatMap(key => typeof event[key] === "string" ? [[key, event[key]]] : []));
      if (event.type === "child_admitted") this.rememberOrigin(`agent:${agentId}`, this.turnId);
      if (event.type === "model_input" && typeof event.callId === "string") this.rememberOrigin(`call:${event.callId}`, this.origins.get(`agent:${agentId}`) ?? this.turnId);
      if (event.type === "cell_start" && typeof event.cellId === "string") {
        const turnId = typeof event.callId === "string" ? this.origins.get(`call:${event.callId}`) ?? null : this.origins.get(`agent:${agentId}`) ?? null;
        this.rememberOrigin(`cell:${agentId}:${event.cellId}`, turnId);
      }
      const origin = typeof event.cellId === "string" ? this.origins.get(`cell:${agentId}:${event.cellId}`) ?? null
        : typeof event.callId === "string" ? this.origins.get(`call:${event.callId}`) ?? null
        : this.origins.get(`agent:${agentId}`) ?? null;
      switch (event.type) {
        case "session_resumed": {
          const first = !this.sequence;
          this.record("session_resumed", { from: event.from, lineageId: event.lineageId, messages: event.messages, turns: event.turns,
            restored: event.restored, failed: names(event.failed).map(name => this.mask(name)), python: event.python, ms: event.ms,
            ...(typeof event.widgets === "number" ? { widgets: event.widgets } : {}),
            ...(typeof event.widgetHandlers === "number" ? { widgetHandlers: event.widgetHandlers } : {}),
            ...(typeof event.widgetsLost === "number" ? { widgetsLost: event.widgetsLost } : {}),
            ...(typeof event.widgetHandlersLost === "number" ? { widgetHandlersLost: event.widgetHandlersLost } : {}),
            ...(typeof event.warning === "string" ? { warning: this.clean(event.warning).slice(0, 512) } : {}),
            ...(typeof event.compactionArchive === "string" ? { compactionArchive: event.compactionArchive } : {}),
            lastUser: this.excerpt(String(event.lastUser ?? "")), lastAssistant: this.excerpt(String(event.lastAssistant ?? "")) });
          if (first) this.recordStarted();
          break;
        }
        case "resume_checkpoint":
        case "resume_saved": this.record(event.type, { state: event.state, turns: event.turns, generation: event.generation, messages: event.messages, saved: event.saved,
          skipped: names(event.skipped).map(name => this.mask(name)), python: event.python, bytes: event.bytes, ms: event.ms }, agentId); break;
        case "resume_save_failed": this.record("resume_save_failed", { state: event.state, turns: event.turns, reason: this.excerpt(String(event.reason)),
          ...(event.transcriptSaved ? { transcriptSaved: true } : {}) }, agentId); break;
        case "agent_created":
          if (agentId === "main") this.compactingPrincipal = event.compaction === "on";
          this.record("agent_created", { piSessionId: event.sessionId, model: event.model, subagents: event.subagents }, agentId); break;
        case "agent_configured": this.record("agent_configured", { model: event.model,
          ...(typeof event.contextWindow === "number" && Number.isFinite(event.contextWindow) ? { contextWindow: event.contextWindow } : {}),
          requestedThinkingLevel: event.requestedThinkingLevel, effectiveThinkingLevel: event.effectiveThinkingLevel,
          supportedThinkingLevels: event.supportedThinkingLevels, thinkingLimitation: event.thinkingLimitation,
          ...(typeof event.advisor === "string" ? { advisor: event.advisor } : {}) }, agentId); break;
        case "child_admitted": this.record("worker_created", { parentAgentId: event.parentAgentId, name: event.name, model: event.model,
          objective: this.excerpt(String(event.objective ?? "")), depth: event.depth, kind: typeof event.kind === "string" ? event.kind : "spawn",
          ...(typeof event.teamBrief === "string" ? { teamBrief: this.excerpt(event.teamBrief) } : {}),
          ...(typeof event.base === "string" ? { base: event.base } : {}), access: spaceMap(event.access, sharedRight, this.clean) }, agentId); break;
        case "team_message_sent": this.record("team_message_sent", { seq: event.seq, from: event.from, to: event.to,
          message: this.excerpt(String(event.message ?? "")) }, agentId); break;
        case "team_message_delivered": this.record("team_message_delivered", { seq: event.seq, to: event.to }, agentId); break;
        case "team_notice": this.record("team_notice", { kind: event.kind, pending: event.pending, callId: event.callId }, agentId); break;
        case "context_gauge": this.record("context_gauge", { tokens: event.tokens, window: event.window, percent: event.percent, source: event.source }, agentId, origin); break;
        case "context_notice": this.record("context_notice", { percent: event.percent }, agentId); break;
        case "compaction_finished": this.record("compaction_finished", { durationMs: event.durationMs, requestedOutputTokens: event.requestedOutputTokens, usage: usageOf(event.usage),
          trigger: event.trigger, before: event.before, after: event.after, instructions: event.instructions === true }, agentId); break;
        case "compaction_refused": this.record("compaction_refused", { reason: this.excerpt(String(event.reason ?? "")), trigger: event.trigger,
          durationMs: event.durationMs, requestedOutputTokens: event.requestedOutputTokens, usage: usageOf(event.usage) }, agentId); break;
        case "model_input":
          // Compaction calls never end in an agent message: only agent calls await one.
          if (event.purpose === "agent" && typeof event.callId === "string") this.calls.set(agentId, event.callId);
          this.record("model_started", { callId: event.callId, purpose: event.purpose }, agentId); break;
        case "model_attempt":
          this.record("model_attempt", { callId: event.callId, purpose: event.purpose, rank: event.rank, provider: event.provider }, agentId, origin); break;
        case "model_retry":
          this.record("model_retry", { callId: event.callId, purpose: event.purpose, attempt: event.attempt, maxRetries: event.maxRetries, delayMs: event.delayMs,
            ...failureFields(event) }, agentId, origin); break;
        case "cell_start": this.record("cell_started", links, agentId, origin); break;
        case "cell_background":
          // A later compaction request through an alias can still make the deferred code private.
          if (agentId === "main") this.deferredCellCode.delete(String(event.toolCallId));
          this.record("cell_backgrounded", links, agentId, origin); break;
        case "cell_end":
          this.flushPythonActivity(agentId, cellId);
          this.record("cell_finished", { ...links, status: (event.result as { status?: unknown } | undefined)?.status }, agentId, origin); break;
        case "cell_failure":
          this.flushPythonActivity(agentId, cellId);
          this.record("cell_error", { ...links, error: "Python cell interrupted or failed." }, agentId, origin); break;
        case "runtime_event": {
          const runtime = event.event as { event?: string; text?: string; ename?: unknown; data?: { type?: string } } | undefined;
          // Le principal n'exécute qu'un outil à la fois. Les requêtes hôte n'ont pas d'identifiant de cellule fiable.
          if (agentId === "main" && runtime?.event === "host_request" && runtime.data?.type === "compaction.compact") this.deferredCellCode.clear();
          if ((runtime?.event === "stdout" || runtime?.event === "stderr" || runtime?.event === "result") && typeof runtime.text === "string") {
            // Output arrives in arbitrary fragments and may already be runtime-truncated.
            // Persist activity only: per-fragment masking cannot protect split credentials.
            this.collectPythonActivity(agentId, cellId, runtime.event, links, cellId === null ? null : origin, runtime.text.length);
          } else if (runtime?.event === "error") {
            this.flushPythonActivity(agentId, cellId);
            // Le type d'exception est un nom : masqué puis borné. Le texte et la trace restent omis.
            this.record("python_error", { ...links, error: "Python error (runtime text omitted).",
              ...(typeof runtime.ename === "string" && runtime.ename ? { errorType: this.clean(runtime.ename).slice(0, 120) } : {}) }, agentId, cellId === null ? null : origin);
          }
          break;
        }
        case "repl_failure": this.record("tool_error", { ...links, error: "Python execution interrupted or failed." }, agentId); break;
        case "task_finished": {
          const result = event.result as { status?: unknown; artifact?: unknown; checks?: unknown; remaining?: unknown } | null;
          this.record("task_finished", { status: result?.status, result: this.excerpt(JSON.stringify(publicValue(result)) ?? "null") }, agentId); break;
        }
        case "worker_variables": {
          const variableNames = names(event.names).slice(0, MAX_WORKER_VARIABLE_NAMES).map(this.clean).sort();
          this.record("worker_variables", event.unavailable === true ? { unavailable: true }
            : { names: variableNames, count: event.count, truncated: event.truncated }, agentId); break;
        }
        case "kernel_started": this.record("kernel_started", { sandbox: typeof event.sandbox === "string" && /^[a-z0-9-]{1,32}$/.test(event.sandbox) ? event.sandbox : "autre",
          launchMs: count(event.launchMs), readyMs: count(event.readyMs) }, agentId); break;
        case "agent_settled":
          this.flushPythonActivity(agentId);
          this.record("agent_settled", { status: event.status ?? "settled", durationMs: event.durationMs, resultStatus: event.resultStatus,
            ...(typeof event.error === "string" ? { error: this.excerpt(event.error) } : {}), ...failureFields(event.failure),
            ...(typeof event.phase === "string" && CHILD_PHASES.has(event.phase) ? { phase: event.phase } : {}), ...this.causeFields(event.cause) }, agentId);
          this.calls.delete(agentId);
          if (agentId !== "main") { this.unsubscribers.get(agentId)?.(); this.unsubscribers.delete(agentId); this.origins.delete(`agent:${agentId}`); }
          break;
        case "turn_interrupted": this.record("turn_interrupted", { reason: this.excerpt(String(event.reason)) }, agentId); break;
        case "turn_settled":
          this.activity = event.reusable ? "idle" : "closing";
          this.record("turn_settled", { durationMs: event.durationMs, resultStatus: event.resultStatus, reusable: event.reusable }, agentId);
          this.pulse(); break;
        // POC des widgets : des noms et des tailles, jamais le HTML, la donnée ni les événements.
        case "widget_shown": this.record("widget_shown", { widgetId: event.widgetId, cellId: event.cellId ?? null, title: this.excerpt(String(event.title ?? "")),
          htmlChars: event.htmlChars, dataChars: event.dataChars }, agentId); break;
        case "checkpoint_created": this.record("checkpoint_created", { name: event.name, messages: event.messages, skipped: names(event.skipped) }, agentId); break;
        case "branch_settled": if (event.action === "merge" || event.action === "discard")
          this.record("branch_settled", { action: event.action, source: "interface" }, agentId); break;
        case "branch_cleanup_failed": this.record("branch_cleanup_failed", {}, agentId); break;
        // Un appel à un modèle de décision : modèle, nombres et durée. Jamais l'état, les instructions, les critères ni les réponses.
        case "decision_finished": this.record("decision_finished", { model: event.model, questions: count(event.questions),
          stateChars: count(event.stateChars), durationMs: count(event.durationMs), status: event.status === "done" ? "done" : "error", usage: usageOf(event.usage),
          ...(typeof event.error === "string" ? { error: this.excerpt(event.error) } : {}), ...(typeof event.cellId === "string" ? { cellId: event.cellId } : {}) }, agentId, origin); break;
        case "shared_commit": this.record("shared_commit", { transaction: event.transaction, sequence: event.sequence, spaces: names(event.spaces),
          ...(typeof event.cellId === "string" ? { cellId: event.cellId } : {}),
          versions: spaceMap(event.versions, Number.isSafeInteger, this.clean), bytes: spaceMap(event.bytes, Number.isSafeInteger, this.clean) }, agentId); break;
      }
    } catch { this.fail(); }
  };

  /** Marque le prochain tour du principal comme réveillé par BTW, ces widgets ou ces événements (horaire, source externe) ;
   * `undefined` retire la marque. D'un événement, seuls l'id et le nom de la source entrent au journal. */
  markWake(source: "btw" | { id: string; events: number }[] | { events: { id: string; source: string }[] } | undefined): void {
    const name = (text: unknown) => this.clean(String(text)).slice(0, 64);
    if (source === undefined || source === "btw") this.wake = source;
    else if (Array.isArray(source)) this.wake = { widgets: source.map(({ id, events }) => ({ widgetId: name(id), events: count(events) ?? 0 })) };
    else this.wake = { events: source.events.slice(0, MAX_WAKE_EVENTS).map(event => ({ eventId: name(event.id), source: name(event.source) })), count: source.events.length };
  }

  accept(id: string): void {
    if (SESSION_ID_PATTERN.test(id)) this.record("request_accepted", { requestId: id }, "main", null);
  }

  cancel(reason: string): void { this.activity = "cancelling"; this.record("session_cancelled", { reason: this.excerpt(reason) }); this.pulse(); }
  error(message: string): void { this.record("session_error", { error: this.excerpt(message) }); }
  turnFailed(reason: string, turnId = this.turnId): void { this.record("turn_failed", { reason: this.excerpt(reason) }, "main", turnId); }
  finish(status: FinalStatus): void {
    if (this.closed) { if (this.failed) throw new SessionLogError("Incomplete session log. Write or close failed."); return; }
    clearTimeout(this.heartbeat);
    for (const unsubscribe of this.unsubscribers.values()) unsubscribe();
    this.unsubscribers.clear();
    this.activity = status;
    this.finalStatus = status;
    this.flushPythonActivity();
    this.record("session_finished", { status });
    this.listeners.clear();
    try { fsyncSync(this.fd); } catch { this.fail(); }
    this.pulse();
    this.closed = true;
    try { closeSync(this.fd); } catch { this.fail(); }
    if (this.failed) throw new SessionLogError("Incomplete session log. Write or close failed.");
  }
}

export const SESSION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function directoryFor(root: string, id: string): string {
  if (!SESSION_ID_PATTERN.test(id)) throw new Error("Invalid session ID (full UUID required).");
  return join(root, id);
}
/** Sums the usage journaled per response; cost is from the provider only if every summed response said so. */
function addUsage(worker: Record<string, unknown>, value: unknown, responses = 1): void {
  const usage = usageOf(value);
  if (!usage) return;
  const total = (worker.usage ??= { responses: 0 }) as Record<string, unknown>;
  total.responses = Number(total.responses) + responses;
  for (const key of usageCounts) { const count = usage[key]; if (typeof count === "number") total[key] = Number(total[key] ?? 0) + count; }
  const cost = usage.cost as { total: number; totalFromProvider: boolean } | undefined, sum = total.cost as typeof cost;
  if (cost) total.cost = { total: (sum?.total ?? 0) + cost.total, totalFromProvider: (sum?.totalFromProvider ?? true) && cost.totalFromProvider };
}

/** Streams the journal; keeps only the requested tail while projecting all worker states. */
export async function inspectSession(root: string, id: string, options: { worker?: string; tail?: number; now?: number; protectLiveProcess?: boolean } = {}): Promise<SessionInspection> {
  const directory = directoryFor(root, id);
  if (process.platform === "win32") {
    privateEntry(root, true);
    privateEntry(directory, true);
    privateEntry(join(directory, "session.json"), false);
    privateEntry(join(directory, "events.jsonl"), false);
    privateEntry(join(directory, "presence.json"), false, true);
  }
  const identity: SessionIdentity = JSON.parse(readFileSync(join(directory, "session.json"), "utf8"));
  if (identity.schemaVersion !== 1 || identity.sessionId !== id) throw new Error("Invalid session identity.");
  const tail = options.tail ?? 30;
  if (!Number.isSafeInteger(tail) || tail < 0 || tail > 1000) throw new Error("--tail must be between 0 and 1000.");
  let presence: { at?: string; activity?: string; status?: string } = {};
  try { presence = JSON.parse(readFileSync(join(directory, "presence.json"), "utf8")); } catch { /* Incomplete presence is uncertain. */ }
  const workers: Record<string, Record<string, unknown>> = {};
  const events: SessionEvent[] = [];
  let finalStatus: FinalStatus | undefined, incompleteTail = false, lastUserMessageAt: string | undefined;
  const input = createReadStream(join(directory, "events.jsonl"));
  let lastByte: number | undefined;
  input.on("data", chunk => { const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk; lastByte = bytes.at(-1); });
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    let event: SessionEvent;
    try { event = JSON.parse(line); } catch { incompleteTail = true; continue; }
    if (event.schemaVersion !== 1 || event.sessionId !== id || !event.data) { incompleteTail = true; continue; }
    if (event.agentId) {
      const worker = workers[event.agentId] ??= { agentId: event.agentId };
      if (event.type === "turn_started") worker.turnId = event.turnId;
      if (event.type === "worker_created") Object.assign(worker, event.data, { status: "starting", turnId: event.turnId });
      if (event.type === "agent_created") Object.assign(worker, event.data, { status: "ready" });
      if (event.type === "agent_configured") Object.assign(worker, event.data);
      if (event.type === "model_started") worker.status = "calling_model";
      if (event.type === "tool_started") { worker.status = "running_tool"; worker.tool = event.data.toolName; worker.toolCallId = event.data.toolCallId; }
      if (event.type === "tool_finished") { worker.status = event.data.isError ? "tool_error" : "tool_finished"; delete worker.tool; }
      if (event.type === "task_finished") worker.resultStatus = event.data.status;
      if (event.type === "assistant_message") { worker.lastMessage = event.data.excerpt; worker.status = event.data.stopReason === "error" ? "error" : event.data.stopReason === "aborted" ? "cancelled" : "responded"; addUsage(worker, event.data.usage); }
      if ((event.type === "compaction_finished" || event.type === "compaction_refused") && typeof event.data.durationMs === "number") {
        if (event.data.usage) addUsage(worker, event.data.usage, event.data.usageResponses === 2 ? 2 : 1);
        if (!event.data.usage || event.data.usagePartial) worker.missingSummaryUsage = Number(worker.missingSummaryUsage ?? 0) + 1;
      }
      // Une décision est une réponse du fournisseur : son usage compte dans le total de l'agent qui l'a demandée.
      if (event.type === "decision_finished") addUsage(worker, event.data.usage);
      if (event.type === "turn_settled") worker.status = event.data.reusable ? "idle" : "closing";
      if (event.type === "agent_settled") Object.assign(worker, event.data);
      worker.lastEvent = event.type; worker.updatedAt = event.at;
    }
    if (event.type === "user_message" && (event.agentId ?? "main") === "main" && typeof event.at === "string") lastUserMessageAt = event.at;
    if (event.type === "session_finished" && ["finished", "error", "cancelled"].includes(String(event.data.status))) finalStatus = event.data.status as FinalStatus;
    const matches = !options.worker || event.agentId === options.worker || workers[event.agentId ?? ""]?.name === options.worker;
    if (matches && tail) { events.push(event); if (events.length > tail) events.shift(); }
  }
  incompleteTail ||= lastByte !== undefined && lastByte !== 10;
  let status: SessionInspection["status"] = "stale";
  const loggingError = existsSync(join(directory, "failure.json"));
  const finished = presence.status === finalStatus && !incompleteTail ? finalStatus : undefined;
  // Lister des centaines de sessions finies ne doit pas lancer autant de `ps`.
  const same = !finished && sameProcess(identity.pid, identity.processStarted, identity.processStartedUtc);
  // La reprise exige une preuve de fermeture si le PID peut encore être celui du journal.
  if (options.protectLiveProcess && !finished && same !== false) status = "active";
  else if (loggingError) status = "log_error";
  else if (finished) status = finished;
  else if (same === false) status = "crashed";
  else if (!incompleteTail && same && presence.at
    && (options.now ?? Date.now()) - Date.parse(presence.at) <= SESSION_STALE_MS && (options.now ?? Date.now()) >= Date.parse(presence.at)) status = "active";
  for (const [agentId, worker] of Object.entries(workers)) {
    if (["done", "error", "cancelled"].includes(String(worker.status))) continue;
    if (status === "crashed" || status === "stale" || status === "log_error") { worker.observedStatus = worker.status; worker.status = "unknown"; }
    else if (["finished", "error", "cancelled"].includes(status) && agentId === "main") worker.status = status;
  }
  const selectedWorkers = Object.fromEntries(Object.entries(workers).filter(([key, worker]) => !options.worker || key === options.worker || worker.name === options.worker));
  if (options.worker && !Object.keys(selectedWorkers).length) throw new Error("Worker not found in this session.");
  return { identity, status, activity: presence.activity ?? "unknown", heartbeatAt: presence.at ?? null, incompleteTail, loggingError, workers: selectedWorkers, events,
    ...(lastUserMessageAt ? { lastUserMessageAt } : {}) };
}

export async function listSessions(root: string): Promise<SessionInspection[]> {
  if (!existsSync(root)) return [];
  const sessions: SessionInspection[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try { sessions.push(await inspectSession(root, entry.name, { tail: 0 })); } catch { /* Foreign/incomplete directories are not sessions. */ }
  }
  return sessions.sort((a, b) => b.identity.startedAt.localeCompare(a.identity.startedAt));
}
