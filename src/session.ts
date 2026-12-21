import { BtwInbox } from "./btw-inbox.ts";
import { createBtwFork, type BtwFork } from "./btw.ts";
import type { KernelLauncher } from "./ports/kernel.ts";
import { startAuthorizer } from "./infra/python-authorizer.ts";
import { ForkWorkspace } from "./fork-workspace.ts";
import { UserChannel } from "./user-channel.ts";
import { WidgetBoard } from "./widgets.ts";
import { Reminders } from "./reminders.ts";
import { once } from "node:events";
import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { ExecutionStore } from "./execution-store.ts";
import type { Receipt } from "./execution-store.ts";
import { fileURLToPath } from "node:url";
import { COMPACT_AT_INVALID, CompactionService, MIN_COMPACT_AT } from "./compaction/service.ts";
import { contextParts } from "./context-breakdown.ts";
import type { ContextBreakdown } from "./context-breakdown.ts";
import { RESUME_NOTICE_PREFIX, withoutResumeNotice } from "./resume-notice.ts";
import type { CompactionOptions } from "./compaction/service.ts";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, UserMessage } from "@earendil-works/pi-ai";
import { agentInstructions, type AgentRole } from "./agent-instructions.ts";
import { discoveryEnabled } from "./discovery-config.ts";
import { loadAgentResources } from "./agent-resources.ts";
import type { AgentResources, ResourceDiscovery } from "./agent-resources.ts";
import { AgentRunError, ProviderFailureError, runPrompt } from "./agent-run.ts";
import { RetryCoordinator } from "./model-retry.ts";
import type { ModelRetryPolicy, ProviderFailure } from "./model-retry.ts";
import type { ModelAccess } from "./models.ts";
import { EFFORT_LEVELS, REQUESTED_THINKING_LEVEL, thinkingPolicy } from "./models.ts";
import { PythonRuntime, PythonStartError, MAX_CELL_CHARS } from "./python-runtime.ts";
import { inspectPythonNames, MAX_WORKER_VARIABLE_NAMES } from "./python-state.ts";
import type { PythonNames } from "./python-state.ts";
import { createPythonAgent } from "./repl-tool.ts";
import type { ReplObserver } from "./repl-tool.ts";
import type { RuntimeEvent, RuntimeHistory } from "./python-runtime.ts";
import { TaskCompletion } from "./task-result.ts";
import { SharedSpaces } from "./shared-space.ts";
import type { SharedAccess } from "./shared-space.ts";
import { WorkerAttempt } from "./routing/learning.ts";
import type { WorkerRouter, Route } from "./routing/router.ts";
import { DecisionService } from "./decisions.ts";
import type { TaskResult } from "./task-result.ts";
import { TeamMailbox, teamBrief } from "./team-mailbox.ts";
import type { TeamMember } from "./team-mailbox.ts";

import { assertSubagentOperation, subagentPolicy } from "./subagents.ts";
import type { SubagentPolicy } from "./subagents.ts";
import { environmentSecrets } from "./secrets.ts";
import { checkResumeFiles, COMPACTION_ARCHIVE_MISSING, limitResumeNames, PYTHON_RESUME_MISSING, readPreviousArchives, resumeCompaction, resumeDelegation, writeResume } from "./session-resume.ts";
import type { ResumeBase, ResumeSaveOptions } from "./session-resume.ts";

const taskModule = fileURLToPath(new URL(existsSync(new URL("../python/harness_task.py", import.meta.url))
  ? "../python/harness_task.py" : "../../python/harness_task.py", import.meta.url));
/** Vue destinée aux aides et aux imports. Les droits restent contrôlés à chaque requête hôte. */
interface Profile {
  discovery: boolean;
  role: AgentRole;
  identity: string;
  access: SharedAccess;
  reminders: boolean;
  widgets?: boolean;
  report?: boolean;
  sandbox?: "parent" | "child";
  authorize?: boolean;
  filtered?: boolean;
  leafChildren?: boolean;
  compaction?: boolean;
}

function bootstrap(profile: Profile, model: Model<Api>) {
  const { role, identity, access, reminders, widgets, report, sandbox, authorize, filtered } = profile;
  const principal = role === "main" || role === "solo";
  const flags = {
    reminders, widgets, report, filtered, authorize, compaction: profile.compaction, guest: sandbox === "child",
    images: sandbox !== "child" && model.input.includes("image"),
  };
  const options = Object.entries(flags).map(([key, value]) => key + "=" + (value ? "True" : "False")).join(", ");
  return [
    "import sys",
    `sys.path.insert(0, ${JSON.stringify(dirname(taskModule))})`,
    // Les paquets du projet restent importables sans masquer la bibliothèque standard.
    "sys.path.append(__import__('os').getcwd()) if __import__('os').getcwd() not in sys.path else None",
    `task = __import__('harness_task').bind_task('${role}', ${authorize ? "True" : "False"}, ${sandbox === "parent" ? "True" : "False"})`,
    role !== "solo" && `from harness_task import team\nteam._configure(${report ? "True" : "False"})`,
    "from harness_repl import repl",
    `repl._configure(${sandbox !== "child" && model.input.includes("image") ? "True" : "False"})`,
    "from harness_process import process",
    "from harness_wait import wait_any",
    "if 'observe' not in sys.modules['__main__'].__dict__: from harness_observe import observe",
    "from harness_web import web",
    !filtered && "from harness_decide import decide\ndecide.__class__._available = True",
    principal && "from harness_user import user",
    principal && widgets && "from harness_ui import ui\nui._configure('off')",
    reminders && "from harness_reminder import reminder\nreminder.__class__._available = True",
    "from harness_shell import bash, environment",
    "from harness_shared import bind_shared, SharedConflict, SharedPermissionError, SharedValueError",
    `shared = bind_shared(${JSON.stringify(identity)}, ${JSON.stringify(access)})`,
    profile.discovery && `if 'discover' not in sys.modules['__main__'].__dict__:\n    discover = __import__('harness_discovery').Discovery(role='${role}', access=shared.permissions, ${options})`,
  ].filter(Boolean).join("\n");
}
const compactionBootstrap = "\nfrom harness_compaction import compaction\ncompaction.__class__._available = True";
const resumeCell = { internal: true, numbered: false };
const pythonModules = JSON.stringify(dirname(taskModule));
const forkImport = `import sys as _harness_sys\nif ${pythonModules} not in _harness_sys.path:\n    _harness_sys.path.insert(0, ${pythonModules})\ndel _harness_sys\nimport harness_fork as _harness_fork`;

function lastMessageText(messages: AgentMessage[], role: "user" | "assistant"): string {
  const content = messages.findLast(message => message.role === role && message.timestamp !== 0)?.content;
  return content === undefined ? "" : contentText(role === "user" ? withoutResumeNotice(content) : content, "");
}

/**
 * waitMs : plus grand délai d’une minuterie Node, pas une politique. Sans délai, une attente dure jusqu’à la remise.
 * decisions : appels `decide` en vol pour toute la session ; les suivants attendent dans l'ordre d'arrivée.
 * children, concurrent : valeurs par défaut de `childLimits`.
 */
export const LIMITS = { children: 8, concurrent: 4, waitMs: 2_147_483_647, checkpoints: 8, decisions: 8 } as const;

/** Tool result given to a branch for the call that was still running when its base was captured. */
export const FORK_NOTICE = "Fork: This conversation continues in an isolated copy with the same context and a copy of the Python variables. The current cell will not continue running here. Your task follows in the next message. You are a leaf. Ignore the main-only block and earlier notices for the main agent. Delegation, user, ui and compaction are unavailable. task.request() retrieves your mission and task.finish submits your result. Check shared.permissions for shared spaces and change reminders. team.report is unavailable unless your mission is visible.";

interface ChildFilter {
  encoded: string;
  start: NonNullable<KernelLauncher["startAuthorized"]>;
}

interface Snapshot { directory: string; skipped: string[] }
/** Frozen fork base: transcript, REPL numbering/outputs and a Python namespace copy on disk. */
interface ForkBase { messages: AgentMessage[]; history: RuntimeHistory; snapshot: Snapshot }

function parseSnapshot(value: unknown): Snapshot {
  const data = value as { directory?: unknown; skipped?: unknown } | null;
  if (!data || typeof data.directory !== "string" || !existsSync(data.directory) || !Array.isArray(data.skipped)
    || !data.skipped.every(name => typeof name === "string")) throw new AgentRunError("Invalid Python state for the fork.");
  return { directory: data.directory, skipped: data.skipped as string[] };
}

interface WidgetRearm {
  rearmed: string[]; dead: string[]; dropped: Record<string, string[]>;
  deadHandlers?: Record<string, string[]>; droppedReasons?: Record<string, string>;
}

function parseWidgetRearm(stdout: string): WidgetRearm {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw new AgentRunError("Could not read widget rearming data."); }
  const data = value as { rearmed?: unknown; dead?: unknown; dropped?: unknown; deadHandlers?: unknown; droppedReasons?: unknown } | null;
  const names = (item: unknown): item is string[] => Array.isArray(item) && item.every(name => typeof name === "string");
  const map = (item: unknown): item is Record<string, string[]> => !!item && typeof item === "object" && !Array.isArray(item)
    && Object.values(item as Record<string, unknown>).every(names);
  const reasons = (item: unknown): item is Record<string, string> => !!item && typeof item === "object" && !Array.isArray(item)
    && Object.values(item as Record<string, unknown>).every(reason => typeof reason === "string");
  if (!data || !names(data.rearmed) || !names(data.dead) || !map(data.dropped)
    || (data.deadHandlers !== undefined && !map(data.deadHandlers))
    || (data.droppedReasons !== undefined && !reasons(data.droppedReasons))) {
    throw new AgentRunError("Could not read widget rearming data.");
  }
  return { rearmed: data.rearmed, dead: data.dead, dropped: data.dropped,
    ...(data.deadHandlers !== undefined ? { deadHandlers: data.deadHandlers } : {}),
    ...(data.droppedReasons !== undefined ? { droppedReasons: data.droppedReasons } : {}) };
}

/** Answer every tool call left open at capture time, so the branch transcript stays well-formed. */
function closeOpenCalls(messages: AgentMessage[], text: string): AgentMessage[] {
  const base = structuredClone(messages);
  const index = base.findLastIndex(message => message.role === "assistant");
  const assistant = base[index];
  // Une cellule lancée directement dans le Python de la session peut n’avoir
  // aucun appel modèle à fermer. La branche doit quand même recevoir son rôle.
  const notice = { role: "user" as const, timestamp: 0, content: text };
  if (assistant?.role !== "assistant") return [...base, notice];
  const answered = new Set(base.slice(index + 1).flatMap(message => message.role === "toolResult" ? [message.toolCallId] : []));
  for (const block of assistant.content) {
    if (block.type === "toolCall" && !answered.has(block.id)) {
      base.push({ role: "toolResult", toolCallId: block.id, toolName: block.name, content: [{ type: "text", text }], isError: false, timestamp: assistant.timestamp });
    }
  }
  return base.length === messages.length ? [...base, notice] : base;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function correction(text: unknown): UserMessage {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_CELL_CHARS) throw new AgentRunError("Correction is empty or too long.");
  return { role: "user", content: text, timestamp: Date.now() };
}

/** Étape d’un worker, pour reconstituer un échec dans le journal. */
type ChildPhase = "authorize" | "kernel" | "bootstrap" | "restore" | "resources" | "agent" | "shutdown";

/**
 * Cause d’échec pour la trace : nom, code, attente et taille de stderr, cadres de pile (sans la ligne du message).
 * Le message n’est gardé qu’au démarrage (authorize, kernel), où il vient de l’hôte : ensuite, il peut recopier
 * une sortie Python, une donnée de l’agent ou une réponse du fournisseur.
 */
function causeOf(error: Error, phase: ChildPhase | undefined): Record<string, unknown> {
  const code = (error as NodeJS.ErrnoException).code;
  const frames = (error.stack ?? "").split("\n").filter(line => /^\s+at /.test(line)).slice(0, 12).join("\n");
  return {
    name: error.name,
    ...(typeof code === "string" ? { code } : {}),
    ...(error instanceof PythonStartError ? { stage: error.stage, elapsedMs: error.elapsedMs, stderrChars: error.stderrChars } : {}),
    ...(phase === "authorize" || phase === "kernel" ? { message: error.message } : {}),
    ...(frames ? { stack: frames } : {}),
  };
}

interface Child {
  attempt?: WorkerAttempt;
  costOwner?: WorkerAttempt;
  routing?: Route;
  workspace?: ForkWorkspace;
  cwd: string;
  corrections: UserMessage[];
  /** Pour keep=True uniquement. done reste la fermeture définitive du kernel. */
  round?: ReturnType<typeof deferred<void>>;
  resume?: (text?: string) => void;
  parentId: string;
  depth: number;
  id: string;
  name: string;
  teamBrief?: string;
  model: Model<Api>;
  effort: ModelThinkingLevel;
  status: "running" | "done" | "error" | "cancelled";
  started: number;
  duration?: number;
  answer?: string;
  result?: TaskResult;
  error?: string;
  /** Catégorie d'un échec du fournisseur, pour le journal. */
  failure?: ProviderFailure;
  /** Étape en cours, puis cause d’un échec hors fournisseur, pour le journal. */
  phase?: ChildPhase;
  cause?: Error;
  launch?: AbortController;
  runtime?: PythonRuntime;
  agent?: Agent;
  variablesObserved?: true;
  reminders?: Reminders;
  /** Branche intégrée ou abandonnée depuis une interface : l'agent l'apprend à sa prochaine demande. */
  settledBy?: "merge" | "discard";
  /** Remise lue par le principal, ou annoncée une fois. */
  known?: boolean;
  done: Promise<void>;
}

