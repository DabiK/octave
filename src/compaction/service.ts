import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, TranscriptContext, Usage } from "@earendil-works/pi-ai";
import { compactWithPi, nativeCompaction, piBoundary } from "./pi.ts";
import { Archive, digest } from "./archive.ts";
import type { ArchiveReader, SourceRef } from "./archive.ts";
import { contextSize, messageGroups } from "./context.ts";
import { MAX_SUMMARY_TOOL_CHARS, summaryMessage } from "./summary-input.ts";
import { MAX_PYTHON_STATE_NOTICE_CHARS } from "../python-state.ts";
import type { PythonNames } from "../python-state.ts";
import type { ReplObserver } from "../repl-tool.ts";

export interface CompactionOptions {
  /** Archive relisible par l'agent. Sans dossier (un enfant), elle reste en mémoire et rien ne renvoie l'agent vers elle ni vers `compaction`. */
  directory?: string;
  /** Messages gardés mot pour mot en plus de la première et de la dernière demande : la mission d'un enfant. */
  keeps?: (message: AgentMessage) => boolean;
  objective: string;
  /** Model window, capped by the real model window at session startup. */
  contextWindow?: number;
  /** Trigger estimate; effective ceiling also respects contextWindow - reserveTokens. */
  thresholdTokens?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
  /** Sortie demandée au plus. Chez la plupart des fournisseurs, le raisonnement y compte aussi. */
  summaryTokens?: number;
  /** Longueur publiée au plus, en unités UTF-16. La consigne en demande la moitié, car les modèles dépassent. */
  maxSummaryChars?: number;
  timeoutMs?: number;
  useProviderUsage?: boolean;
  /** `compactAt` abaisse le filet à ce nombre de jetons sans réduire la fenêtre ; l'invitation suit dans la même proportion. */
  percentages?: { invite?: number; net?: number; windowCap?: number; compactAt?: number };
}
/** Plus petit seuil de compactage réglable : en dessous, l'invite seule ne tiendrait plus sous le filet. */
export const MIN_COMPACT_AT = 10_000;
export const COMPACT_AT_INVALID = `Invalid compaction threshold. Enter a whole number of at least ${MIN_COMPACT_AT.toLocaleString("en-US")} tokens.`;
type CompactionTrigger = "agent" | "user" | "net" | "overflow";
export type CompactMode = "on" | "off";
export interface ContextGauge { tokens: number; window: number; percent: number; source: "usage" | "estimate" }
export const MAX_COMPACTION_INSTRUCTIONS = 2000;
const DEFAULT_INVITE = 60, DEFAULT_NET = 85;
export function compactionPercentages({ invite = DEFAULT_INVITE, net = DEFAULT_NET }: { invite?: number; net?: number } = {}) {
  if (![invite, net].every(value => Number.isInteger(value) && value >= 1 && value <= 100) || invite >= net) {
    throw new Error("Invalid compaction thresholds. Use whole percentages from 1 to 100 and set the reminder below the automatic threshold.");
  }
  return { invite, net };
}
type Bounds = Required<Omit<CompactionOptions, "directory" | "keeps" | "percentages" | "useProviderUsage">>;
export interface SummaryRequest { context: TranscriptContext; signal: AbortSignal; maxTokens: number }
export type Summarize = (request: SummaryRequest) => Promise<AssistantMessage>;
const interactiveEvents = new Set(["message", "compaction_usage", "compaction_refused"]);
const archivedEvents = new Set(["agent_created", "model_input", "model_payload", "runtime_event", "cell_start", "cell_end", "cell_failure",
  "message", "repl_start", "repl_end", "repl_failure", "tool_execution_end", "compaction_usage", "compaction_refused"]);
/** `summary` est complète et sert de base à la synthèse suivante ; `shown`, raccourcie au besoin, va dans la vue. */
interface Active { id: string; summary: string; shown: string; hidden: Set<string>; ref: SourceRef; pythonState?: string }
// Pi ne rejoue pas les flux interrompus. Un appel partiel n'a jamais été
// exécuté et n'aura donc pas de résultat à apparier dans le prochain tour.
function replayable(messages: AgentMessage[]): AgentMessage[] {
  const interrupted = (m: AgentMessage) => m.role === "assistant" && (m.stopReason === "aborted" || m.stopReason === "error");
  return messages.some(interrupted) ? messages.filter(m => !interrupted(m)) : messages;
}
/** Garde les lignes entières du début et de la fin. Sans saut de ligne où couper, il ne reste rien et la synthèse est refusée. */
function shorten(summary: string, max: number, readable: boolean): string {
  if (summary.length <= max) return summary;
  const notice = `[Middle of this summary omitted.${readable ? " Read the full text via the archive reference above." : ""}]\n`;
  const half = Math.floor((max - notice.length) / 2);
  if (half < 1) return "";
  const head = summary.lastIndexOf("\n", half - 1) + 1, end = summary.indexOf("\n", summary.length - half - 1) + 1;
  return head || end ? summary.slice(0, head) + notice + (end ? summary.slice(end) : "") : "";
}

interface TransformOptions {
  reserveLastCall?: boolean;
  protectLatestTools?: boolean;
  recovery?: boolean;
  model?: Model<Api>;
  /** Appels encore permis, prochain appel agent compris. */
  remainingCalls?: number;
  /** Jetons réels par jeton estimé, mesurés au premier passage : une fois l'historique remplacé, il n'y a plus de mesure. */
  density?: number;
  /** Suite d'un passage publié, pour la même demande. */
  later?: boolean;
}
type SnapshotNames = (signal?: AbortSignal) => Promise<PythonNames>;
const unavailableNames = (id: string) => `[python-state snapshot ${id}] Python names at compaction are unavailable. No reliable list was retrieved. The namespace may still contain objects.`;
type Publication = { status: "idle" | "pending" | "published" | "refused"; reason?: string; id?: string };

/** Host-only, one current summary; the full Pi transcript and immutable archive remain separate. */
export class CompactionService {
  readonly archive: Archive;
  private bounds: Bounds;
  private baseline?: { message: AssistantMessage; tokens: number };
  private agentCalls = 0;
  private invited = false;
  private lastUsage?: Readonly<{ requested: number; observed: number | null; durationMs: number }>;

  private netRefusal?: { tokens: number; calls: number };
  private readonly references = new WeakMap<object, SourceRef>();
  private readonly sources: { ref: SourceRef; role: string }[] = [];
  private active?: Active;
  private pending?: { trigger: "agent" | "user"; instructions?: string };
  private sequence = 0;
  private publication: Publication = { status: "idle" };
  private archiveFailed = false;
  private lastAttempt?: string;

  private readonly snapshotNames?: SnapshotNames;
  private readonly onTrace?: ReplObserver;
  private configuration: CompactionOptions;
  private modelWindow: number;
  private readonly transcript?: () => AgentMessage[];
  private lastContext: AgentMessage[] = [];
  private readonly previousArchives: readonly ArchiveReader[];

  constructor(configuration: CompactionOptions, secrets: readonly string[] = [], snapshotNames?: SnapshotNames,
    onTrace?: ReplObserver, transcript?: () => AgentMessage[], previousArchives: readonly ArchiveReader[] = []) {
    this.configuration = configuration;
    this.transcript = transcript;
    this.previousArchives = previousArchives;
    this.snapshotNames = snapshotNames;
    this.onTrace = onTrace;
    this.modelWindow = configuration.contextWindow ?? 128_000;
    this.bounds = this.resolveBounds(this.modelWindow);
    const options = this.options;
    if (!options.objective?.trim() || options.objective.length > 16_384) throw new Error("Invalid compaction objective.");
    this.archive = new Archive(configuration.directory, secrets);
    this.archive.append("boundary", { mode: "standard-compaction", options: { directory: configuration.directory, ...this.options },
      messages: "Pi message_end and transformContext backfill; full Pi history retained in host memory",
      runtime: configuration.percentages ? "interactive: messages and summary metrics only, no raw runtime events or provider payloads"
        : "main runtime events and cells at existing captured boundaries; kernel never restarted",
      omissions: "credentials/private thinking/signatures expurgated; upstream display/repr omissions and uncaptured files not recovered",
      durability: "immutable files fsynced before atomic pointer rename; directory fsync/power-loss recovery not guaranteed",
      estimation: contextSize([]).estimation });
  }
  /** L'agent a-t-il la façade Python qui relit l'archive et demande une synthèse ? */
  private get readable(): boolean { return this.configuration.directory !== undefined; }
  get lastSummaryUsage() { return this.lastUsage; }
  get options(): Readonly<Bounds> { return this.bounds; }

  /** Filet et invitation en jetons. Un filet abaissé par `compactAt` entraîne l'invitation dans la même proportion. */
  private policyTokens(window: number, percentages: NonNullable<CompactionOptions["percentages"]>) {
    const { invite, net } = compactionPercentages(percentages);
    const full = Math.floor(window * net / 100), threshold = Math.min(full, percentages.compactAt ?? full);
    return { threshold, invitation: window * invite / 100 * (full ? threshold / full : 1) };
  }