/** Début de l'annonce d'une remise non lue. Elle ne vaut que pour le tour en cours. */
const FINISHED = "[Worker ";

function roundDone(child: Child) {
  return child.round ? Promise.race([child.done, child.round.promise]) : child.done;
}

export interface SessionOptions {
  /** CLI sessions install a router. Embedded clients can provide their own config or stay offline. */
  routing?: WorkerRouter | (() => WorkerRouter);
  /** Enfants seulement. Un lanceur explicite n’autorise ni repli local ni délégation depuis l’invité. */
  childKernel?: KernelLauncher;
  /** Désactivation explicite pour les comparaisons hors rappels. */
  reminders?: boolean;
  /** TUI can start without credentials so /login is reachable. No inference bypass. */
  allowUnconfiguredModel?: boolean;
  effort?: ModelThinkingLevel;
  /** Internal subagent capabilities; independent of concurrency limits. Enabled by default. */
  subagents?: SubagentPolicy;
  /** Main is depth zero. Spawned workers at the limit cannot delegate. */
  maxDepth?: 1 | 2;
  /** Enfants par demande et enfants simultanés, pour tout l'arbre ; `LIMITS` par défaut. */
  childLimits?: { children: number; concurrent: number };
  cwd?: string;
  /** Project resources by default. Fixed benchmark profiles explicitly select "none". */
  resourceDiscovery?: ResourceDiscovery;
  /** Override the installation opt-in for controlled sessions and benchmarks. */
  discovery?: boolean;
  /** Standard automatic compaction for every agent. Manual requests and the archive are main-only. */
  compaction?: CompactionOptions;
  resume?: ResumeBase;
  resumeSave?: ResumeSaveOptions;
  secrets?: Iterable<string>;
  /** Opt-in per-agent, per-request cap, also applied to every child. Absent means no harness cap. */
  maxModelCalls?: number;
  /** Nouveaux essais des appels modèle du principal, des workers et de la compaction ; par défaut `DEFAULT_MODEL_RETRY`. */
  modelRetry?: ModelRetryPolicy;
  /** Recipient model calls between unread reminders. Zero keeps manual reading only. */
  teamReminderEvery?: number;
  /** Provider session of a fork: the parent's (default, shared cache routing) or a fresh one. */
  forkSession?: "inherit" | "fresh";
  /** Visible REPL text per cell, in UTF-16 units; does not change capture or model budgets. */
  replDisplayChars?: number;
  /** Observateur optionnel installé avant le premier prompt de chaque agent. */
  onAgent?: (agent: Agent, id: string, runtime: PythonRuntime) => void;
  /** Optional UI-only idle-boundary inspection. Never configured by the one-shot or benchmarks. */
  onWorkerClosing?: (agent: Agent, id: string, runtime: PythonRuntime) => Promise<void>;
  /** Passive host-only observations. Callbacks must not throw or mutate values. */
  onTrace?: ReplObserver;
  /** Donne au principal la façade des widgets (`ui`) et sa consigne. Sans elle, `ui` n'existe pas et ses requêtes sont refusées. */
  widgets?: boolean;
  /** Délai de la sauvegarde au repos après un changement de widget, en millisecondes ; trois secondes par défaut. */
  widgetSaveDelayMs?: number;
  /** Délai maximal entre le premier changement non sauvé et la sauvegarde au repos, en millisecondes ; 30 s par défaut. */
  widgetSaveMaxWaitMs?: number;
  /** Espacement minimal entre deux sauvegardes au repos, en millisecondes ; 30 s par défaut. */
  widgetSaveSpacingMs?: number;
}

function traceHooks(options: SessionOptions, agentId: string) {
  let sessionId: unknown = null, callId: unknown = null, toolCallId: unknown = null;
  const toolCalls = new Map<string, unknown>();
  const cells = new Map<string, { callId: unknown; toolCallId: unknown; phase: string }>();
  const observe: ReplObserver | undefined = options.onTrace ? event => {
    if (event.type === "agent_created") sessionId = event.sessionId;
    if (event.type === "model_input") callId = event.callId;
    if (event.type === "repl_start") {
      toolCallId = event.toolCallId;
      toolCalls.set(String(toolCallId), callId);
    }
    const origin = { callId, toolCallId, phase: callId ? "candidate" : "bootstrap" };
    if (event.type === "cell_start") cells.set(String(event.cellId), { ...origin });
    const cellOrigin = typeof event.cellId === "string" ? cells.get(event.cellId) : undefined;
    // Runtime ownership comes only from the upstream cell ID, never the active tool.
    // Detached asyncio tasks retain their original cell ID; fd writes may have none.
    const linked = event.type === "runtime_event"
      ? { ...(cellOrigin ?? { callId: null, toolCallId: null, phase: callId ? "lifecycle" : "bootstrap" }) }
      : { ...(cellOrigin ?? origin) };
    if (typeof event.toolCallId === "string") {
      linked.callId = toolCalls.get(event.toolCallId) ?? null;
      linked.toolCallId = event.toolCallId;
    }
    options.onTrace!({ agentId, sessionId, ...linked, ...event });
    if (event.type === "repl_end" || event.type === "repl_failure") toolCallId = null;
  } : undefined;
  return { observe, onEvent: observe ? (event: RuntimeEvent) => observe({ type: "runtime_event", event,
    cellId: "id" in event && event.event !== "host_request" ? event.id : null,
    ...(event.event === "done" && event.id === "shutdown" ? { phase: "lifecycle" } : {}) }) : undefined };
}

/** Persistent Python agent; children and limits belong to each request. */
export class AgentSession {
  readonly user = new UserChannel(() => this.wakeWaits());
  private readonly profile: Profile;

  private discoveryShadowed = false;
  private mainInstructions = (model: Model<Api>, shadowed = this.discoveryShadowed) => agentInstructions(this.profile.role, {
    ...this.profile, discovery: this.profile.discovery && !shadowed, displayChars: this.runtime.displayChars, completion: true,
    objective: this.compaction?.options.objective, resources: this.resources.prompt,
    widgetMode: this.widgets?.mode, user: this.user.mode, images: model.input.includes("image"),
  });

  /** Widgets du principal, absents sans `widgets: true` : ils survivent au tour, et le journal n'en garde que les noms et les tailles. */
  readonly widgets: WidgetBoard | undefined;
  readonly subagents: SubagentPolicy;
  readonly runtime: PythonRuntime;
  readonly agent: Agent;
  readonly compaction?: CompactionService;
  readonly resources: AgentResources;
  private readonly access: ModelAccess;
  private model: Model<Api>;
  private effort: ModelThinkingLevel;
  private workspaceQueue = Promise.resolve();
  private readonly children = new Map<string, Child>();
  // « main » et « principal » désignent le principal (/agent, roster) : un nom par défaut ne les prend jamais.
  private readonly workerNames = new Set<string>(["main", "principal"]);
  private readonly checkpoints = new Map<string, ForkBase>();
  private readonly shared: SharedSpaces;
  private readonly decisions: DecisionService;
  private readonly reminders?: Reminders;
  private readonly mailbox: TeamMailbox;
  readonly btwInbox = new BtwInbox(() => this.wakeWaits());
  private readonly btwForks = new Set<BtwFork>();
  private sequence = 0;
  private admissions = 0;
  private active = false;
  private acceptingChildren = true;
  private readonly retries = new RetryCoordinator();
  private readonly modelCallBudget = { used: 0 };
  private stopped = false;
  private turnInterrupted = false;
  private closing?: Promise<void>;
  private settlingForSave?: Promise<void>;
  private resumeSaving?: Promise<void>;
  private widgetSaveTimer?: ReturnType<typeof setTimeout>;
  private widgetsDirty = false;
  private widgetSaveFirstAt?: number;
  private widgetSaveLastAt?: number;
  private lastWidgetIdleSaveAt?: number;
  private widgetSavePausedUntilChange = false;
  private awaitingFirstTurn: boolean;
  /** Widgets d'une reprise sans tableau actif, conservés tels quels et réécrits à chaque sauvegarde. */
  private readonly keptWidgets?: unknown[];
  private store?: ExecutionStore;
  private receipt?: Receipt;
  private batches = 0;
  private saved?: { state: "complete" | "partial" | "failed"; turns: number; generation?: string };
  get lastSave() { return this.saved; }
  private resumeNotice?: string;
  private resumeVersion?: Pick<ResumeBase, "transcript" | "versionDirectory" | "snapshot">;
  private turns: number;
  private readonly options: SessionOptions;
  private readonly completion = new TaskCompletion();
  private request?: string;
  /** Attentes en cours : celles de `task.wait` et celle du tour tenu. Chacune est relue par `wakeWaits`. */
  private readonly waits = new Set<() => void>();
  get result(): TaskResult | undefined { return this.completion.result; }
  get closed(): boolean { return this.stopped || !this.runtime.usable; }

  private constructor(runtime: PythonRuntime, access: ModelAccess, model: Model<Api>, options: SessionOptions, resources: AgentResources,
    mailbox: TeamMailbox, observe?: ReplObserver, compaction?: CompactionService) {
    this.options = options;
    this.widgets = options.widgets === true ? new WidgetBoard(event => options.onTrace?.({ agentId: "main", ...event }), () => this.wakeWaits()) : undefined;
    this.keptWidgets = this.widgets ? undefined : options.resume?.widgets;
    this.awaitingFirstTurn = options.resume !== undefined;
    this.widgets?.watch(() => this.widgetChanged());
    this.mailbox = mailbox;
    this.shared = new SharedSpaces(options.onTrace && (event => options.onTrace?.(event)));
    this.decisions = new DecisionService(access, LIMITS.decisions, event => {
      if (event.type === "decision_finished") {
        this.children.get(String(event.agentId))?.costOwner?.add((event.usage as { cost: { total: number } } | undefined)?.cost.total);
      }
      options.onTrace?.(event);
    });
    this.reminders = this.remindersFor("main");
    this.resources = resources;
    this.subagents = subagentPolicy(options.subagents);
    this.profile = {
      discovery: options.discovery ?? discoveryEnabled(),
      role: this.subagents === "enabled" ? "main" : "solo", identity: "main", access: this.shared.permissions("main"),
      reminders: !!this.reminders, widgets: !!this.widgets, compaction: !!compaction, sandbox: options.childKernel ? "parent" : undefined,
      authorize: !!options.childKernel?.startAuthorized, leafChildren: !!options.childKernel || options.maxDepth === 1,
    };
    this.compaction = compaction;
    this.runtime = runtime;
    this.access = access;
    this.model = model;
    this.effort = options.effort ?? options.resume?.transcript.effort ?? REQUESTED_THINKING_LEVEL;
    this.turns = options.resume?.transcript.turns ?? 0;
    this.resumeVersion = options.resume;
    const transcript = options.resume?.transcript;
    this.agent = createPythonAgent(runtime, model, access.stream, { getThinkingLevel: () => this.effort, subagents: this.subagents, maxModelCalls: options.maxModelCalls, modelRetry: options.modelRetry, retries: this.retries, modelCallBudget: this.modelCallBudget, observe, compaction, completion: this.completion, instructions: this.mainInstructions,
      discovery: this.profile.discovery, begin: this.beginOperation("main"),
      afterBatch: async () => {
        const save = this.options.resumeSave;
        if (save && ++this.batches % (save.checkpointEvery ?? 1) === 0) await this.saveResume(save, undefined, true);
      },
      ...(transcript ? { resume: { messages: transcript.messages, sessionId: transcript.providerSessionId } } : {}),
      btwInbox: this.btwInbox,
      reminders: this.reminders, user: this.user, widgets: this.widgets, teamNotice: () => this.mailbox.notice("main"), holdTurn: signal => this.holdTurn(signal), deferFinish: () => this.deferFinish("main", this.modelCallBudget.used, this.reminders) });
    if (transcript) this.agent.subscribe(event => {
      if (event.type === "message_end" && event.message.role === "assistant" && ["stop", "toolUse"].includes(event.message.stopReason)) {
        this.resumeNotice = undefined;
      }
    });
    options.onAgent?.(this.agent, "main", runtime);
  }

  static async start(access: ModelAccess, selector: string, signal?: AbortSignal, options: SessionOptions = {}): Promise<AgentSession> {
    if (options.maxDepth !== undefined && ![1, 2].includes(options.maxDepth)) throw new AgentRunError("maxDepth must be 1 or 2.");
    if (options.subagents !== undefined) subagentPolicy(options.subagents);
    options = { ...options, ...resumeDelegation(options.resume?.transcript, options.subagents, options.maxDepth) };
    if (options.resume) resumeCompaction(options.resume.transcript, options.compaction ? "on" : "off");
    const mailbox = new TeamMailbox(options.teamReminderEvery, options.onTrace && (event => options.onTrace?.(event)));
    // Résolution et accès configuré contrôlés avant tout kernel.
    const model = access.resolve(selector, { requireAuth: !options.allowUnconfiguredModel });
    if (options.effort !== undefined && !EFFORT_LEVELS.includes(options.effort)) throw new AgentRunError("Invalid effort level.");
    signal?.throwIfAborted();
    let session: AgentSession | undefined;
    if (options.compaction?.contextWindow !== undefined && options.compaction.contextWindow > model.contextWindow) throw new AgentRunError("The compaction window exceeds the model's context window.");
    if (!options.resume && (options.compaction?.percentages?.windowCap ?? 0) > model.contextWindow) {
      throw new AgentRunError("OCTAVE_CONTEXT_WINDOW cannot exceed the model's context window.");
    }
    const previous = options.compaction && options.resume ? readPreviousArchives(options.resume) : undefined;
    const compaction = options.compaction ? new CompactionService({ ...options.compaction, contextWindow: options.compaction.contextWindow ?? model.contextWindow },
      [...environmentSecrets(process.env), ...(options.secrets ?? [])],
      checkpointSignal => inspectPythonNames(session!.runtime, checkpointSignal, { internal: Boolean(options.compaction?.percentages) }),
      options.onTrace && (event => options.onTrace?.({ ...event, agentId: "main" })),
      () => session?.agent.state.messages ?? [], previous?.archives) : undefined;
    let creation: Parameters<ReplObserver>[0] | undefined;
    const hooks = traceHooks(compaction || options.resume && options.onTrace ? { ...options, onTrace(event) {
      if (options.resume && !session && event.type === "agent_created") { creation = event; return; }
      compaction?.observe(event);
      options.onTrace?.(event);
    } } : options, "main");
    const resumeStarted = options.resume ? performance.now() : 0;
    const runtime = await PythonRuntime.start(hooks.onEvent, (data, requestSignal) => session!.handle(data, requestSignal), options.cwd, hooks.observe, {
      displayChars: options.replDisplayChars,
      ...(options.resumeSave ? { sessionId: options.resumeSave.sessionId } : {}),
    });
    try {
      const resources = await loadAgentResources(runtime.cwd, options.resourceDiscovery ?? "project", options.subagents === "enabled");
      signal?.throwIfAborted();
      session = new AgentSession(runtime, access, model, options, resources, mailbox, hooks.observe, compaction);
      if (options.resumeSave) session.store = await ExecutionStore.open(options.resumeSave.directory);
      const widgetRestore = options.resume?.widgets !== undefined && session.widgets
        ? session.widgets.restore(options.resume.widgets) : undefined;
      const restored = options.resume ? await session.restorePython(options.resume, signal) : undefined;
      const resumeBootstrap = options.resumeSave ? `\n${forkImport}\ndel _harness_fork` : "";
      const boot = await runtime.execute(bootstrap(session.profile, model) + resumeBootstrap, signal, options.resume ? resumeCell : undefined);
      if (boot.status !== "ok") throw new AgentRunError("Python bootstrap failed.");
      if (compaction) {
        const loaded = await runtime.execute(compactionBootstrap, signal, options.resume ? resumeCell : undefined);
        if (loaded.status !== "ok") throw new AgentRunError("Compaction bootstrap failed.");
      }
      let widgetRearm: WidgetRearm = { rearmed: [], dead: [], dropped: {} };
      let widgetRearmFailed = false;
      if (options.resume && session.widgets) {
        try {
          const rearmed = await runtime.execute('__import__("harness_ui").rearm()', signal, resumeCell);
          if (rearmed.status !== "ok") widgetRearmFailed = true;
          else widgetRearm = parseWidgetRearm(rearmed.stdout);
        } catch (error) {
          if (signal?.aborted) throw error;
          widgetRearmFailed = true;
        }
      }
      if (restored && options.resume) {
        const { transcript } = options.resume, { restored: count, failed } = restored;
        if (compaction) session.agent.state.messages = await compaction.restore(session.agent.state.messages, signal);
        const status = options.resume.snapshot
          ? `${count} variables restored${failed.length ? `; not restored: ${failed.join(", ")} (their values are lost; rerunning a cell repeats its side effects and may give different values)` : ""}`
          : PYTHON_RESUME_MISSING;
        const archiveNote = previous?.unavailable ? ` (${COMPACTION_ARCHIVE_MISSING}).` : "";
        const pending = options.resume.pending;
        if (pending && transcript.requestKey !== pending.key) {
          session.agent.state.messages.push({ role: "user", timestamp: pending.source === "btw" ? 0 : Date.parse(pending.acceptedAt), content: pending.prompt });
        }
        const recovery = pending ? " " + JSON.stringify([...(options.resume.interrupted ?? []), pending].map(request => ({
          turn: request.turn,
          operations: request.operations.slice(-24).map(({ agent, call, cell, state }) => ({ agent, call, cell, state })),
          result: request.result?.ok ? request.result.text : request.result?.reason ?? "unknown",
        }))) : "";
        const restoredWidgets = session.widgets?.list() ?? [];
        const ignored = widgetRestore?.ignored ?? 0;
        const widgetsLost = ignored;
        const savedHandlers = new Map<string, string[]>();
        for (const item of options.resume.widgets ?? []) {
          if (!item || typeof item !== "object") continue;
          const row = item as { id?: unknown; handlers?: unknown };
          if (typeof row.id !== "string" || !Array.isArray(row.handlers)) continue;
          const names = row.handlers.filter((name): name is string => typeof name === "string");
          if (names.length) savedHandlers.set(row.id, names);
        }
        let widgetHandlers = 0;
        let widgetHandlersLost = 0;
        for (const dropped of Object.values(widgetRearm.dropped)) widgetHandlersLost += dropped.length;
        for (const dead of Object.values(widgetRearm.deadHandlers ?? {})) widgetHandlersLost += dead.length;
        let widgetNotice = "";
        if (session.widgets && ((options.resume.widgets?.length ?? 0) > 0 || restoredWidgets.length > 0 || ignored > 0
          || widgetRearm.dead.length > 0 || Object.keys(widgetRearm.dropped).length > 0)) {
          const listed = session.widgets.handle({ type: "ui.list" }, new AbortController().signal) as { id: string; handlers: string[] }[];
          const handlerRows = listed.filter(row => row.handlers.length > 0);
          widgetHandlers = handlerRows.reduce((total, row) => total + row.handlers.length, 0);
          const lostHandlers: { id: string; name: string }[] = [];
          if (!widgetRearmFailed) {
            for (const row of listed) {
              const savedNames = savedHandlers.get(row.id);
              if (!savedNames) continue;
              const activeNames = new Set(row.handlers);
              const droppedNames = new Set(widgetRearm.dropped[row.id] ?? []);
              for (const name of savedNames) if (!activeNames.has(name) && !droppedNames.has(name)) lostHandlers.push({ id: row.id, name });
            }
            widgetHandlersLost += lostHandlers.length;
          } else {
            for (const row of listed) widgetHandlersLost += (savedHandlers.get(row.id) ?? []).length;
          }
          const restoredText = restoredWidgets.length ? restoredWidgets.map(widget => `${widget.id} « ${widget.title} »`).join(", ") : "none";
          const rearmedText = handlerRows.length ? handlerRows.map(row => `${row.id} (${row.handlers.join(", ")})`).join(", ") : "none";
          const lost: string[] = [];
          if (ignored) lost.push(`${ignored} widget${ignored > 1 ? "s" : ""} ignored`);
          for (const id of widgetRearm.dead) lost.push(id);
          for (const [id, dropped] of Object.entries(widgetRearm.dropped)) for (const name of dropped) {
            lost.push(`${id} (${name}) ${widgetRearm.droppedReasons?.[id] ?? "cannot be copied or too large"}`);
          }
          const lostParts: string[] = [];
          if (lost.length) lostParts.push(`not restored: ${lost.join(", ")}`);
          if (lostHandlers.length) {
            lostParts.push(`handlers not restored: ${lostHandlers.map(({ id, name }) => `${id} ${name} (handle not restored: not a public variable or variable not saved)`).join(", ")}`);
          }
          if (!lostParts.length) lostParts.push("not restored: none");
          const restoredLabel = restoredWidgets.length === 1 ? "1 widget reopened" : `${restoredWidgets.length} widgets reopened`;
          const rearmedLabel = widgetRearmFailed ? "handlers not rearmed"
            : widgetHandlers === 1 ? `handler rearmed: ${rearmedText}` : `handlers rearmed: ${rearmedText}`;
          widgetNotice = ` ${restoredLabel} (${restoredText}); ${rearmedLabel}; ${lostParts.join("; ")}`;
        }
        session.resumeNotice = `${RESUME_NOTICE_PREFIX} Python restarted, ${status}. Names that start with _ are never saved. The previous session’s workers, checkpoints and shared space are closed. Commands started with bash or process were stopped. One started with subprocess may still be running.${archiveNote} ${options.resume.warning ?? ""}${recovery}${widgetNotice}]`;
        options.onTrace?.({ type: "session_resumed", from: transcript.sessionId, lineageId: session.store?.lineageId, messages: transcript.messages.length, turns: transcript.turns,
          restored: count, failed, python: transcript.python,
          widgets: restoredWidgets.length, widgetHandlers, widgetsLost, widgetHandlersLost,
          ms: Math.round(performance.now() - resumeStarted), lastUser: pending && pending.source !== "btw" ? pending.prompt : lastMessageText(transcript.messages, "user"),
          ...(options.resume.warning ? { warning: options.resume.warning } : {}),
          lastAssistant: lastMessageText(transcript.messages, "assistant"),
          ...(previous?.unavailable ? { compactionArchive: COMPACTION_ARCHIVE_MISSING } : {}) });
      }
      if (creation) { compaction?.observe(creation); options.onTrace?.(creation); }
      return session;
    } catch (error) { if (session) await session.close(); else await runtime.close(); throw error; }
  }