  private resolveBounds(modelWindow: number, percentages = this.configuration.percentages): Bounds {
    const { percentages: _policy, useProviderUsage: _, directory: _directory, keeps: _keeps, ...options } = this.configuration;
    const cap = percentages?.windowCap, at = percentages?.compactAt;
    if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 1)) throw new Error("Invalid compaction window.");
    if (at !== undefined && (!Number.isSafeInteger(at) || at < MIN_COMPACT_AT)) throw new Error(COMPACT_AT_INVALID);
    const window = Math.min(modelWindow, cap ?? modelWindow);
    const policy = percentages && this.policyTokens(window, percentages);
    const threshold = policy ? policy.threshold : window;
    const invitation = policy ? Math.floor(policy.invitation) : 0;
    const reserve = policy ? Math.min(8192, Math.max(1, Math.floor(window / 10)), window - invitation - 1) : 8192;
    const o: Bounds = { ...options, contextWindow: window, thresholdTokens: options.thresholdTokens ?? threshold,
      reserveTokens: options.reserveTokens ?? reserve,
      keepRecentTokens: options.keepRecentTokens ?? (percentages ? Math.min(8000, Math.max(1, Math.floor(threshold / 3))) : 8000),
      summaryTokens: options.summaryTokens ?? (percentages ? 32_768 : 4096),
      maxSummaryChars: options.maxSummaryChars ?? 16_384, timeoutMs: options.timeoutMs ?? 180_000 };
    for (const [key, value] of Object.entries(o)) {
      if (key !== "objective" && (!Number.isSafeInteger(value) || Number(value) < 1)) throw new Error(`Invalid compaction parameter ${key}.`);
    }
    const ceiling = Math.min(o.thresholdTokens, o.contextWindow - o.reserveTokens);
    if (o.contextWindow > 10_000_000 || o.thresholdTokens > o.contextWindow || o.reserveTokens >= o.contextWindow
      || (policy && invitation >= ceiling) || o.keepRecentTokens >= ceiling || o.summaryTokens > 32_768
      || o.maxSummaryChars > 65_536 || o.timeoutMs > 180_000) throw new Error("Inconsistent compaction limits.");
    return o;
  }

  configureModel(window: number): void {
    if (this.configuration.percentages) {
      const bounds = this.resolveBounds(window);
      this.modelWindow = window;
      // Le dernier comptage réel reste le repère du même historique jusqu’au prochain appel.
      if (bounds.contextWindow !== this.bounds.contextWindow) {
        this.bounds = bounds;
        this.invited = false;
        this.netRefusal = undefined;
        this.lastAttempt = undefined;
      }
    } else if (window < this.options.contextWindow) {
      throw new Error("The model's context window is smaller than the configured compaction window. Start a new session.");
    }
  }

  /** Seuil du compactage automatique, en jetons ; `undefined` rend le seuil d'origine. Validé avant d'être retenu. */
  configureThreshold(compactAt?: number): void {
    const { compactAt: _previous, ...percentages } = this.configuration.percentages ?? {};
    if (!this.configuration.percentages) throw new Error("You can change the compaction threshold only in an interactive session.");
    const next = compactAt === undefined ? percentages : { ...percentages, compactAt };
    const bounds = this.resolveBounds(this.modelWindow, next);
    this.configuration = { ...this.configuration, percentages: next };
    this.bounds = bounds;
    this.invited = false;
    this.netRefusal = undefined;
    this.lastAttempt = undefined;
  }

  /** Seuil en vigueur, seuil d'origine (sans choix) et seuil choisi, pour les interfaces. */
  get thresholds(): { adjustable: boolean; window: number; compactAt: number; automatic: number; chosen?: number } {
    const { compactAt: chosen, ...percentages } = this.configuration.percentages ?? {};
    const adjustable = Boolean(this.configuration.percentages);
    const origin = adjustable ? this.resolveBounds(this.modelWindow, percentages) : this.options;
    return { adjustable, window: this.options.contextWindow, compactAt: this.ceiling,
      automatic: Math.min(origin.thresholdTokens, origin.contextWindow - origin.reserveTokens), ...(chosen !== undefined ? { chosen } : {}) };
  }

  addSecrets(values: Iterable<string>): void { this.archive.addSecrets(values); }

  get ceiling(): number { return Math.min(this.options.thresholdTokens, this.options.contextWindow - this.options.reserveTokens); }

  private reference = (message: AgentMessage): SourceRef => {
    let ref = this.references.get(message);
    if (!ref) {
      ref = this.archive.append("message", { message });
      this.references.set(message, ref);
      this.sources.push({ ref, role: message.role });
    }
    return ref;
  };
  observe = (event: { type: string; [key: string]: unknown }): void => {
    // En chat, chaque message suffit pour relire les sources. Recopier le contexte
    // entier à chaque appel coûterait un espace quadratique et dupliquerait les sorties.
    if (!(this.configuration.percentages ? interactiveEvents : archivedEvents).has(event.type)) return;
    // Archive failures disable further publication; never turn a passive observer into transcript loss.
    try {
      if (event.type === "message" && event.message && typeof event.message === "object") this.reference(event.message as AgentMessage);
      else this.archive.append(event.type, event);
    } catch { this.archiveFailed = true; this.publication = { status: "refused", reason: "archive_failed" }; }
  };
  private report(event: Parameters<ReplObserver>[0]): void {
    this.observe(event);
    try { this.onTrace?.(event); } catch { /* L'observateur ne décide pas de la publication. */ }
  }
  private measure(messages: AgentMessage[], estimate: () => number): ContextGauge {
    const baseline = this.baseline;
    const index = baseline ? messages.lastIndexOf(baseline.message) : -1;
    const measurable = baseline && index >= 0;
    const tokens = measurable
      ? baseline.tokens + (index + 1 < messages.length ? contextSize(messages.slice(index + 1)).estimatedTokens : 0)
      : estimate();
    const window = this.options.contextWindow;
    return { tokens, window, percent: Math.round(tokens / window * 100), source: measurable ? "usage" : "estimate" };
  }
  occupation(): ContextGauge {
    const messages = this.transcript?.() ?? this.lastContext;
    return this.measure(messages, () => contextSize(this.resumeMessages(messages)).estimatedTokens);
  }

  agentCallEnded(message: AssistantMessage): ContextGauge {
    this.agentCalls++;
    const usage = message.usage;
    const parts = [usage?.input, usage?.cacheRead, usage?.cacheWrite, usage?.output];
    const tokens = parts.reduce<number>((total, value) => total + (value ?? 0), 0);
    this.baseline = this.configuration.useProviderUsage && parts.every(value => Number.isSafeInteger(value) && value! >= 0)
      && Number.isSafeInteger(tokens) && tokens > 0 ? { message, tokens } : undefined;
    return this.occupation();
  }

  notice(): { text: string; percent: number } | undefined {
    if (!this.configuration.percentages || !this.readable) return;
    const { tokens, window, percent } = this.occupation();
    if (tokens <= this.policyTokens(window, this.configuration.percentages).invitation) {
      this.invited = false;
      return;
    }
    if (this.invited) return;
    this.invited = true;
    const net = Math.round(this.ceiling / window * 100), format = new Intl.NumberFormat("en-US");
    return { percent, text: `[Context] ${percent}% of ${format.format(window)} tokens (${format.format(tokens)}). Automatic compaction at ${net}%. Compact when appropriate with await compaction.compact("what to keep").` };
  }

  status() {
    return { ...this.publication, current: this.active?.ref ?? null, ceilingEstimatedTokens: this.ceiling, ...this.occupation(), lastSummaryUsage: this.lastSummaryUsage };
  }

  request(trigger: "agent" | "user", instructions?: unknown) {
    if (instructions !== undefined && instructions !== null &&
      (typeof instructions !== "string" || [...instructions].length > MAX_COMPACTION_INSTRUCTIONS)) {
      throw new Error("Compaction instructions must be text of at most 2,000 characters.");
    }
    const clean = typeof instructions === "string" ? this.archive.clean(instructions).payload as string : undefined;
    this.pending = { trigger, instructions: clean === undefined ? undefined : [...clean].slice(0, MAX_COMPACTION_INSTRUCTIONS).join("") };
    this.publication = { status: "pending" };
    return this.status();
  }

  async handle(data: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    switch (data.type) {
      case "compaction.compact": return this.request("agent", data.instructions);
      case "compaction.status": return this.status();
      case "compaction.sources": {
        const cursor = data.cursor ?? 0, limit = data.limit ?? 8;
        if (!Number.isSafeInteger(cursor) || Number(cursor) < 0 || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 16) throw new Error("Invalid source page.");
        const end = Math.min(this.sources.length, Number(cursor) + Number(limit));
        return { sources: this.sources.slice(Number(cursor), end), next: end < this.sources.length ? end : null };
      }
      case "compaction.read": {
        const ref = data.ref as SourceRef;
        const row = this.record(ref);
        const offset = data.offset ?? 0, limit = data.limit ?? 4096;
        if (!Number.isSafeInteger(offset) || Number(offset) < 0 || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 8192) throw new Error("Invalid archive page.");
        const text = JSON.stringify(row.payload), end = Math.min(text.length, Number(offset) + Number(limit));
        if (Number(offset) > text.length) throw new Error("Invalid archive offset.");
        return { ref, offset, text: text.slice(Number(offset), end), totalChars: text.length,
          next: end < text.length ? end : null, truncated: end < text.length };
      }
      default: throw new Error("Unknown compaction operation.");
    }
  }

  private record(ref: SourceRef) {
    const prefix = typeof ref?.id === "string" ? ref.id.split(":", 1)[0] : undefined;
    const archive = prefix === this.archive.sessionId ? this.archive : this.previousArchives.find(source => source.sessionId === prefix);
    if (!archive) throw new Error("Unknown source or previous compaction archive unavailable.");
    return archive.read(ref);
  }

  private view(messages: AgentMessage[], refs: Map<AgentMessage, SourceRef>, active = this.active, added?: AgentMessage[]): AgentMessage[] {
    if (!active) return messages;
    const visible = messages.filter(message => !active.hidden.has(refs.get(message)?.id ?? ""));
    // Stable system and original request stay at the front. Snapshots belong to
    // this projection only, never the source transcript or the next summary.
    let prefix = 0;
    while (visible[prefix]?.role === "system") prefix++;
    if (visible[prefix]?.role === "user") prefix++;
    const summary: AgentMessage = { role: "user", content: `[Current handoff summary ${active.id}${this.readable ? `; archive ${JSON.stringify(active.ref)}` : ""}]\n${active.shown}`, timestamp: 0 };
    const projection = [...visible.slice(0, prefix), summary, ...visible.slice(prefix)];
    added?.push(summary);
    if (active.pythonState) {
      // Follow even the latest protected request; never split a call/result pair.
      const position = projection.findLastIndex(message => message.role === "user") + 1;
      const state: AgentMessage = { role: "user", content: active.pythonState, timestamp: 0 };
      projection.splice(position, 0, state);
      added?.push(state);
    }
    return projection;
  }

  /** Les anciennes sauvegardes contiennent la projection. Retirer uniquement
   * les notices synthétiques de l’hôte et réinspecter le kernel déjà restauré. */
  async restore(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
    const isNotice = (m: AgentMessage) => m.role === "user" && m.timestamp === 0 && typeof m.content === "string";
    const source = messages.filter(m => !(isNotice(m) && String(m.content).startsWith("[python-state snapshot ")));
    // Historical sessions used a French heading. The archive reference has the same format.
    const heading = /^\[(?:Current handoff summary|Synthèse courante de passation) (compact-(\d+)); archive (\{.*?\})\]\n([\s\S]+)$/;
    const entry = source.find(m => isNotice(m) && heading.test(String(m.content)));
    if (!entry) return source;
    const match = heading.exec(String(entry.content))!;
    let ref: SourceRef;
    try { ref = JSON.parse(match[3]!); } catch { return source; }
    if (!ref || typeof ref.id !== "string" || !/^[a-f0-9]{64}$/.test(ref.digest)) return source;
    this.sequence = Number(match[2]);
    const shown = match[4]!;
    let summary = shown;
    try {
      const full = (this.record(ref).payload as { summary?: unknown }).summary;
      if (typeof full === "string" && full) summary = full;
    } catch { /* Archive absente : la synthèse visible sert de base. */ }
    const active: Active = { id: match[1]!, summary, shown, ref, hidden: new Set() };
    if (this.snapshotNames) active.pythonState = unavailableNames(active.id);
    this.active = active;
    const original = source.filter(m => m !== entry);
    await this.afterPublication(active, original, new Map(), Infinity, signal);
    return original;
  }

  /** Projection courante, sans lecture d'archive ni nouvelle synthèse. */
  resumeMessages(messages: AgentMessage[]): AgentMessage[] { return this.projection(messages).messages; }

  /** Projection courante, avec ce que la compaction y ajoute (`added`) et le nombre de messages qu'elle en retire. Pour mesurer. */
  projection(messages: AgentMessage[]): { messages: AgentMessage[]; added: AgentMessage[]; hidden: number } {
    messages = replayable(messages);
    const added: AgentMessage[] = [];
    if (!this.active) return { messages, added, hidden: 0 };
    const refs = new Map(messages.flatMap(message => {
      const ref = this.references.get(message);
      return ref ? [[message, ref] as const] : [];
    }));
    const view = this.view(messages, refs, this.active, added);
    return { messages: view, added, hidden: messages.length + added.length - view.length };
  }

  private async afterPublication(candidate: Active, messages: AgentMessage[], refs: Map<AgentMessage, SourceRef>,
    beforeChars: number, signal?: AbortSignal): Promise<AgentMessage[]> {
    if (!this.snapshotNames) return this.view(messages, refs);
    // The fallback is already installed. An abort cannot roll back a publication
    // or leave a stale snapshot from the previous compaction attached to it.
    let status = "unavailable";
    try {
      signal?.throwIfAborted();
      const names = await this.snapshotNames(signal);
      signal?.throwIfAborted();
      const notice = `[python-state snapshot ${candidate.id}] Public names in YOUR Python session at compaction time. This snapshot does not update live. The JSON contains names only. No values were inspected.\n${JSON.stringify(names)}\nNames omitted: ${names.omitted}. Limits are 64 names and 4096 JSON characters.`;
      const clean = this.archive.clean(notice).payload as string;
      if (clean.length > MAX_PYTHON_STATE_NOTICE_CHARS) throw new Error("python_state_size");
      const size = contextSize(this.view(messages, refs, { ...candidate, pythonState: clean }));
      if (size.estimatedTokens > this.ceiling || size.utf16 >= beforeChars) throw new Error("python_state_size");
      candidate.pythonState = clean;
      status = "available";
    } catch {
      signal?.throwIfAborted();
      // Missing/busy/failed inspection is not an empty namespace. Do not retry
      // at subsequent model calls for this same publication.
    }
    try {
      this.archive.append("python_state", { compaction: candidate.id, summary: candidate.ref, status, notice: candidate.pythonState });
    } catch {
      this.archiveFailed = true;
      candidate.pythonState = unavailableNames(candidate.id);
    }
    return this.view(messages, refs);
  }

  async transform(messages: AgentMessage[], signal: AbortSignal | undefined, summarize: Summarize,
    { reserveLastCall, protectLatestTools, recovery, model, remainingCalls = Infinity, density, later = false }: TransformOptions = {}): Promise<AgentMessage[]> {
    signal?.throwIfAborted();
    const original = messages;
    messages = replayable(original);
    if (!this.transcript) this.lastContext = messages;
    const refs = new Map<AgentMessage, SourceRef>();
    // Reading previous refs must stay possible even if a new archive write fails.
    for (const message of messages) {
      const ref = this.references.get(message);
      if (ref) refs.set(message, ref);
    }
    const previous = () => this.view(messages, refs);
    const pending = this.pending;
    const trigger: CompactionTrigger = recovery ? "overflow" : pending?.trigger ?? "net";
    const real = (value: unknown) => Math.ceil(contextSize(value).estimatedTokens * (density ?? 1));
    let before: ContextGauge | undefined;
    let metrics: { durationMs: number; usage: Usage | null; requestedOutputTokens: number } | undefined;
    try {
      for (const message of original) refs.set(message, this.reference(message));
      const view = previous();
      before = this.measure(messages, () => real(view));
      const refusal = this.netRefusal;
      // Le dernier appel permis revient à l'agent.
      if (!recovery && !pending && (before.tokens < this.ceiling || remainingCalls < 2 || (refusal
        && before.tokens - refusal.tokens < this.options.contextWindow * 0.05 && this.agentCalls - refusal.calls < 3))) return view;
      if (reserveLastCall) throw new Error("review_reserved");
      if (this.archiveFailed) throw new Error("archive_failed");
      if (signal?.aborted) throw new Error("aborted");
      const attempt = digest(view);
      if (!recovery && !pending && attempt === this.lastAttempt) return view;
      const sizeBefore = contextSize(view);
      const { contextWindow, summaryTokens } = this.options;
      // Mesurer sur la dernière entrée comptée : un lot juste reçu n'est qu'estimé, et la réponse compte un raisonnement qui n'est pas rejoué.
      // Un dépassement prouve que la vue remplit au moins la fenêtre.
      const counted = this.baseline ? messages.lastIndexOf(this.baseline.message) : -1;
      density ??= Math.max(1, counted > 0 ? (this.baseline!.tokens - this.baseline!.message.usage.output) / contextSize(this.view(messages.slice(0, counted), refs)).estimatedTokens : 1,
        recovery ? contextWindow / sizeBefore.estimatedTokens : 1);
      this.lastAttempt = attempt;
      this.pending = undefined;
      const groups = messageGroups(messages, message => refs.get(message)!, this.configuration.keeps);
      if (groups.some(group => !group.closed)) throw new Error("incomplete_tool_batch");
      const visible = groups.filter(group => !group.sources.every(ref => this.active?.hidden.has(ref.id)));
      const pi = await nativeCompaction();
      signal?.throwIfAborted();
      const latestUser = messages.findLast(message => message.role === "user");
      const newRequest = messages.at(-1) === latestUser && latestUser?.timestamp !== 0;
      const keep = recovery || (pending && newRequest) ? 1 : this.options.keepRecentTokens;
      let suffix = piBoundary(pi, visible, keep);
      // Pi peut garder le lot qui remplit à lui seul la fenêtre. Une demande
      // explicite ou la pression mémoire doit néanmoins libérer le passé.
      if (!visible.slice(0, suffix).some(g => !g.protected && !g.messages.includes(latestUser!))) {
        suffix = Math.max(0, visible.length - 1);
      }
      // Un lot clos trop volumineux reste relisible intégralement par référence.
      const pinned = visible.filter(g => g.protected || g.messages.includes(latestUser!));
      const retained = visible.filter((g, i) => i >= suffix || pinned.includes(g));
      if (real(retained.flatMap(g => g.messages)) >= this.ceiling) {
        suffix = Math.max(0, visible.length - 1);
      }
      if (!protectLatestTools && messages.at(-1)?.role === "toolResult" &&
        (recovery || real([...pinned, visible.at(-1)!].flatMap(g => g.messages)) >=
          (this.configuration.percentages ? this.ceiling : this.options.contextWindow))) {
        suffix = visible.length;
      }
      // Un /steer peut suivre une cellule dont les images attendent encore leur premier envoi.
      if (protectLatestTools) {
        const tools = visible.findLastIndex(group => group.messages.some(message => message.role === "toolResult"));
        if (tools >= 0) suffix = Math.min(suffix, tools);
      }
      const candidates = visible.slice(0, suffix).filter(group => !group.protected && !group.messages.includes(latestUser!));
      if (!candidates.length) throw new Error("no_compactable_groups");
      const previousSummary = this.active ? this.archive.clean(this.active.summary).payload as string : undefined;
      // Do not pay for a summary if the protected/recent messages alone cannot fit.
      const minimum = this.view(messages, refs, { id: "pending", summary: "", shown: "",
        hidden: new Set([...(this.active?.hidden ?? []), ...candidates.flatMap(group => group.sources.map(ref => ref.id))]),
        ref: { id: `${this.archive.sessionId}:pending`, digest: "0".repeat(64) } });
      if (contextSize(minimum).estimatedTokens >= this.ceiling) throw new Error("retained_context_over_budget");
      // Un passé trop grand pour un seul appel : résumer d'abord le plus ancien, la suite reste visible.
      // L'estimation manque souvent un quart des jetons réels, d'où les 70 %. Une petite fenêtre garde aussi la place
      // de la sortie, raisonnement compris.
      const budget = Math.max(contextWindow / 2, Math.min(contextWindow * 0.7, contextWindow - 2 * summaryTokens)) / density - contextSize(previousSummary ?? "").estimatedTokens;
      let left = budget;
      const selected: typeof candidates = [], conversation: ReturnType<typeof summaryMessage>[][] = [], sourceMessages: AgentMessage[] = [];
      for (const group of candidates) {
        // Repasser l'archive dans le filtre courant avant de découper les aperçus.
        const captured = group.messages.map(message =>
          (this.archive.clean(this.archive.read(refs.get(message)!).payload).payload as { message: AgentMessage }).message);
        const project = (max?: number) => captured.map((message, i) => summaryMessage(message, refs.get(group.messages[i]!)!, max));
        const cost = () => contextSize(JSON.stringify(rows)).estimatedTokens;
        let rows = project();
        // Un lot trop gros en premier, ou alors que l'entrée est encore à moitié vide : montrer moins de chaque sortie,
        // sinon ce passage ne libère rien.
        for (let max = MAX_SUMMARY_TOOL_CHARS / 2; (!selected.length || left > budget / 2) && cost() > left && max >= 1024; max /= 2) rows = project(max);
        left -= cost();
        if (left < 0 && selected.length) break;
        selected.push(group);
        conversation.push(rows);
        sourceMessages.push(...captured);
      }
      const selectedRefs = selected.flatMap(group => group.sources);
      const hidden = new Set([...(this.active?.hidden ?? []), ...selectedRefs.map(ref => ref.id)]);
      const serialization = { strategy: "tool-previews-v1", maxToolOutputChars: MAX_SUMMARY_TOOL_CHARS,
        sourceSize: contextSize(sourceMessages),
        projectedSize: contextSize(conversation),
        omittedToolOutputChars: conversation.flat().reduce((sum, row) => sum + ("omittedChars" in row ? row.omittedChars : 0), 0) };
      // Les demandes protégées restent intégrales dans la vue de l’agent. Éviter
      // de doubler une entrée volumineuse dans chaque requête de synthèse.
      const requests = pinned.flatMap(group => group.messages.filter(m => m.role === "user").map(m => {
        const ref = refs.get(m)!;
        return contextSize(m).estimatedTokens > Math.min(2048, contextWindow / 20)
          ? { ref, omitted: true } : { ref, content: m.content };
      }));
      const metadata = this.archive.clean({ objective: this.options.objective, requests,
        ...(pending?.instructions !== undefined ? { agentInstructions: pending.instructions } : {}) }).payload as object;
      // Le format d'archive conserve les références, les deux extrémités des sorties
      // et le masquage avant coupe. Pi l'encadre avec son prompt de passation.
      const messagesToSummarize: AgentMessage[] = [{
        role: "user", timestamp: 0, content: JSON.stringify({ ...metadata, serialization, conversation }),
      }];
      const preparation = {
        firstKeptEntryId: (visible[suffix] ?? visible.find(g => g.messages.includes(latestUser!)))!.sources[0]!.id,
        tokensBefore: before.tokens,
        previousSummary,
        messagesToSummarize,
        settings: { enabled: true, reserveTokens: this.options.reserveTokens, keepRecentTokens: keep },
      };
      const controller = new AbortController();
      const abort = () => controller.abort(new Error("summary_aborted"));
      const cancelled = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      });
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error("summary_timeout")), this.options.timeoutMs);
      const started = Date.now();
      const send = async (context: TranscriptContext) => {
        controller.signal.throwIfAborted();
        const inputSize = contextSize(context.messages);
        // Seule la conversation suit la densité mesurée : les demandes et le prompt de Pi sont du texte ordinaire.
        const room = contextWindow - inputSize.estimatedTokens - Math.ceil((density! - 1) * serialization.projectedSize.estimatedTokens);
        if (room < Math.min(4096, this.options.reserveTokens, this.options.summaryTokens)) throw new Error("summary_input_over_budget");
        // L'estimation peut manquer un quart des jetons réels : ne demander que la moitié de la place restante.
        const maxTokens = Math.min(this.options.summaryTokens, Math.ceil(room / 2), model?.maxTokens ?? Infinity);
        let response: AssistantMessage | undefined;
        try {
          response = await Promise.race([cancelled, summarize({ context, signal: controller.signal, maxTokens })]);
          if (response.stopReason !== "stop" || response.content.some(block => block.type === "toolCall")) throw new Error("summary_incomplete");
          if (!response.content.some(b => b.type === "text" && b.text.trim())) throw new Error("summary_size_refused");
          return response;
        } finally {
          const raw = response?.usage;
          const unknown = response && (response.stopReason === "aborted" || response.stopReason === "error")
            && ![raw?.input, raw?.output, raw?.cacheRead, raw?.cacheWrite, raw?.totalTokens].some(count => count && count > 0);
          const usage = unknown ? null : raw ?? null;
          metrics = { durationMs: Date.now() - started, requestedOutputTokens: maxTokens, usage };
          this.report({ type: "compaction_usage", ...metrics,
            stopReason: response?.stopReason ?? null, aborted: controller.signal.aborted, inputSize, serialization, outputBudgetTokens: maxTokens });
        }
      };
      let text: string;
      try {
        const result = await compactWithPi(pi, preparation, model, Math.ceil(this.options.maxSummaryChars / 2), this.readable, controller.signal, send);
        text = result.summary.trim();
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (metrics) this.lastUsage = Object.freeze({ requested: metrics.requestedOutputTokens, observed: metrics.usage?.output ?? null, durationMs: metrics.durationMs });
      }
      if (signal?.aborted || controller.signal.aborted) throw new Error("summary_aborted");
      if (this.pending) {
        // La nouvelle consigne a priorité. Compter l’appel déjà consommé sans
        // publier sa réponse ni écraser la nouvelle demande en attente.
        this.report({ type: "compaction_refused", reason: "superseded", trigger, ...metrics });
        return previous();
      }
      const full = this.archive.clean(text).payload as string;
      if (!shorten(full, this.options.maxSummaryChars, this.readable)) throw new Error("summary_size_refused");
      const id = `compact-${++this.sequence}`;
      const ref = this.archive.append("summary", { id, summary: full, previous: this.active?.ref ?? null, sources: selectedRefs,
        ...(pending?.instructions !== undefined ? { agentInstructions: pending.instructions } : {}) });
      const candidate: Active = { id, summary: full, shown: "", hidden, ref,
        // En mode interactif, un inventaire trop grand cède la place à l'avis court.
        ...(this.snapshotNames ? { pythonState: this.configuration.percentages ? unavailableNames(id) : "\\".repeat(MAX_PYTHON_STATE_NOTICE_CHARS) } : {}) };
      // Une synthèse qui ne tient pas sous le filet est raccourcie davantage : le texte complet est déjà archivé.
      let sizeAfter = sizeBefore;
      for (let max = this.options.maxSummaryChars; ; max = Math.floor(max / 2)) {
        candidate.shown = shorten(full, max, this.readable);
        if (!candidate.shown) throw new Error("projection_over_budget_or_not_smaller");
        sizeAfter = contextSize(this.view(messages, refs, candidate));
        if (selected.length < candidates.length || sizeAfter.estimatedTokens <= this.ceiling) break;
      }
      if (sizeAfter.utf16 >= sizeBefore.utf16) throw new Error("projection_over_budget_or_not_smaller");
      if (this.archiveFailed) throw new Error("archive_failed");
      if (this.snapshotNames) candidate.pythonState = unavailableNames(id);
      this.archive.append("compaction_prepared", { id, ref, hidden: [...hidden], before: sizeBefore, after: sizeAfter });
      this.archive.publish({ schemaVersion: 1, mode: "standard", id, ref, hidden: [...hidden] });
      // No await or fallible archive operation between publication and in-memory replacement.
      this.active = candidate;
      this.baseline = undefined;
      this.invited = false;
      this.netRefusal = undefined;
      this.publication = { status: "published", id };
      // Deliberately return the promise without awaiting inside this try:
      // cancellation after publication propagates; it is never a refusal.
      return this.afterPublication(candidate, messages, refs, sizeBefore.utf16, signal).finally(() => {
        this.report({ type: "compaction_finished", ...metrics, trigger, before,
          after: this.measure(messages, () => real(this.view(messages, refs))), instructions: Boolean(pending?.instructions) });
      }).then(view => {
        // Chaque passage retire au moins un groupe : la reprise sur le reste se termine toujours.
        // Garder un appel pour l'agent, après celui-ci et le suivant.
        // Un secours n'a droit qu'à un essai : il vise plus bas, car un lot jamais mesuré peut être plus dense.
        if (real(view) <= (recovery ? Math.min(this.ceiling, contextWindow * 0.7) : this.ceiling) || remainingCalls < 3) return view;
        const asked = this.pending !== undefined;
        this.pending ??= pending;
        return this.transform(original, signal, summarize, { reserveLastCall, protectLatestTools, recovery, model, remainingCalls: remainingCalls - 1, density, later: !asked });
      });
    } catch (error) {
      const allowed = /^(review_reserved|archive_failed|aborted|incomplete_tool_batch|no_compactable_groups|retained_context_over_budget|summary_input_over_budget|summary_timeout|summary_aborted|summary_incomplete|summary_size_refused|projection_over_budget_or_not_smaller)$/;
      const reason = error instanceof Error && allowed.test(error.message) ? error.message : "compaction_failed";
      if (this.pending === pending) this.pending = undefined;
      if (metrics || this.configuration.useProviderUsage) {
        this.netRefusal = { tokens: (before ?? this.measure(messages, () => contextSize(previous()).estimatedTokens)).tokens, calls: this.agentCalls };
      }
      // Un passage suivant ne retire pas la synthèse déjà publiée. Sans appel payé, il n'a rien à signaler.
      if (!later || metrics) this.report({ type: "compaction_refused", reason, trigger, ...metrics });
      if (!this.pending && !later) this.publication = { status: "refused", reason };
      signal?.throwIfAborted();
      return previous();
    }
  }
}