  private async restorePython(base: ResumeBase, signal?: AbortSignal): Promise<{ restored: number; failed: string[] }> {
    this.runtime.adoptHistory(base.history);
    if (!base.snapshot) return { restored: 0, failed: [] };
    signal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(this.options.resumeSave?.timeoutMs ?? 30_000)]);
    const temporary = await mkdtemp(join(tmpdir(), "harness-resume-"));
    try {
      const report = join(temporary, "restored.json");
      checkResumeFiles(base);
      const result = await this.runtime.execute(`${forkImport}\ntry:\n    _harness_fork.restore(${JSON.stringify(base.snapshot)}, ${JSON.stringify(report)})\nfinally:\n    del _harness_fork`, signal, resumeCell);
      if (result.status !== "ok") throw new AgentRunError("Failed to restore Python state.");
      const { restored, failed, discoverShadowed } = JSON.parse(await readFile(report, "utf8")) as {
        restored: number; failed: string[]; discoverShadowed?: boolean;
      };
      this.discoveryShadowed = discoverShadowed === true;
      return { restored, failed: limitResumeNames([...new Set([...base.skipped, ...failed])]) };
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }

  private settings(save: ResumeSaveOptions) {
    return { schemaVersion: 1 as const, sessionId: save.sessionId, providerSessionId: this.agent.sessionId!,
      model: `${this.model.provider}/${this.model.id}`, effort: this.effort, subagents: this.subagents,
      maxDepth: this.options.maxDepth ?? 2, compaction: this.compaction ? "on" as const : "off" as const };
  }

  admit(id: string, prompt: string, lookupOnly = false, source?: "btw") {
    if (!this.options.resumeSave || !this.store) return;
    try {
      return this.store.admit(id, prompt, this.settings(this.options.resumeSave), this.turns + 1, this.options.resume, lookupOnly, source);
    } catch (error) {
      if (error instanceof AgentRunError) throw error;
      throw new AgentRunError("Could not save the request. Check disk space and permissions.");
    }
  }

  private beginOperation(agent: string) {
    return (call: string, code: string) => {
      if (!this.receipt || !this.store) return;
      try {
        const done = this.store.begin(this.receipt, agent, call, code);
        return (cell: string, failed: boolean) => {
          try { done(cell, failed); }
          catch { throw new AgentRunError("The cell ran, but its receipt is unavailable. Check its effects before retrying."); }
        };
      } catch { throw new AgentRunError("Cell rejected before execution. The recovery log is unavailable."); }
    };
  }

  /**
   * `idle` : sauvegarde des widgets hors tour, publiée seulement avec un état Python. `background` (au repos, pas à la
   * fermeture) : elle cède à un gestionnaire qui travaille et retient la remise des événements pendant sa copie.
   */
  private async saveResume(save: ResumeSaveOptions, configuration?: { model: string; effort: ModelThinkingLevel }, checkpoint = false, idle = false, background = idle): Promise<"saved" | "busy" | "dead" | "failed" | "failed-after-copy"> {
    const started = performance.now();
    const events: Parameters<ReplObserver>[0][] = [];
    let outcome: "saved" | "busy" | "dead" | "failed" | "failed-after-copy" = "failed";
    let clearedWidgetsDirty: boolean | undefined;
    let captured = false;
    try {
      const reuse = configuration ? this.resumeVersion : undefined;
      if (configuration && !reuse) return "failed";
      const source = this.agent.state.messages;
      const messages = reuse?.transcript.messages ?? (this.compaction?.resumeMessages(source) ?? source)
        .filter(m => m.role !== "assistant" || (m.stopReason !== "error" && m.stopReason !== "aborted"));
      const requestKey = this.receipt?.key ?? this.resumeVersion?.transcript.requestKey;
      const result = await writeResume(save.directory, { ...this.settings(save), ...configuration,
        ...(requestKey ? { requestKey } : {}), ...(checkpoint ? { checkpoint: true } : {}),
        turns: reuse?.transcript.turns ?? this.turns + Number(checkpoint), messages },
      reuse ? { reuse } : { history: this.runtime.captureHistory(), ...(idle ? { requireSnapshot: true } : {}), snapshot: async directory => {
        if (!this.runtime.usable) throw new Error("Python is unavailable.");
        if (background && this.widgets?.handlerBusy) {
          // Un gestionnaire travaille : même issue qu'une exécution en cours, sans événement.
          throw new Error("A Python cell is already running. Run cells sequentially.");
        }
        clearedWidgetsDirty = this.widgetsDirty;
        // Une copie de fin de tour ou un point de reprise pendant un gestionnaire laisse la marque : ce qu'il changera dans
        // Python après la copie part avec la sauvegarde suivante, au plus tard à la fermeture.
        this.widgetsDirty = !idle && this.widgets?.handlerBusy === true;
        this.widgetSaveFirstAt = undefined;
        this.widgetSaveLastAt = undefined;
        const release = background ? this.widgets?.holdDeliveries() : undefined;
        const team = this.subagents === "enabled" ? "True" : "False", compaction = this.compaction ? "True" : "False";
        try {
          try {
            const cell = await this.runtime.execute(`${forkImport}\ntry:\n    _harness_fork.snapshot_for_resume(${JSON.stringify(directory)}, ${team}, ${compaction})\nfinally:\n    del _harness_fork`, AbortSignal.timeout(save.timeoutMs ?? 30_000), resumeCell);
            if (cell.status !== "ok") throw new Error("Failed to copy Python state.");
            const widgets = this.widgets ? this.widgets.saved() : this.keptWidgets;
            captured = true;
            return widgets;
          } catch (error) {
            this.widgetsDirty = this.widgetsDirty || clearedWidgetsDirty;
            throw error;
          }
        } finally {
          release?.();
        }
      } });
      this.resumeVersion = result;
      const generation = basename(result.versionDirectory);
      if (this.receipt) {
        this.receipt.generation = generation;
        this.store!.save(this.receipt);
      }
      this.saved = { state: result.snapshot && !result.skipped.length ? "complete" : "partial", turns: result.transcript.turns, generation };
      events.push({ type: checkpoint ? "resume_checkpoint" : "resume_saved", ...this.saved, messages: messages.length, saved: result.saved, skipped: limitResumeNames(result.skipped),
        python: result.transcript.python, bytes: result.bytes, ms: Math.round(performance.now() - started) });
      if (result.pythonFailure !== undefined) events.push({ type: "resume_save_failed", reason: result.pythonFailure, transcriptSaved: true });
      outcome = "saved";
    } catch (error) {
      if (clearedWidgetsDirty !== undefined) this.widgetsDirty = this.widgetsDirty || clearedWidgetsDirty;
      const reason = error instanceof Error ? error.message : "Save failed.";
      const failure = !this.runtime.usable ? "dead" : /already running|déjà en cours/.test(reason) ? "busy" : "failed";
      if (idle) {
        // Une sauvegarde au repos qui ne publie pas reste silencieuse : la génération courante reste valable.
        outcome = captured && failure === "failed" ? "failed-after-copy" : failure;
        if (failure === "failed") this.pauseWidgetSaveUnlessChanged(clearedWidgetsDirty !== undefined);
      } else {
        this.saved = { state: "failed", turns: this.resumeVersion?.transcript.turns ?? 0 };
        events.push({ type: "resume_save_failed", ...this.saved, reason });
        outcome = captured && failure === "failed" ? "failed-after-copy" : "failed";
        if (outcome === "failed-after-copy") this.pauseWidgetSaveUnlessChanged();
      }
    }
    for (const event of events) {
      try { this.options.onTrace?.(event); } catch { /* La sauvegarde en arrière-plan ne dépend pas de ses observateurs. */ }
    }
    return outcome;
  }

  async waitForResumeSave(): Promise<void> { await this.resumeSaving; }

  private cancelWidgetSaveTimer(): void {
    if (!this.widgetSaveTimer) return;
    clearTimeout(this.widgetSaveTimer);
    this.widgetSaveTimer = undefined;
  }

  private widgetSaveBlocked(): boolean { return this.awaitingFirstTurn; }

  /**
   * Après une sauvegarde en échec, avant ou après sa copie, Python vivant : plus de tentative avant le prochain changement ou la fermeture, sauf si un
   * changement est arrivé pendant la tentative (la copie remet à zéro sa fenêtre ; widgetChanged la rouvre). Une
   * sauvegarde qui échoue avant de commencer sa copie n'a pas remis la fenêtre à zéro : elle se met toujours en pause.
   */
  private pauseWidgetSaveUnlessChanged(copyStarted = true): void {
    if (copyStarted && this.widgetSaveLastAt !== undefined) return;
    this.widgetSavePausedUntilChange = true;
    this.widgetSaveFirstAt = undefined;
    this.widgetSaveLastAt = undefined;
  }

  private abandonWidgetSave(): void {
    this.cancelWidgetSaveTimer();
    this.widgetsDirty = false;
    this.widgetSaveFirstAt = undefined;
    this.widgetSaveLastAt = undefined;
  }

  private widgetChanged(): void {
    if (!this.options.resumeSave) return;
    this.widgetSavePausedUntilChange = false;
    this.widgetsDirty = true;
    const now = Date.now();
    this.widgetSaveFirstAt ??= now;
    this.widgetSaveLastAt = now;
    if (!this.active) this.scheduleWidgetSave();
  }

  private scheduleWidgetSave(): void {
    if (!this.options.resumeSave || !this.widgetsDirty || this.stopped || this.active
      || this.widgetSaveBlocked() || this.widgetSavePausedUntilChange || !this.runtime.usable) return;
    const now = Date.now();
    const delay = this.options.widgetSaveDelayMs ?? 3000;
    const maxWait = this.options.widgetSaveMaxWaitMs ?? 30_000;
    const spacing = this.options.widgetSaveSpacingMs ?? 30_000;
    const first = this.widgetSaveFirstAt ?? now;
    const last = this.widgetSaveLastAt ?? now;
    let due = Math.min(last + delay, first + maxWait);
    if (this.lastWidgetIdleSaveAt !== undefined) due = Math.max(due, this.lastWidgetIdleSaveAt + spacing);
    const wait = Math.max(0, due - now);
    this.cancelWidgetSaveTimer();
    this.widgetSaveTimer = setTimeout(() => {
      this.widgetSaveTimer = undefined;
      void this.queueWidgetSave();
    }, wait);
  }

  /** Enchaîne une sauvegarde complète normale au repos sur celle déjà en cours. */
  private queueWidgetSave(force = false): Promise<void> {
    const save = this.options.resumeSave;
    if (!save) return Promise.resolve();
    this.resumeSaving = (this.resumeSaving ?? Promise.resolve()).then(async () => {
      if (!this.widgetsDirty || this.active || this.widgetSaveBlocked()) return;
      if (!force && (this.stopped || this.widgetSavePausedUntilChange)) return;
      const spacing = this.options.widgetSaveSpacingMs ?? 30_000;
      if (!force && this.lastWidgetIdleSaveAt !== undefined && Date.now() < this.lastWidgetIdleSaveAt + spacing) {
        // Minuteur armé pendant une copie plus longue que l'espacement : il attend son tour.
        this.scheduleWidgetSave();
        return;
      }
      if (!this.runtime.usable) {
        this.abandonWidgetSave();
        return;
      }
      // Un gestionnaire travaille : même issue qu'une copie refusée, sans toucher au disque. La fermeture ne lui cède pas :
      // sa copie passe dès que Python est libre, au prochain await d'un gestionnaire async ou après un gestionnaire synchrone.
      const outcome = !force && this.widgets?.handlerBusy ? "busy" : await this.saveResume(save, undefined, false, true, !force);
      // L'espacement sépare deux copies tentées ; un refus immédiat (Python occupé par une autre exécution) n'en est pas une.
      if (outcome !== "busy") this.lastWidgetIdleSaveAt = Date.now();
      if (outcome === "saved") {
        this.widgetSavePausedUntilChange = false;
        if (!this.stopped && this.widgetsDirty) this.scheduleWidgetSave();
      } else if (outcome === "busy" && !this.stopped && this.widgetsDirty) {
        // Une autre exécution occupait Python : repart d'une fenêtre neuve.
        const now = Date.now();
        this.widgetSaveFirstAt = now;
        this.widgetSaveLastAt = now;
        this.scheduleWidgetSave();
      } else if (outcome === "busy") {
        // Refus pendant la fermeture : les widgets restent marqués non sauvés pour la copie de fermeture.
      } else if (outcome === "dead") {
        // Python mort : plus rien à copier.
        this.abandonWidgetSave();
      } else {
        // Copie en échec, Python vivant : les widgets restent marqués non sauvés pour la copie de fermeture ; sans
        // changement pendant la tentative, plus d'essai avant le prochain (voir pauseWidgetSaveUnlessChanged).
        if (this.widgetSavePausedUntilChange) this.cancelWidgetSaveTimer();
        else if (!this.stopped) this.scheduleWidgetSave();
      }
    });
    return this.resumeSaving;
  }

  /** Exécute tout de suite une sauvegarde au repos en attente (fermeture) ; rend vrai si elle a été lancée. */
  private flushWidgetSave(): boolean {
    if (!this.widgetSaveTimer) return false;
    this.cancelWidgetSaveTimer();
    if (!this.widgetsDirty || this.widgetSaveBlocked() || !this.runtime.usable) return false;
    void this.queueWidgetSave(true);
    return true;
  }

  async run(prompt: string, signal?: AbortSignal): Promise<string> {
    if (this.active) throw new AgentRunError("A request is already running.");
    const started = Date.now();
    try { return await this.runTurn(prompt, signal); }
    finally {
      await this.close();
      this.options.onTrace?.({ type: "agent_settled", agentId: "main", durationMs: Date.now() - started, resultStatus: this.result?.status ?? null });
    }
  }

  get thinking() { return thinkingPolicy(this.model, this.effort); }

  /** Idle changes preserve the transcript, Python namespace and provider session identity. */
  configure(settings: { model?: string; effort?: string; compactAt?: number }): void {
    if (this.active || this.agent.state.isStreaming || this.runtime.activeCellId || [...this.children.values()].some(child => child.status === "running")) {
      throw new AgentRunError("Wait for the current work to finish before changing the model, effort level or compaction threshold.");
    }
    if (this.stopped || !this.runtime.usable) throw new AgentRunError("Session closed.");
    if (settings.effort !== undefined && !EFFORT_LEVELS.includes(settings.effort as ModelThinkingLevel)) throw new AgentRunError(`Invalid effort level. Choose one of ${EFFORT_LEVELS.join(", ")}.`);
    // Zéro rend le seuil d'origine. Tout est validé avant le premier changement.
    const { compactAt } = settings;
    if (compactAt !== undefined) {
      if (!this.compaction?.thresholds.adjustable) throw new AgentRunError("Compaction is disabled for this session. There is no threshold to adjust.");
      if (!Number.isSafeInteger(compactAt) || (compactAt !== 0 && compactAt < MIN_COMPACT_AT)) throw new AgentRunError(COMPACT_AT_INVALID);
    }
    const model = settings.model ? this.access.resolve(settings.model) : this.model;
    try {
      if (model !== this.model) this.compaction?.configureModel(model.contextWindow);
      if (compactAt !== undefined) this.compaction!.configureThreshold(compactAt || undefined);
    } catch (error) { throw new AgentRunError((error as Error).message); }
    const effort = settings.effort as ModelThinkingLevel ?? this.effort;
    const changed = model.provider !== this.model.provider || model.id !== this.model.id || effort !== this.effort;
    this.model = model;
    this.effort = effort;
    this.agent.state.model = model;
    this.agent.state.thinkingLevel = this.thinking.effectiveThinkingLevel;
    const save = this.options.resumeSave;
    if (save && changed && this.turns > 0) {
      const persist = async () => { await this.saveResume(save, { model: `${model.provider}/${model.id}`, effort }); };
      this.resumeSaving = (this.resumeSaving ?? Promise.resolve()).then(persist);
    }
    this.options.onTrace?.({ type: "agent_configured", agentId: "main", model: `${model.provider}/${model.id}`, contextWindow: model.contextWindow, ...this.thinking });
  }

  /** Ce que le principal envoie au modèle, en compteurs seulement. Lecture de l'état JavaScript, possible pendant un tour. */
  context(): ContextBreakdown {
    const messages = this.agent.state.messages;
    const projection = this.compaction?.projection(messages) ?? { messages, added: [], hidden: 0 };
    const parts = contextParts(projection.messages, new Set(projection.added));
    if (this.compaction) {
      return { ...this.compaction.occupation(), parts, compaction: { enabled: true, compactAt: this.compaction.ceiling, compacted: projection.hidden } };
    }
    // Sans compaction, aucun usage n'est suivi : le total est la somme des portions estimées.
    const tokens = parts.reduce((total, part) => total + part.tokens, 0), window = this.model.contextWindow;
    return { tokens, window, percent: window > 0 ? Math.round(tokens / window * 100) : 0, source: "estimate", parts, compaction: { enabled: false } };
  }

  /** Synthèse demandée au nom de l'utilisateur, au repos ou pendant un tour : elle a lieu au prochain appel du principal. */
  compact(instructions?: string): void {
    if (this.closed) throw new AgentRunError("Session closed.");
    if (!this.compaction) throw new AgentRunError("Compaction is disabled for this session.");
    try { this.compaction.request("user", instructions); }
    catch (error) { throw new AgentRunError((error as Error).message); }
  }

  /** L'historique Pi et le namespace Python survivent tant que la session est utilisable. */
  async runTurn(prompt: string, signal?: AbortSignal, admitted?: Receipt, source?: "btw"): Promise<string> {
    if (this.active) throw new AgentRunError("A request is already running.");
    try {
      if (this.resumeSaving) {
        this.active = true;
        this.turnInterrupted = false;
        try {
          await this.resumeSaving;
          if (this.turnInterrupted) throw new AgentRunError("Turn interrupted.");
        } finally { this.active = false; }
      }
      if (this.stopped) throw new AgentRunError("Session closed.");
      if (!this.runtime.usable) {
        await this.close();
        throw new AgentRunError("Python is unavailable. The conversation has ended.");
      }
      signal?.throwIfAborted();
      this.access.resolve(`${this.model.provider}/${this.model.id}`);
      this.receipt = admitted ?? this.admit(randomUUID(), prompt, false, source)?.row;
    } catch (error) {
      if (this.widgetsDirty) this.scheduleWidgetSave();
      throw error;
    }
    this.cancelWidgetSaveTimer();
    this.awaitingFirstTurn = false;
    this.batches = 0;
    this.active = true;
    this.turnInterrupted = false;
    this.acceptingChildren = true;
    this.completion.reset();
    this.modelCallBudget.used = 0;
    this.admissions = 0;
    this.request = prompt;
    const save = this.options.resumeSave;
    let settle: (() => void) | undefined;
    if (save) this.settlingForSave = new Promise<void>(resolve => { settle = resolve; });
    const started = Date.now();
    const abort = () => this.abort();
    try {
      signal?.addEventListener("abort", abort, { once: true });
      // Pi libère le streaming à la fin du prompt. Ses transports filtrent
      // les réponses assistant en erreur ou interrompues à la conversion fournisseur.
      let answer: string;
      // Les messages synthétiques de l'hôte portent la date 0, y compris au premier tour après reprise.
      const user: UserMessage | undefined = this.resumeNotice || source === "btw" ? {
        role: "user", timestamp: source === "btw" ? 0 : Date.now(),
        content: this.resumeNotice ? [{ type: "text", text: this.resumeNotice + "\n\n" }, { type: "text", text: prompt }] : prompt,
      } : undefined;
      try { answer = await runPrompt(this.agent, user ?? prompt, this.completion); }
      finally {
        this.user.clear();
        this.agent.clearSteeringQueue();
        // Tant qu'aucune réponse n'a abouti, l'avis sera rattaché à la prochaine tentative.
        if (user && this.resumeNotice) user.content = [{ type: "text", text: prompt }];
        this.request = undefined;
        this.acceptingChildren = false;
        for (const child of this.children.values()) this.cancel(child);
        const children = await Promise.allSettled([...this.children.values()].map(child => child.done));
        const cleanup = await this.disposeWorkspaces();
        this.children.clear();
        this.mailbox.clear();
        this.reminders?.clear();
        const { processNotices } = this.runtime;
        processNotices.splice(0, Infinity, ...processNotices.filter(notice => !notice.startsWith(FINISHED)));
        const failed = children.find(child => child.status === "rejected");
        if (failed) throw failed.reason;
        if (cleanup.some(result => result.status === "rejected")) throw new AgentRunError("Failed to clean up isolated branches.");
      }
      signal?.throwIfAborted();
      if (this.closed || this.turnInterrupted) throw new AgentRunError("Execution interrupted.");
      if (this.receipt) this.receipt.result = { ok: true, text: answer, ...(this.result ? { task: this.result } : {}) };
      return answer;
    } catch (error) {
      if (this.receipt) this.receipt.result = { ok: false, reason: error instanceof AgentRunError ? error.message : "Turn interrupted or failed." };
      const pythonLost = !this.stopped && !this.runtime.usable;
      if (this.closed && !save) await this.close();
      if (pythonLost) throw new AgentRunError("Python is unavailable. The conversation has ended.");
      if (this.turnInterrupted && !this.stopped) throw new AgentRunError("Turn interrupted.");
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.btwInbox.endTurn();
      try {
        if (this.turnInterrupted) this.options.onTrace?.({ type: "turn_interrupted", agentId: "main", reason: "Interruption requested." });
        this.options.onTrace?.({ type: "turn_settled", agentId: "main", durationMs: Date.now() - started, resultStatus: this.result?.status ?? null,
          reusable: !this.closed });
      } finally {
        this.request = undefined;
        if (save) {
          ++this.turns;
          // Le résultat est consultable même si la publication du snapshot échoue.
          try { if (this.receipt) this.store!.save(this.receipt); }
          catch { /* La publication réessaie de lier le reçu à sa génération. */ }
          this.resumeSaving = this.saveResume(save).then(() => {});
          await this.resumeSaving;
          this.receipt = undefined;
          this.settlingForSave = undefined;
          settle?.();
          if (this.closed) void this.close().catch(() => { /* close() garde la promesse de fermeture. */ });
        }
        this.active = false;
        if (this.widgetsDirty) this.scheduleWidgetSave();
      }
    }
  }

  steer(text: string): void {
    if (this.request === undefined || !this.acceptingChildren || !this.agent.state.isStreaming || this.completion.result || this.turnInterrupted) {
      throw new AgentRunError("No active turn to steer. Send a new message.");
    }
    this.agent.steer(correction(text));
    this.request += "\n\nUser correction: " + text;
    this.wakeWaits();
  }

  /** Un message, une réponse, un clic ou une remise vient d'arriver : chaque attente relit son état, puis rend la main ou continue. */
  private wakeWaits(): void {
    for (const wake of this.waits) wake();
  }

  /**
   * Foreground wait on existing completion promises; no polling and no extra model turn.
   * Le modèle ne lit une correction qu'une fois la cellule finie : tant qu'il en reste une en file, l'attente échoue
   * au lieu de bloquer. Les workers continuent.
   */
  private async waitForChildren(selected: Child[], signal: AbortSignal, corrected: () => boolean, timeoutMs?: number): Promise<void> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => { cleanup(); resolve(); }, timeoutMs);
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); this.waits.delete(wake); };
      const abort = () => { cleanup(); reject(new AgentRunError("Interrupted while waiting for child agents.")); };
      const wake = () => {
        const running = selected.filter(child => child.status === "running").map(child => child.name);
        if (!running.length || !corrected()) return;
        cleanup();
        reject(new AgentRunError(`Wait interrupted by a correction to your request. You will read it after the current batch of cells. Workers still running: ${running.join(", ")}. Apply the correction, then resume with task.wait(name).`));
      };
      signal.addEventListener("abort", abort, { once: true });
      this.waits.add(wake);
      void Promise.all(selected.map(roundDone)).then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
      wake();
    });
  }

  /**
   * Le principal a répondu sans remise : tant que ses workers travaillent, son tour reste ouvert.
   * Vrai quand il a de quoi reprendre : une remise qu'il n'a pas lue, ou une entrée de l'utilisateur.
   */
  private async holdTurn(signal: AbortSignal): Promise<boolean> {
    const working = () => this.directChildren("main").some(child => child.status === "running");
    if (working() && this.options.resumeSave) await this.saveResume(this.options.resumeSave, undefined, true);
    while (!signal.aborted) {
      const finished = this.directChildren("main").filter(child => !child.known && (child.status === "done" || child.status === "error"));
      for (const child of finished) {
        child.known = true;
        this.runtime.processNotices.push(`${FINISHED}${child.name} finished · read it with r = await task.collect(${JSON.stringify(child.name)})]`);
      }
      if (finished.length || this.agent.hasQueuedMessages() || this.user.hasUnread || this.btwInbox.wakePending || this.widgets?.wakePending) return true;
      if (!working()) return false;
      // L'état vient d'être lu sans rien céder : aucun réveil ne peut se glisser avant l'inscription.
      await new Promise<void>(resolve => {
        const wake = () => { this.waits.delete(wake); signal.removeEventListener("abort", wake); resolve(); };
        signal.addEventListener("abort", wake, { once: true });
        this.waits.add(wake);
      });
    }
    return false;
  }

  /** Arrête le tour actif en conservant le kernel principal et l'historique. */
  interrupt(): void {
    if (!this.active || this.stopped || this.turnInterrupted) return;
    this.turnInterrupted = true;
    this.stopTurn();
  }

  abort(): void {
    this.stopped = true;
    this.stopTurn();
  }

  private stopTurn(): void {
    this.acceptingChildren = false;
    this.user.clear();
    this.agent.abort();
    for (const child of this.children.values()) this.cancel(child);
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown().finally(() => this.store?.close());
    return this.closing;
  }

  /** Indépendant des enfants du tour. Le hub fournit l'identité de sa propre session. */
  openBtw(parentId: string, chat: string, mask: (text: string) => string): BtwFork {
    if (this.closed) throw new AgentRunError("Session closed.");
    if (this.subagents === "disabled") throw new AgentRunError("Subagents are disabled for this session.");
    const source = this.agent.state.messages;
    const fork = createBtwFork({
      parent: this.agent, parentId, chat, mask, activity: () => this.closed ? "closed" : this.active ? "turn" : "idle",
      send: (text, reply) => this.btwInbox.send(chat, text, { reply }),
      messages: closeOpenCalls(this.compaction?.resumeMessages(source) ?? source, "The parent continues separately. This is an ephemeral side chat with fresh Python."),
      cwd: this.runtime.cwd, launcher: this.options.childKernel, model: this.model, effort: this.effort,
      stream: this.access.stream, resources: this.resources.prompt, displayChars: this.options.replDisplayChars,
      maxModelCalls: this.options.maxModelCalls, modelRetry: this.options.modelRetry,
    });
    this.btwForks.add(fork);
    return { ask: fork.ask, close: async () => {
      try { await fork.close(); } finally { this.btwForks.delete(fork); }
    } };
  }

  private async shutdown(): Promise<void> {
    this.abort();
    let closeCopies = this.flushWidgetSave() ? 1 : 0;
    if (this.settlingForSave) await this.settlingForSave;
    if (this.resumeSaving) await this.resumeSaving;
    // Un changement après la capture de fin de tour ou au repos part avant la fermeture de Python. Au plus deux copies :
    // la seconde reprend ce qu'un gestionnaire a changé pendant la première. Une copie de fermeture qui vient d'échouer,
    // sans changement depuis, n'est pas retentée.
    while (closeCopies < 2 && this.widgetsDirty && !(closeCopies > 0 && this.widgetSavePausedUntilChange)
      && !this.widgetSaveBlocked() && this.runtime.usable) {
      this.cancelWidgetSaveTimer();
      void this.queueWidgetSave(true);
      await this.resumeSaving;
      closeCopies++;
    }
    const cleanup = await Promise.allSettled([this.runtime.close(), ...Array.from(this.btwForks, fork => fork.close()), ...Array.from(this.children.values(), child => child.done)]);
    cleanup.push(...await this.disposeWorkspaces());
    for (const base of this.checkpoints.values()) rmSync(base.snapshot.directory, { recursive: true, force: true });
    this.checkpoints.clear();
    this.shared.close();
    this.mailbox.clear();
    this.widgets?.close();
    await this.agent.waitForIdle();
    if (cleanup.some(result => result.status === "rejected")) throw new AgentRunError("Session cleanup failed.");
  }

  private cancel(child: Child): void {
    if (child.resume) {
      const release = child.resume;
      child.resume = undefined;
      release();
      return;
    }
    if (child.status !== "running") return;
    child.status = "cancelled";
    child.launch?.abort();
    this.shared.revoke(child.id);
    child.agent?.abort();
    // Le finally de l'enfant attend aussi cette fermeture idempotente.
    if (child.runtime) {
      this.traceWorkerVariables(child);
      void child.runtime.close().catch(() => {});
    }
  }

  private traceWorkerVariables(child: Child, snapshot?: PythonNames): void {
    if (!this.options.onTrace || child.variablesObserved) return;
    child.variablesObserved = true;
    try { this.options.onTrace({ type: "worker_variables", agentId: child.id, ...(snapshot
      ? { names: snapshot.names, count: snapshot.names.length + snapshot.omitted, truncated: snapshot.omitted > 0 }
      : { unavailable: true }) }); }
    catch { /* L'observation ne doit pas retarder la fermeture du kernel. */ }
  }

  private async inspectWorkerVariables(child: Child): Promise<void> {
    let snapshot: PythonNames | undefined;
    if (child.runtime && child.status !== "cancelled") {
      const signal = AbortSignal.timeout(2000);
      try {
        snapshot = await Promise.race([
          inspectPythonNames(child.runtime, signal, { limit: MAX_WORKER_VARIABLE_NAMES, internal: true }),
          once(signal, "abort").then(() => undefined),
        ]);
      } catch { /* Le kernel peut être occupé ou indisponible. */ }
    }
    this.traceWorkerVariables(child, snapshot);
  }

  private snapshot(child: Child) {
    return {
      rlm_child_id: child.id, session_name: child.name, session_dir: child.cwd,
      model: `${child.model.provider}/${child.model.id}`, routing: child.routing,
      status: child.status, settled: child.status !== "running",
      answer_text: child.answer ?? null, answer_preview: child.answer?.slice(0, 256) ?? null,
      result: child.result ?? null,
      error: child.error ?? null, duration_ms: child.duration ?? Date.now() - child.started,
    };
  }

  private roster(child: Child) {
    return { ...this.snapshot(child), status: child.status === "done" ? "completed" : child.status };
  }

  private directChildren(parentId: string) {
    return Array.from(this.children.values()).filter(child => child.parentId === parentId);
  }

  /** Branches isolées encore ouvertes : workers dont la copie Git n'a été ni intégrée ni abandonnée. */
  branches() {
    return [...this.children.values()].filter(child => child.workspace).map(child => ({ id: child.id, name: child.name, running: child.status === "running",
      status: child.status === "done" ? child.result?.status ?? "done" : child.status }));
  }

  /** Différences d'une branche isolée avec son point de départ, entières : l'interface les masque puis les coupe. */
  async branchDiff(id: string, signal: AbortSignal): Promise<string> {
    const child = this.children.get(id);
    if (!child?.workspace) throw new AgentRunError("Isolated branch unavailable.");
    return this.workspaceOperation(async () => {
      if (!child.workspace) throw new AgentRunError("Isolated branch unavailable.");
      return await child.workspace.changes(false, signal) as string;
    });
  }

  /** Intègre ou abandonne une branche terminée, avec les mêmes contrôles que `task.merge` et `task.discard`. */
  async settleBranch(id: string, action: "merge" | "discard", signal: AbortSignal): Promise<void> {
    const child = this.children.get(id);
    if (!child?.workspace) throw new AgentRunError("Isolated branch unavailable.");
    const working = () => child.status === "running";
    if (working()) throw new AgentRunError("The branch is still running. Wait for it to finish.");
    // Un worker gardé pour une relance ne se ferme pas : son agent règle lui-même la branche.
    if (child.resume) throw new AgentRunError("This worker was kept for another run. Its agent handles the branch.");
    // Comme `task.merge` : la copie n'est touchée qu'après la fermeture du Python de la branche.
    await child.done;
    await this.workspaceOperation(async () => {
      signal.throwIfAborted();
      if (!child.workspace) throw new AgentRunError("Isolated branch unavailable.");
      if (!this.acceptingChildren || this.stopped || working()) throw new AgentRunError("The turn stopped or the branch restarted. The branch remains unresolved.");
      if (action === "merge") await child.workspace.changes(true, signal);
      await child.workspace.dispose();
      child.workspace = undefined;
      child.settledBy = action;
      this.options.onTrace?.({ type: "branch_settled", agentId: child.id, action, source: "interface" });
    });
  }

  /** Coordination de l'équipe, en lecture seule et sans Python : espaces et lots, droits, messages, progressions, rappels. */
  coordination() {
    const reminders: Record<string, ReturnType<Reminders["overview"]>> = {};
    if (this.reminders?.overview().length) reminders.main = this.reminders.overview();
    for (const child of this.children.values()) if (child.status === "running" && child.reminders?.overview().length) reminders[child.id] = child.reminders.overview();
    return { ...this.shared.overview(), ...this.mailbox.overview(), reminders };
  }

  private teamPeers(owner?: Child): TeamMember[] {
    const peers: TeamMember[] = this.directChildren(owner?.id ?? "main")
      .filter(child => child.teamBrief !== undefined)
      .map(child => ({ id: child.id, name: child.name, status: child.status, brief: child.teamBrief! }));
    if (owner?.teamBrief === undefined) return peers;
    for (const sibling of this.directChildren(owner.parentId)) {
      if (sibling.id !== owner.id && sibling.teamBrief !== undefined) {
        peers.push({ id: sibling.id, name: sibling.name, status: sibling.status, brief: sibling.teamBrief });
      }
    }
    const parent = this.children.get(owner.parentId);
    if (parent) peers.push({ id: parent.id, name: parent.name, status: parent.status, brief: null });
    else if (owner.parentId === "main") peers.push({ id: "main", name: "main", status: "running", brief: null });
    return peers;
  }

  private target(selector: unknown, parentId: string): Child {
    if (typeof selector !== "string") throw new AgentRunError("Invalid child agent ID.");
    const child = this.children.get(selector) ?? this.directChildren(parentId).find(row => row.name === selector);
    if (!child || child.parentId !== parentId) throw new AgentRunError(`Unknown child agent: ${selector}.`);
    return child;
  }

  // Les appels hôte issus d’une même cellule peuvent arriver en parallèle.
  private workspaceOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.workspaceQueue.then(operation);
    this.workspaceQueue = result.then(() => {}, () => {});
    return result;
  }

  private disposeWorkspaces() {
    return this.workspaceOperation(() => Promise.allSettled([...this.children.values()].map(async child => {
      await child.workspace?.dispose();
      child.workspace = undefined;
    })));
  }

  private async handle(data: Record<string, unknown>, signal: AbortSignal, owner?: Child): Promise<unknown> {
    const parentId = owner?.id ?? "main";
    if (typeof data.type === "string" && data.type.startsWith("user.")) {
      if (owner || !this.acceptingChildren || this.request === undefined) throw new AgentRunError("Only the main agent can use dialogue during an active turn.");
      return this.user.handle(data, signal);
    }
    if (typeof data.type === "string" && data.type.startsWith("ui.")) {
      if (owner) throw new AgentRunError("Only the main agent can use widgets.");
      if (!this.widgets) throw new AgentRunError("Widgets are disabled. They require a GUI-launched engine with OCTAVE_WIDGETS set to a value other than off or left unset.");
      return this.widgets.handle(data, signal);
    }
    if (!owner && typeof data.type === "string" && data.type.startsWith("reminder.")) {
      return this.reminderRequest(data, signal, this.reminders, this.runtime.activeCellId);
    }
    if (typeof data.type === "string" && data.type.startsWith("compaction.")) {
      signal.throwIfAborted();
      if (owner || !this.compaction) throw new AgentRunError("Compaction disabled.");
      if (this.stopped) throw new AgentRunError("Session closed.");
      return this.compaction.handle(data, signal);
    }
    if (typeof data.type === "string" && data.type.startsWith("shared.")) {
      signal.throwIfAborted();
      if (this.stopped || (owner && owner.status !== "running")) return { ok: false, error: { kind: "permission", message: "The shared agent is inactive or the session is closed." } };
      return this.shared.handle(parentId, data, signal);
    }
    // decide ne crée aucun agent : permis au principal, aux workers (leaf compris), aux branches et sans sous-agents.
    if (typeof data.type === "string" && data.type.startsWith("decide.")) {
      signal.throwIfAborted();
      if (this.stopped || (owner && owner.status !== "running")) throw new AgentRunError("decide: agent inactive or session closed.");
      // Une requête détachée (gestionnaire de widget) n'appartient pas à la cellule qui tourne : pas de rattachement.
      const cell = data.detached === true ? undefined : owner ? owner.runtime?.activeCellId : this.runtime.activeCellId;
      return this.decisions.handle(parentId, cell, data, signal);
    }
    if (typeof data.type === "string" && data.type.startsWith("team.")) {
      signal.throwIfAborted();
      assertSubagentOperation(this.subagents, data.type);
      if (this.stopped || this.request === undefined || (owner && owner.status !== "running")) throw new AgentRunError("Agent inactive or turn ended.");
      return this.mailbox.handle(parentId, this.teamPeers(owner), owner?.teamBrief !== undefined, data);
    }
    if (owner && (owner.status !== "running" || owner.depth >= (this.options.maxDepth ?? 2))) throw new AgentRunError("Leaf agent: delegation unavailable.");
    if (owner && !["task.wait", "task.collect", "task.steer", "task.cancel", "task.follow_up",
      "task.spawn", "task.models", "task.list", "task.delete",
      "rlm.find_models", "rlm.run", "rlm.list_subagents", "rlm.collect", "rlm.delete_subagent"].includes(String(data.type))) throw new AgentRunError("This service is unavailable to workers.");
    signal.throwIfAborted();
    if (this.stopped) throw new AgentRunError("Session closed.");
    assertSubagentOperation(this.subagents, data.type);
    switch (data.type) {
      case "task.request": {
        if (this.request === undefined) throw new AgentRunError("No active request.");
        return this.request;
      }
      case "task.finish": {
        if (this.request === undefined) throw new AgentRunError("No active request.");
        return this.completion.submit(data, this.runtime.activeCellId, () => this.deferFinish("main", this.modelCallBudget.used, this.reminders));
      }
      case "task.follow_up": {
        const child = this.target(data.target, parentId);
        if (!child.resume || child.status !== "done") throw new AgentRunError("Only a finished worker started with keep=True can be resumed.");
        const message = correction(data.text);
        const resume = child.resume;
        child.resume = undefined;
        child.attempt = child.known = undefined;
        child.round = deferred<void>();
        child.corrections = [];
        child.answer = child.result = child.duration = undefined;
        child.status = "running";
        resume(String(message.content));
        return true;
      }
      case "task.steer": {
        const child = this.target(data.target, parentId);
        if (child.status !== "running" || (child.agent && !child.agent.state.isStreaming)) throw new AgentRunError("Worker inactive.");
        const message = correction(data.text);
        child.corrections.push(message);
        child.agent?.steer(message);
        this.wakeWaits();
        return true;
      }
      case "rlm.delete_subagent":
      case "task.delete":
      case "task.cancel": {
        const child = this.target(data.target, parentId);
        this.cancel(child);
        await child.done;
        if (data.detached !== true) child.known = true;
        if (data.type !== "task.cancel") {
          if (child.workspace) await this.workspaceOperation(async () => {
            await child.workspace?.dispose();
            child.workspace = undefined;
          });
          this.children.delete(child.id);
        }
        return data.type === "rlm.delete_subagent" ? { subagent: this.roster(child) } : this.snapshot(child);
      }
      case "task.feedback": {
        const child = this.target(data.target, parentId);
        if (child.status !== "done" || !child.attempt?.rate(data.feedback_id, data.rating))
          throw new AgentRunError("Feedback unavailable or already recorded.");
        return { rating: data.rating };
      }
      case "rlm.collect":
      case "task.collect":
      case "task.wait": {
        if (!Array.isArray(data.targets)) throw new AgentRunError("task.wait/collect: targets must be a list.");
        const timeout = data.type === "task.collect" ? 0 : data.timeout_ms;
        if ((timeout !== undefined || data.type === "rlm.collect") &&
            (!Number.isInteger(timeout) || Number(timeout) < 0 || Number(timeout) > LIMITS.waitMs)) {
          throw new AgentRunError(`timeout_ms must be between 0 and ${LIMITS.waitMs}.`);
        }
        const selected = data.targets.length ? [...new Set(data.targets.map(value => this.target(value, parentId)))] : this.directChildren(parentId);
        // Une attente laissée en arrière-plan par une cellule finie, ou par un gestionnaire de widget, ne retient pas l'agent.
        const { agent, runtime } = owner ?? this;
        const foreground = () => data.detached !== true && data.cell !== undefined && data.cell === runtime?.activeCellId;
        const corrected = () => foreground() && !!agent?.hasQueuedMessages();
        if (timeout !== 0) await this.waitForChildren(selected, signal, corrected, timeout as number | undefined);
        return { results: selected.map(child => {
          const result = this.snapshot(child);
          if (child.status !== "running" && data.peek !== true && foreground()) child.known = true;
          const attempt = child.attempt;
          if (!attempt || child.status !== "done" || data.type === "rlm.collect") return result;
          attempt.settle(child.status);
          if (!attempt.token) return result;
          if (!attempt.notified) {
            attempt.notified = true;
            this.runtime.workerNotices.push(`[Worker ${child.name}] After verifying this handoff, optionally call await r.feedback("accepted") if usable as is, "rework" if it needs fixes, or "rejected" if unusable. Use your handoff variable for r. Skip if unsure.`);
          }
          return { ...result, feedback_id: attempt.token };
        }) };
      }
      case "task.models":
      case "rlm.find_models": {
        if (typeof data.query !== "string" || !Number.isInteger(data.limit) || Number(data.limit) < 1 || Number(data.limit) > 100) {
          throw new AgentRunError("task.models: query must be a string and limit must be between 1 and 100.");
        }
        const query = data.query.toLowerCase();
        return { models: this.access.list({ configuredOnly: true }).filter(model => `${model.provider}/${model.id} ${model.name}`.toLowerCase().includes(query))
          .slice(0, Number(data.limit)).map(model => ({ provider: model.provider, id: model.id, name: model.name, selector: `${model.provider}/${model.id}` })) };
      }
      case "task.checkpoint": return this.checkpoint(data);
      case "task.fork": {
        const filter = this.childFilter(data.authorize, owner);
        if (data.workspace === undefined || data.workspace === "shared") return this.fork(data, filter);
        if (data.workspace !== "isolated") throw new AgentRunError("workspace must be shared or isolated.");
        return this.workspaceOperation(async () => {
          signal.throwIfAborted();
          const workspace = await ForkWorkspace.create(this.runtime.cwd, !!this.options.childKernel);
          try {
            signal.throwIfAborted();
            return this.fork(data, filter, workspace);
          } catch (error) { await workspace.dispose(); throw error; }
        });
      }
      case "task.diff":
      case "task.merge":
      case "task.discard": {
        const child = this.target(data.target, parentId);
        if (child.status === "running") throw new AgentRunError("Wait for the branch to finish with task.wait.");
        await child.done;
        return this.workspaceOperation(async () => {
          signal.throwIfAborted();
          if (!child.workspace && child.settledBy) throw new AgentRunError(child.settledBy === "merge"
            ? "Branch already merged into the project from the UI." : "Branch already discarded from the UI.");
          if (!this.acceptingChildren || !child.workspace) throw new AgentRunError("Isolated branch unavailable.");
          if (data.type === "task.diff") return child.workspace.changes(false, signal);
          if (data.type === "task.merge") await child.workspace.changes(true, signal);
          await child.workspace.dispose();
          child.workspace = undefined;
          return true;
        });
      }
      case "task.spawn":
      case "rlm.run": return this.spawn(data, this.childFilter(data.authorize, owner), signal, owner);
      case "task.list": return { children: this.directChildren(parentId).map(child => ({
        rlm_child_id: child.id, name: child.name, model: `${child.model.provider}/${child.model.id}`,
        status: child.status === "done" ? child.result?.status ?? "unstructured" : child.status,
      })) };
      case "rlm.list_subagents": return { subagents: this.directChildren(parentId).map(child => this.roster(child)) };
      default: throw new AgentRunError(`Unsupported host_request: ${String(data.type)}.`);
    }
  }

  private remindersFor(actor: string) {
    if (this.options.reminders !== false) return new Reminders((space, lot) => this.shared.revision(actor, space, lot));
  }

  private reminderRequest(data: Record<string, unknown>, signal: AbortSignal, reminders?: Reminders, cell?: string) {
    signal.throwIfAborted();
    if (!reminders || this.stopped || this.turnInterrupted || this.request === undefined) throw new AgentRunError("Reminders unavailable.");
    return reminders.handle(data, cell);
  }

  private deferFinish(actor: string, calls: number, reminders?: Reminders) {
    if (this.stopped || this.turnInterrupted || this.options.maxModelCalls !== undefined && calls >= this.options.maxModelCalls) return;
    if (reminders?.reviewRequested) return reminders.reviewPending ? { unread: 0, reminder: true } : undefined;
    const unread = this.mailbox.deferFinish(actor);
    const reminder = reminders?.deferFinish(unread > 0) ?? false;
    if (unread || reminder) return { unread, reminder };
  }

  /** Nom tiré de la mission par Python (harness_task._worker_name), rendu unique dans la session. */
  private defaultWorkerName(base: unknown): string | undefined {
    return typeof base === "string" && base.length <= 24 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(base) ? this.availableWorkerName(base) : undefined;
  }

  private availableWorkerName(base: string): string {
    let name = base;
    for (let index = 2; this.workerNames.has(name); index++) {
      const suffix = `-${index}`;
      name = base.slice(0, 24 - suffix.length).replace(/-+$/, "") + suffix;
    }
    return name;
  }

  private childFilter(encoded: unknown, owner?: Child): ChildFilter | undefined {
    if (encoded === undefined) return;
    // Le désérialiseur exécute du Python côté hôte. Ne jamais accepter de code d’un enfant.
    if (owner) throw new AgentRunError("Only the main agent can use authorize.");
    const launcher = this.options.childKernel;
    if (!launcher?.startAuthorized) {
      throw new AgentRunError("authorize requires a compatible sandbox. Select a Gondolin VM in Settings → Subagent sandbox or start Octave with OCTAVE_CHILD_SANDBOX=gondolin.");
    }
    if (typeof encoded !== "string" || !encoded) throw new AgentRunError("Invalid authorize function.");
    return { encoded, start: launcher.startAuthorized.bind(launcher) };
  }

  private checkChildLimits(): void {
    const { children, concurrent } = this.options.childLimits ?? LIMITS;
    if (this.admissions >= children) throw new AgentRunError(`Reached the limit of ${children} child agents per request (OCTAVE_MAX_CHILDREN).`);
    if (Array.from(this.children.values()).filter(child => child.status === "running" || child.resume).length >= concurrent) {
      throw new AgentRunError(`Reached the limit of ${concurrent} concurrent child agents (OCTAVE_MAX_CONCURRENT_CHILDREN). Collect results before starting more.`);
    }
  }

  private async spawn(data: Record<string, unknown>, filter: ChildFilter | undefined, signal: AbortSignal, owner?: Child) {
    if (!this.acceptingChildren) throw new AgentRunError("No active request. Previous child agents are unavailable.");
    const kwargs = data.kwargs;
    if (!kwargs || typeof kwargs !== "object" || Array.isArray(kwargs)) throw new AgentRunError("Invalid spawn options.");
    const args = kwargs as Record<string, unknown>;
    for (const key of Object.keys(args)) {
      if (!["name", "model", "thinking", "access", "team_brief"].includes(key)) throw new AgentRunError(`Unsupported spawn option: ${key}.`);
    }
    if (args.thinking !== undefined && !EFFORT_LEVELS.includes(args.thinking as ModelThinkingLevel)) throw new AgentRunError(`Invalid thinking level. Choose one of ${EFFORT_LEVELS.join(", ")}.`);
    if (typeof data.prompt !== "string" || !data.prompt.trim() || data.prompt.length > MAX_CELL_CHARS) throw new AgentRunError("Child prompt is empty or too long.");
    const checkAdmission = () => {
      if (!this.acceptingChildren || this.stopped || this.turnInterrupted || (owner && owner.status !== "running")) throw new AgentRunError("Agent inactive or turn ended.");
      const name = args.name === undefined ? this.defaultWorkerName(data.defaultName) : args.name;
      if (typeof name !== "string" || !/^[\w-]{1,64}$/.test(name)) throw new AgentRunError("Child agent names must be 1 to 64 characters long and contain only ASCII letters, digits, _ or -.");
      if (this.directChildren(owner?.id ?? "main").some(child => child.name === name)) throw new AgentRunError("Child agent name already in use, possibly assigned automatically to a worker started without a name. Choose another name.");
      this.checkChildLimits();
      return name;
    };
    let name = checkAdmission();
    if (args.model !== undefined && (typeof args.model !== "string" || !args.model.trim())) throw new AgentRunError("Empty or invalid model selector. Omit model for default routing.");
    if (data.keep !== undefined && typeof data.keep !== "boolean") throw new AgentRunError("keep must be a boolean.");
    const base = owner?.cwd ?? this.runtime.cwd;
    if (data.cwd !== undefined && (typeof data.cwd !== "string" || !data.cwd.trim())) throw new AgentRunError("Invalid child working directory.");
    let cwd = typeof data.cwd === "string" ? resolve(base, data.cwd) : base;
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new AgentRunError("Child working directory not found.");
    if (this.options.childKernel) {
      cwd = realpathSync(cwd);
      const path = relative(realpathSync(base), cwd);
      if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
        throw new AgentRunError("The child's working directory must stay within the project.");
      }
    }
    const inherited = owner?.model ?? this.model;
    const brief = teamBrief(args.team_brief);
    const effort = args.thinking as ModelThinkingLevel | undefined ?? owner?.effort ?? this.effort;
    const actor = owner?.runtime ?? this.runtime;
    let selector = typeof args.model === "string" ? args.model : `${inherited.provider}/${inherited.id}`;
    let routing: Route | undefined;
    let attempt: WorkerAttempt | undefined;
    if (this.options.routing && data.type === "rlm.run" && args.model === undefined) {
      const router = typeof this.options.routing === "function" ? this.options.routing() : this.options.routing;
      await router.checkInherited(this.access, inherited, signal);
      signal.throwIfAborted();
      name = checkAdmission();
    }
    if (this.options.routing && data.type === "task.spawn") {
      if (typeof args.model === "string") routing = { mode: "explicit", reason: "requested" };
      else {
        const router = typeof this.options.routing === "function" ? this.options.routing() : this.options.routing;
        const choice = await router.select(this.access, this.decisions, inherited, effort, data.prompt,
          owner?.id ?? "main", actor.activeCellId, signal, !!this.options.childKernel);
        signal.throwIfAborted();
        // A parallel request may have used the same name or the last slot while the classifier ran.
        name = checkAdmission();
        selector = choice.selector;
        routing = choice.routing;
        if (!owner && router.config.learning !== false && routing.mode === "automatic" && routing.skill && routing.effort && routing.reference_usd) {
          attempt = new WorkerAttempt(router.history, selector, routing.skill, routing.effort, routing.reference_usd);
        }
      }
    }
    const model = this.access.resolve(selector);
    const child: Child = { id: `child:${++this.sequence}`, name, cwd, corrections: [], parentId: owner?.id ?? "main", depth: (owner?.depth ?? 0) + 1, model, effort, routing, attempt, costOwner: owner?.costOwner ?? attempt, teamBrief: brief, status: "running", started: Date.now(), done: Promise.resolve() };
    if (data.keep) child.round = deferred<void>();
    this.shared.grant(child.id, args.access ?? {}, child.parentId);
    this.workerNames.add(child.name);
    ++this.admissions;
    this.children.set(child.id, child);
    this.options.onTrace?.({ type: "child_admitted", agentId: child.id, parentAgentId: child.parentId, depth: child.depth, name: child.name,
      model: `${model.provider}/${model.id}`, objective: data.prompt, ...(brief !== undefined ? { teamBrief: brief } : {}), access: this.shared.permissions(child.id) });
    // L'admission ne dépend ni du démarrage Python ni du premier appel fournisseur.
    if (routing) actor.workerNotices.push(`[Worker ${name}] ${model.provider}/${model.id} (${routing.mode}, ${routing.skill ? routing.skill + ", " : ""}${routing.reason}${routing.sync ? ", benchmarks " + routing.sync : ""}${routing.quota_excluded ? ", quota excluded " + routing.quota_excluded : ""})`);
    child.done = this.runChild(child, data.prompt, filter).finally(() => this.wakeWaits());
    return { rlm_child_id: child.id, name: child.name, session_dir: child.cwd, model: `${model.provider}/${model.id}`, routing };
  }

  /** Captured inside the parent's running cell: the transcript ends on that still-open tool call. */
  private capture(snapshot: unknown): ForkBase {
    const messages = this.agent.state.messages;
    return { messages: structuredClone(this.compaction?.resumeMessages(messages) ?? messages),
      history: this.runtime.captureHistory(), snapshot: parseSnapshot(snapshot) };
  }

  private checkpoint(data: Record<string, unknown>) {
    if (this.request === undefined) throw new AgentRunError("No active request.");
    if (typeof data.name !== "string" || !/^[\w-]{1,64}$/.test(data.name)) throw new AgentRunError("Checkpoint names must be 1 to 64 characters long and contain only ASCII letters, digits, _ or -.");
    if (this.checkpoints.has(data.name)) throw new AgentRunError("Checkpoint name already in use.");
    if (this.checkpoints.size >= LIMITS.checkpoints) throw new AgentRunError(`Reached the limit of ${LIMITS.checkpoints} checkpoints per conversation.`);
    const base = this.capture(data.snapshot);
    this.checkpoints.set(data.name, base);
    this.options.onTrace?.({ type: "checkpoint_created", agentId: "main", name: data.name, messages: base.messages.length, skipped: base.snapshot.skipped });
    return { name: data.name, skipped: base.snapshot.skipped };
  }

  private fork(data: Record<string, unknown>, filter?: ChildFilter, workspace?: ForkWorkspace) {
    if (!this.acceptingChildren) throw new AgentRunError("No active request. Previous child agents are unavailable.");
    if (typeof data.objective !== "string" || !data.objective.trim() || data.objective.length > MAX_CELL_CHARS) throw new AgentRunError("Fork objective is empty or too long.");
    const name = data.name === undefined ? this.defaultWorkerName(data.defaultName) : data.name;
    if (typeof name !== "string" || !/^[\w-]{1,64}$/.test(name)) throw new AgentRunError("Child agent names must be 1 to 64 characters long and contain only ASCII letters, digits, _ or -.");
    if (this.directChildren("main").some(child => child.name === name)) throw new AgentRunError("Child agent name already in use, possibly assigned automatically to a worker started without a name. Choose another name.");
    this.checkChildLimits();
    const brief = teamBrief(data.team_brief);
    let base: ForkBase, owned = false;
    if (data.at === null || data.at === undefined) { base = this.capture(data.snapshot); owned = true; }
    else {
      const found = typeof data.at === "string" ? this.checkpoints.get(data.at) : undefined;
      if (!found) throw new AgentRunError(`Unknown checkpoint: ${String(data.at)}.`);
      base = found;
    }
    const child: Child = { id: `child:${++this.sequence}`, name, workspace, cwd: workspace?.cwd ?? this.runtime.cwd, corrections: [], parentId: "main", depth: 1, model: this.model, effort: this.effort, teamBrief: brief, status: "running", started: Date.now(), done: Promise.resolve() };
    try { this.shared.grant(child.id, data.access ?? {}); }
    catch (error) { if (owned) rmSync(base.snapshot.directory, { recursive: true, force: true }); throw error; }
    this.workerNames.add(child.name);
    ++this.admissions;
    this.children.set(child.id, child);
    this.options.onTrace?.({ type: "child_admitted", agentId: child.id, parentAgentId: child.parentId, depth: child.depth, name: child.name, kind: "fork",
      base: owned ? "tip" : data.at, model: `${this.model.provider}/${this.model.id}`, objective: data.objective,
      ...(brief !== undefined ? { teamBrief: brief } : {}), access: this.shared.permissions(child.id) });
    child.done = this.runChild(child, data.objective, filter, { base, owned }).finally(() => this.wakeWaits());
    return { rlm_child_id: child.id, name: child.name, session_dir: child.cwd, model: `${this.model.provider}/${this.model.id}`,
      kind: "fork", workspace: workspace ? "isolated" : "shared", skipped: base.snapshot.skipped };
  }

  /** Réglages `percentages` du principal, dont `compactAt` et `windowCap`, sur la fenêtre du modèle de l'enfant. Les autres, comme `thresholdTokens`, ne sont pas transmis. `keeps` désigne ce que rend `task.request()` et l'avis de branche. */
  private childCompaction(child: Child, keeps: (message: AgentMessage) => boolean): CompactionService | undefined {
    if (!this.options.compaction) return;
    return new CompactionService({ keeps, objective: "Complete the delegated mission.",
      contextWindow: child.model.contextWindow, useProviderUsage: true,
      percentages: { ...this.options.compaction.percentages, compactAt: this.compaction?.thresholds.chosen } },
      [...environmentSecrets(process.env), ...(this.options.secrets ?? [])],
      signal => inspectPythonNames(child.runtime!, signal, { internal: true }),
      this.options.onTrace && (event => this.options.onTrace?.({ ...event, agentId: child.id })),
      () => child.agent?.state.messages ?? []);
  }

  private async runChild(child: Child, prompt: string, filter?: ChildFilter, fork?: { base: ForkBase; owned: boolean }): Promise<void> {
    const sourceRequest = this.request;
    let authorizer: Awaited<ReturnType<typeof startAuthorizer>> | undefined;
    const reminders = child.reminders = this.remindersFor(child.id);
    try {
      const hooks = traceHooks(this.options, child.id);
      const completion = new TaskCompletion();
      const modelCallBudget = { used: 0 };
      let mission: UserMessage | undefined;
      let launcher = this.options.childKernel;
      child.launch = new AbortController();
      if (filter) {
        child.phase = "authorize";
        try { authorizer = await startAuthorizer(filter.encoded, child.launch.signal); }
        catch (error) {
          if (error instanceof Error) child.cause = error;
          throw new AgentRunError("Could not start the child's authorize function.");
        }
        const { authorize } = authorizer;
        launcher = { start: launch => filter.start(launch, authorize) };
      }
      const leaf = !!fork || !!launcher || child.depth >= (this.options.maxDepth ?? 2);
      child.phase = "kernel";
      child.runtime = await PythonRuntime.start(hooks.onEvent, async (data, signal) => {
        if (typeof data.type === "string" && data.type.startsWith("reminder.")) {
          if (child.status !== "running") throw new AgentRunError("Agent inactive.");
          return this.reminderRequest(data, signal, reminders, child.runtime?.activeCellId);
        }
        if (data.type === "task.request") return [prompt, ...child.corrections.map(c => c.content)].join("\n\n");
        if (data.type === "task.finish") return completion.submit(data, child.runtime?.activeCellId, () => this.deferFinish(child.id, modelCallBudget.used, reminders));
        // L'appel part de l'hôte, hors de la sandbox : un enfant filtré y ferait sortir ses données sans passer par authorize.
        if (filter && typeof data.type === "string" && data.type.startsWith("decide.")) {
          throw new AgentRunError("decide: unavailable to a child started with authorize= because its data would bypass the filter via the host.");
        }
        if (typeof data.type === "string" && ["shared.", "team.", "compaction.", "decide."].some(prefix => (data.type as string).startsWith(prefix))) {
          return this.handle(data, signal, child);
        }
        if (!fork && !launcher) return this.handle(data, signal, child);
        throw new AgentRunError("Leaf agent: recursive delegation and host services are unavailable.");
      }, child.cwd, hooks.observe, {
        displayChars: this.options.replDisplayChars,
        ...(this.options.resumeSave ? { sessionId: this.options.resumeSave.sessionId } : {}),
        kernel: launcher && { launcher, launch: {
          agentId: child.id, kind: fork ? "fork" : "spawn", signal: child.launch.signal,
          isolatedRoot: child.workspace?.root, snapshot: fork?.base.snapshot.directory,
        } },
      }).catch((error: unknown) => {
        if (child.status === "cancelled" || error instanceof AgentRunError || !(error instanceof Error)) throw error;
        child.cause = error;
        throw new AgentRunError(`Child Python runtime unavailable: ${(error.message.split("\n", 1)[0] ?? "").slice(0, 300)}`);
      });
      this.options.onTrace?.({ type: "kernel_started", agentId: child.id,
        sandbox: launcher ? this.options.childKernel?.sandbox ?? "sandbox" : "local", ...child.runtime.startup });
      if (!authorizer) child.launch = undefined;
      if (child.status === "cancelled") return;
      const profile: Profile = {
        discovery: this.profile.discovery,
        role: leaf ? "leaf" : "manager", identity: child.id, access: this.shared.permissions(child.id),
        reminders: !!reminders, sandbox: launcher ? "child" : undefined, filtered: !!filter, report: child.teamBrief !== undefined,
      };
      const childBootstrap = bootstrap(profile, child.model);
      child.phase = "bootstrap";
      const boot = await child.runtime.execute(childBootstrap);
      if (boot.status !== "ok") throw new AgentRunError("Child bootstrap failed.");
      if (child.status !== "running") return;
      let branch: { messages: AgentMessage[]; sessionId?: string; callScope: string } | undefined;
      if (fork) {
        // Parent variables first, then the child's own facades over the copied ones.
        child.phase = "restore";
        const restored = await child.runtime.execute(`import harness_fork as _harness_fork\ntry:\n    _harness_fork.restore(${JSON.stringify(child.runtime.process.guestSnapshot ?? fork.base.snapshot.directory)})\nfinally:\n    del _harness_fork`);
        if (restored.status !== "ok") throw new AgentRunError("Failed to copy Python state for the fork.");
        const { failed, discoverShadowed } = JSON.parse(restored.stdout) as { failed: string[]; discoverShadowed?: boolean };
        if (discoverShadowed) profile.discovery = false;
        child.phase = "bootstrap";
        if ((await child.runtime.execute(childBootstrap)).status !== "ok") throw new AgentRunError("Child bootstrap failed.");
        if (child.status !== "running") return;
        child.runtime.adoptHistory(fork.base.history);
        const missing = [...new Set([...fork.base.snapshot.skipped, ...failed])];
        const notice = FORK_NOTICE + (profile.report ? " Your mission is visible. Use await team.report('progress') to share progress." : "") + (child.workspace ? " Your working directory is a temporary Git copy. Use paths relative to this copy. Inherited absolute paths may still point to the parent." : "") + (this.compaction ? " Only the main agent can read the archive references cited in the summary." : "");
        branch = { messages: closeOpenCalls(fork.base.messages, missing.length ? `${notice} Variables not copied: ${missing.join(", ")}.` : notice),
          sessionId: this.options.forkSession === "fresh" ? undefined : this.agent.sessionId, callScope: child.id };
      }
      child.phase = "resources";
      const resources = fork || child.cwd === this.runtime.cwd ? this.resources :
        await loadAgentResources(child.cwd, this.options.resourceDiscovery ?? "project", true);
      if (child.status !== "running") return;
      child.phase = "agent";
      const instructions = branch && !launcher
        ? (model: Model<Api>) => this.mainInstructions(model, !profile.discovery)
        : (model: Model<Api>) => agentInstructions(profile.role, {
        ...profile, spaces: Object.keys(profile.access).length > 0, images: model.input.includes("image"),
        displayChars: child.runtime!.displayChars, completion: true, resources: resources.prompt,
        sourceRequest: branch || prompt === sourceRequest ? undefined : sourceRequest,
      });
      const stream = child.costOwner?.meter(this.access.stream) ?? this.access.stream;
      const notice = branch?.messages.at(-1);
      const compaction = this.childCompaction(child, message => message === notice || message === mission || child.corrections.some(c => c === message));
      child.agent = createPythonAgent(child.runtime, child.model, stream, { instructions, compaction, begin: this.beginOperation(child.id), getThinkingLevel: () => child.effort, maxModelCalls: this.options.maxModelCalls, modelRetry: this.options.modelRetry, retries: this.retries, modelCallBudget, observe: hooks.observe, completion,
        reminders, teamNotice: () => this.mailbox.notice(child.id), deferFinish: () => this.deferFinish(child.id, modelCallBudget.used, reminders),
        fork: branch });
      this.options.onTrace?.({ type: "agent_configured", agentId: child.id, model: `${child.model.provider}/${child.model.id}`, contextWindow: child.model.contextWindow, ...thinkingPolicy(child.model, child.effort) });
      this.options.onAgent?.(child.agent, child.id, child.runtime);
      for (const message of child.corrections) child.agent.steer(message);
      while (child.status === "running") {
        mission = { role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() };
        const answer = await runPrompt(child.agent, mission, completion);
        if (answer.length > MAX_CELL_CHARS) throw new AgentRunError("Child response too large.");
        child.answer = answer;
        child.result = completion.result;
        if (!child.round || child.status !== "running") break;
        reminders?.clear();
        child.status = "done";
        child.duration = Date.now() - child.started;
        const next = deferred<string | undefined>();
        child.resume = next.resolve;
        child.attempt?.settle(child.status);
        child.round.resolve();
        this.wakeWaits();
        const instruction = await next.promise;
        if (instruction === undefined) break;
        prompt = instruction;
        completion.reset();
      }
      if (this.options.onWorkerClosing && (child.status === "running" || child.status === "done")) {
        try { await this.options.onWorkerClosing(child.agent, child.id, child.runtime); }
        catch { this.options.onTrace?.({ type: "worker_inspection_error", agentId: child.id }); }
      }
      if (child.status === "running") child.status = "done";
    } catch (error) {
      if (child.status !== "cancelled") {
        child.status = "error";
        child.error = error instanceof AgentRunError ? error.message : "Child agent or Python runtime failed.";
        // Le message d’un fournisseur ne va jamais au journal : sa catégorie suffit (child.failure).
        if (!(error instanceof ProviderFailureError) && error instanceof Error) child.cause ??= error;
        if (error instanceof ProviderFailureError) {
          child.failure = error.failure;
          // Le parent décide de la suite : il lui faut savoir que `task.follow_up` n'a plus de Python à reprendre.
          child.error += " The worker's Python runtime has closed. Delegate again to continue.";
        }
      }
    } finally {
      reminders?.clear();
      this.shared.revoke(child.id);
      const descendants = this.directChildren(child.id);
      for (const descendant of descendants) this.cancel(descendant);
      await Promise.all(descendants.map(descendant => descendant.done));
      if (this.options.onTrace && !child.variablesObserved) await this.inspectWorkerVariables(child);
      try {
        try { await child.runtime?.close(); }
        finally { await authorizer?.close(); }
      } catch (error) {
        // Un échec déjà constaté garde son étape et son message : la fermeture relance souvent la même panne.
        if (child.status !== "cancelled" && child.status !== "error") {
          child.status = "error";
          child.error = "Failed to close the child's Python runtime.";
          child.phase = "shutdown";
          if (error instanceof Error) child.cause = error;
        }
      }
      if (fork?.owned) rmSync(fork.base.snapshot.directory, { recursive: true, force: true });
      child.duration = Date.now() - child.started;
      child.attempt?.settle(child.status);
      this.options.onTrace?.({ type: "agent_settled", agentId: child.id, durationMs: child.duration, status: child.status, resultStatus: child.result?.status ?? null,
        ...(child.error ? { error: child.error } : {}), ...(child.failure ? { failure: child.failure } : {}),
        ...(child.status === "error" ? { phase: child.phase, ...(child.cause ? { cause: causeOf(child.cause, child.phase) } : {}) } : {}) });
    }
  }
}
