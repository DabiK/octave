import { BtwInbox } from "./btw-inbox.ts";
import { createBtwFork, type BtwFork } from "./btw.ts";
import type { KernelLauncher } from "./ports/kernel.ts";
import { localKernelRoot } from "./infra/local-kernel.ts";
import { startAuthorizer } from "./infra/python-authorizer.ts";
import { ForkWorkspace } from "./fork-workspace.ts";
import type { Attachment } from "./attachments.ts";
import { UserChannel } from "./user-channel.ts";
import { WidgetBoard } from "./widgets.ts";
import { Reminders } from "./reminders.ts";
import { existsSync, realpathSync, rmSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { readMoved } from "./move/mark.ts";
import { ExecutionStore } from "./execution-store.ts";
import type { Receipt, RequestSource } from "./execution-store.ts";
import { fileURLToPath } from "node:url";
import { choices, resolveBudget, validChoices, type BudgetChoices, type ContextBudget } from "./context-budget.ts";
import { CompactionService } from "./compaction/service.ts";
import { contextParts } from "./context-breakdown.ts";
import type { ContextBreakdown } from "./context-breakdown.ts";
import { COMPACTION_ARCHIVE_MISSING, parseWidgetRearm, PLATFORM, resumeNotice, widgetReport, withoutResumeNotice, type WidgetRearm, type WidgetRow } from "./resume-notice.ts";
import type { CompactionOptions } from "./compaction/service.ts";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, UserMessage } from "@earendil-works/pi-ai";
import { agentInstructions, type AgentRole, type ModelCard } from "./agent-instructions.ts";
import { discoveryEnabled } from "./discovery-config.ts";
import { loadAgentResources } from "./agent-resources.ts";
import type { AgentResources, ResourceDiscovery } from "./agent-resources.ts";
import { AgentRunError, TURN_INTERRUPTED, runPrompt } from "./agent-run.ts";
import { RetryCoordinator } from "./model-retry.ts";
import type { ModelRetryPolicy } from "./model-retry.ts";
import type { ModelAccess } from "./models.ts";
import { DEFAULT_ADVISOR_MODEL, EFFORT_LEVELS, listPrice, REQUESTED_THINKING_LEVEL, thinkingPolicy } from "./models.ts";
import { ADVISOR_OFF, sessionEntries, shareSession } from "./advisor.ts";
import type { AdvisedSession } from "./advisor.ts";
import { PythonRuntime, PythonStartError, MAX_CELL_CHARS } from "./python-runtime.ts";
import { announceStart, inspectPythonNames, MAX_WORKER_VARIABLE_NAMES } from "./python-state.ts";
import type { PythonNames } from "./python-state.ts";
import { configureAdvisor, createPythonAgent } from "./repl-tool.ts";
import type { ReplObserver } from "./repl-tool.ts";
import type { RuntimeEvent, RuntimeHistory } from "./python-runtime.ts";
import { Turn } from "./turn.ts";
import { clearWorkerNotices, holdTurn } from "./turn-end.ts";
import { TaskCompletion } from "./task-result.ts";
import { SharedSpaces } from "./shared-space.ts";
import type { SharedAccess } from "./shared-space.ts";
import { WorkerAttempt } from "./routing/learning.ts";
import type { WorkerRouter, Route } from "./routing/router.ts";
import { DecisionService } from "./decisions.ts";
import type { TaskResult } from "./task-result.ts";
import type { InboxEvent } from "./event-inbox.ts";
import { SessionEvents } from "./session-events.ts";
import { TeamMailbox, teamBrief } from "./team-mailbox.ts";
import { Worker, correctionText } from "./worker.ts";
import type { WorkerPhase } from "./worker.ts";

import { assertSubagentOperation, subagentPolicy } from "./subagents.ts";
import { EXTENSION_NOTICE_PREFIX, type SessionExtension } from "./session-extension.ts";
import { SESSION_ID_PATTERN } from "./session-log.ts";
import { openPlugins, queryPlugin } from "./plugins/agent.ts";
import { pluginGuide, pluginNote, pluginNotice, pluginState, samePlugins } from "./plugins/prompt.ts";
import type { SubagentPolicy } from "./subagents.ts";
import { environmentSecrets } from "./secrets.ts";
import { checkResumeFiles, limitResumeNames, readPreviousArchives, resumeCompaction, resumeDelegation } from "./session-resume.ts";
import type { ResumeBase, ResumeSaveOptions } from "./session-resume.ts";
import { ResumeSaver, type ResumeHost } from "./resume-saver.ts";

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
  /** Échéances durables : le principal d'une session enregistrée. */
  schedules?: boolean;
  /** Façades d'une extension d'hôte. */
  hostFacades?: SessionExtension["facades"];
  report?: boolean;
  sandbox?: "parent" | "child";
  authorize?: boolean;
  filtered?: boolean;
  leafChildren?: boolean;
  compaction?: boolean;
  /** Advisor joignable par cet agent, « provider/id ». */
  advisor?: string;
  /** Cet agent est l'advisor d'un autre. */
  advises?: boolean;
}

function bootstrap(profile: Profile, model: Model<Api>) {
  const { role, identity, access, reminders, widgets, schedules, report, sandbox, authorize, filtered } = profile;
  const principal = role === "main" || role === "solo";
  const flags = {
    reminders, widgets, schedules, report, filtered, authorize, advisor: !!profile.advisor, compaction: profile.compaction, guest: sandbox === "child",
    images: sandbox !== "child" && model.input.includes("image"),
  };
  const options = Object.entries(flags).map(([key, value]) => key + "=" + (value ? "True" : "False")).join(", ");
  return [
    "import sys",
    `sys.path.insert(0, ${JSON.stringify(dirname(taskModule))})`,
    // Les paquets du projet restent importables sans masquer la bibliothèque standard.
    "sys.path.append(__import__('os').getcwd()) if __import__('os').getcwd() not in sys.path else None",
    `task = __import__('harness_task').bind_task('${role}', ${authorize ? "True" : "False"}, ${sandbox === "parent" ? "True" : "False"})`,
    (role === "main" || role === "manager") && !profile.advises && `from harness_advise import advise\n${configureAdvisor(profile.advisor)}`,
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
    // Comme `observe` : une variable de l'agent portant ce nom garde la priorité.
    principal && schedules && "__import__('harness_schedule').schedule.__class__._available = True\nif 'schedule' not in sys.modules['__main__'].__dict__: from harness_schedule import schedule",
    principal && profile.hostFacades && `__import__('${profile.hostFacades.module}')._enable()\n`
      + profile.hostFacades.names.map(name => `if '${name}' not in sys.modules['__main__'].__dict__: from ${profile.hostFacades!.module} import ${name}`).join("\n"),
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
export const LIMITS = { children: 8, concurrent: 10, waitMs: 2_147_483_647, checkpoints: 8, decisions: 8 } as const;

/** Tool result given to a branch for the call that was still running when its base was captured. */
export const FORK_NOTICE = "Fork: This conversation continues in an isolated copy with the same context and a copy of the Python variables. The current cell will not continue running here. Your task follows in the next message. You are a leaf. Ignore the main-only block and earlier notices for the main agent. Delegation, advise, schedule, user, ui and compaction are unavailable. task.request() retrieves your mission and task.finish submits your result. Check shared.permissions for shared spaces and change reminders. team.report is unavailable unless your mission is visible.";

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
function correction(text: unknown): UserMessage {
  return { role: "user", content: correctionText(text), timestamp: Date.now() };
}

/**
 * Cause d’échec pour la trace : nom, code, attente et taille de stderr, cadres de pile (sans la ligne du message).
 * Le message n’est gardé qu’au démarrage (authorize, kernel), où il vient de l’hôte : ensuite, il peut recopier
 * une sortie Python, une donnée de l’agent ou une réponse du fournisseur.
 */
function causeOf(error: Error, phase: WorkerPhase | undefined): Record<string, unknown> {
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

function canDelegate(launcher: KernelLauncher | undefined) {
  return !launcher || launcher.delegation === "same-workspace";
}

export interface SessionOptions {
  /** CLI sessions install a router. Embedded clients can provide their own config or stay offline. */
  routing?: WorkerRouter | (() => WorkerRouter);
  /** Enfants seulement. Aucun repli local. Le lanceur doit autoriser explicitement la délégation. */
  childKernel?: KernelLauncher;
  /** Désactivation explicite pour les comparaisons hors rappels. */
  reminders?: boolean;
  /** TUI can start without credentials so /login is reachable. No inference bypass. */
  allowUnconfiguredModel?: boolean;
  effort?: ModelThinkingLevel;
  /** Modèle interrogé par `advise`, « provider/id » ou « off » ; `DEFAULT_ADVISOR_MODEL` par défaut. */
  advisor?: string;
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
  budget?: BudgetChoices;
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
  /** Horloge des échéances, en millisecondes ; `Date.now` par défaut. */
  now?: () => number;
  /** Extension d'hôte du principal. Elle demande une session enregistrée (`resumeSave`). */
  extension?: SessionExtension;
  /** Profil local explicite du lanceur. Les autorisations sont lues auprès du service à chaque appel. */
  pluginProfile?: string;
}

function sessionBudget(access: ModelAccess, original: Model<Api>, selection: BudgetChoices, options?: CompactionOptions) {
  const policy = options?.percentages;
  const budget = resolveBudget(original, access.contextLimits?.(original), selection, policy, options?.reserveTokens);
  const model = budget.window === original.contextWindow ? original : { ...original, contextWindow: budget.window };
  const percentages = policy && { ...policy, windowChoice: selection.windowChoice, compactAt: selection.compactAt, compactTarget: selection.compactTarget, inputLimit: budget.limit };
  return { original, model, budget, selection, percentages };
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
  readonly user = new UserChannel(() => this.turn.events.wake());
  private readonly profile: Profile;

  private readonly plugins?: { profile: string; session: string };
  private pluginTurn?: { controller: AbortController; cells: Set<string> };
  /** Plugins nommés dans la consigne, figés entre deux compactions, et derniers annoncés à l'agent. */
  private pluginPrompt?: { ids?: readonly string[] };
  private pluginsOn?: readonly string[];
  /** Ce que la conversation ne dit pas encore des plugins, redit à chaque appel du modèle. */
  private pluginNotice?: string;
  private discoveryShadowed = false;
  private mainInstructions = (model: Model<Api>, shadowed = this.discoveryShadowed) => agentInstructions(this.profile.role, {
    ...this.profile, discovery: this.profile.discovery && !shadowed, displayChars: this.runtime.displayChars, completion: true,
    objective: this.compaction?.options.objective, resources: this.resources.prompt,
    extension: this.options.extension?.instructions() ?? (this.plugins ? pluginGuide(this.pluginPrompt?.ids, this.user.mode === "interactive") : undefined),
    coordinates: this.options.extension?.coordinates, schedules: this.events?.connected, widgetMode: this.widgets?.mode, user: this.user.mode, images: model.input.includes("image"),
    ...this.modelCards(model, this.mainAdvisor()),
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
  private contextPlan: ReturnType<typeof sessionBudget>;
  get budget(): ContextBudget { return this.contextPlan.budget; }
  previewBudget(model: Model<Api>, defaults: BudgetChoices): ContextBudget {
    return resolveBudget(model, this.access.contextLimits?.(model), defaults, this.options.compaction?.percentages ?? {});
  }
  private effort: ModelThinkingLevel;
  private advisorChoice: string;
  get advisor() { return this.advisorChoice; }
  private workspaceQueue = Promise.resolve();
  private turn: Turn;
  private preparing?: AbortController;
  private get active() { return !!this.preparing || this.turn.active; }
  // « main » et « principal » désignent le principal (/agent, roster) : un nom par défaut ne les prend jamais.
  private readonly workerNames = new Set<string>(["main", "principal"]);
  private readonly checkpoints = new Map<string, ForkBase>();
  private readonly shared: SharedSpaces;
  private readonly decisions: DecisionService;
  readonly btwInbox = new BtwInbox(() => this.turn.events.wake());
  private readonly btwForks = new Set<BtwFork>();
  private sequence = 0;
  private readonly retries: RetryCoordinator;
  private stopped = false;
  private closing?: Promise<void>;
  /** Points de reprise et reçus d'opérations, absents d'une session sans sauvegarde. */
  private saver?: ResumeSaver;
  private store?: ExecutionStore;
  private sessionEvents?: SessionEvents;
  /** Échéances et boîte d'événements de la lignée, absentes d'une session sans sauvegarde. */
  get events(): SessionEvents | undefined { return this.sessionEvents; }
  get lastSave() { return this.saver?.last; }
  private resumeNotice?: string;
  private readonly options: SessionOptions;
  get result(): TaskResult | undefined { return this.turn.completion.result; }
  get closed(): boolean { return this.stopped || !this.runtime.usable; }

  private constructor(runtime: PythonRuntime, access: ModelAccess, plan: ReturnType<typeof sessionBudget>, options: SessionOptions, resources: AgentResources,
    mailbox: TeamMailbox, observe?: ReplObserver, compaction?: CompactionService) {
    this.contextPlan = plan;
    const { model } = plan;
    this.options = options;
    this.widgets = options.widgets === true ? new WidgetBoard(event => options.onTrace?.({ agentId: "main", ...event }), () => this.turn.events.wake()) : undefined;
    // Sans Python, le modèle n'a plus rien à faire : chaque appel de plus serait payé puis perdu.
    void runtime.exited.then(() => { this.agent.abort(); this.turn.events.wake(); });
    this.shared = new SharedSpaces(options.onTrace && (event => options.onTrace?.(event)));
    this.decisions = new DecisionService(access, LIMITS.decisions, event => {
      if (event.type === "decision_finished") {
        this.turn.workers.get(String(event.agentId))?.assignment.costOwner?.add((event.usage as { cost: { total: number } } | undefined)?.cost.total);
      }
      options.onTrace?.(event);
    });
    this.turn = new Turn(mailbox, this.remindersFor("main"));
    this.resources = resources;
    this.subagents = subagentPolicy(options.subagents);
    const { pluginProfile, resumeSave } = options;
    if (!options.extension && pluginProfile && isAbsolute(pluginProfile) && resumeSave && SESSION_ID_PATTERN.test(resumeSave.sessionId)
      && process.env.HARNESS_NETWORK_MODE === undefined) this.plugins = { profile: pluginProfile, session: resumeSave.sessionId };
    this.profile = {
      ...(this.plugins ? { hostFacades: { module: "harness_plugins", names: ["plugins"] } } : {}),
      discovery: options.discovery ?? discoveryEnabled(),
      role: this.subagents === "enabled" ? "main" : "solo", identity: "main", access: this.shared.permissions("main"),
      reminders: !!this.turn.reminders, widgets: !!this.widgets, compaction: !!compaction, sandbox: options.childKernel ? "parent" : undefined,
      authorize: !!options.childKernel?.startAuthorized, leafChildren: options.maxDepth === 1 || !canDelegate(options.childKernel),
    };
    this.compaction = compaction;
    this.runtime = runtime;
    this.access = access;
    this.retries = new RetryCoordinator(provider => access.credentialVersion?.(provider));
    this.model = model;
    this.effort = options.effort ?? options.resume?.transcript.effort ?? REQUESTED_THINKING_LEVEL;
    this.advisorChoice = options.advisor ?? options.resume?.transcript.advisor ?? DEFAULT_ADVISOR_MODEL;
    this.profile.advisor = this.mainAdvisor();
    const transcript = options.resume?.transcript;
    const session = this;
    this.agent = createPythonAgent(runtime, model, access.stream, {
      getThinkingLevel: () => this.effort, subagents: this.subagents, maxModelCalls: options.maxModelCalls,
      modelRetry: options.modelRetry, retries: this.retries, observe, compaction, instructions: this.mainInstructions,
      get modelCallBudget() { return session.turn.budget; },
      get completion() { return session.turn.completion; },
      get reminders() { return session.turn.reminders; },
      standing: () => session.pluginNotice,
      discovery: this.profile.discovery, begin: this.beginOperation("main"),
      ...(this.subagents === "enabled" ? { advisor: () => this.mainAdvisor() } : {}),
      afterBatch: async () => {
        if (this.saver && this.turn.checkpointDue(options.resumeSave?.checkpointEvery ?? 1)) await this.saver.checkpoint();
      },
      ...(transcript ? { resume: { messages: transcript.messages, sessionId: transcript.providerSessionId } } : {}),
      btwInbox: this.btwInbox,
      get events() { return session.events; },
      user: this.user, widgets: this.widgets, teamNotice: () => this.turn.mailbox.notice("main"),
      holdTurn: signal => holdTurn(this.turn, this, signal, this.saver && (() => this.saver!.checkpoint())),
      deferFinish: () => this.deferFinish("main", this.turn.budget.used, this.turn.reminders),
    });
    if (transcript) this.agent.subscribe(event => {
      if (event.type === "message_end" && event.message.role === "assistant" && ["stop", "toolUse"].includes(event.message.stopReason)) {
        this.resumeNotice = undefined;
      }
    });
    this.agent.subscribe(event => {
      if (event.type !== "message_update" && event.type !== "message_end" || event.message.role !== "assistant" || !this.events?.unanswered) return;
      const { content, stopReason } = event.message;
      // Une réflexion seule n'a rien produit. Elle compte si la réponse s'achève sur elle.
      if (content.some(block => block.type === "toolCall" || block.type === "text" && block.text)
        || event.type === "message_end" && stopReason !== "error" && stopReason !== "aborted") this.events.answered();
    });
    if (this.plugins || options.extension?.plugins) this.agent.subscribe(event => event.type === "tool_execution_end" ? this.watchPlugins() : undefined);
    options.onAgent?.(this.agent, "main", runtime);
  }

  static async start(access: ModelAccess, selector: string, signal?: AbortSignal, options: SessionOptions = {}): Promise<AgentSession> {
    if (options.maxDepth !== undefined && ![1, 2].includes(options.maxDepth)) throw new AgentRunError("maxDepth must be 1 or 2.");
    if (options.subagents !== undefined) subagentPolicy(options.subagents);
    const { extension } = options;
    if (extension && !options.resumeSave) throw new AgentRunError("A session extension requires a saved session.");
    options = { ...options, ...resumeDelegation(options.resume?.transcript, options.subagents, options.maxDepth) };
    if (options.resume) resumeCompaction(options.resume.transcript, options.compaction ? "on" : "off");
    const mailbox = new TeamMailbox(options.teamReminderEvery, options.onTrace && (event => options.onTrace?.(event)));
    // Résolution et accès configuré contrôlés avant tout kernel.
    const original = access.resolve(selector, { requireAuth: !options.allowUnconfiguredModel });
    const selection = choices(options.resume?.transcript.budget ?? options.budget ?? options.compaction?.percentages ?? {});
    if (selection.windowChoice || options.compaction?.percentages) await access.prepareContext?.(original.provider, signal);
    const plan = sessionBudget(access, original, selection, options.compaction), { model } = plan;
    if (options.effort !== undefined && !EFFORT_LEVELS.includes(options.effort)) throw new AgentRunError("Invalid effort level.");
    signal?.throwIfAborted();
    let session: AgentSession | undefined;
    if (options.compaction?.contextWindow !== undefined && options.compaction.contextWindow > model.contextWindow) throw new AgentRunError("The compaction window exceeds the model's context window.");
    if (!options.resume && (options.compaction?.percentages?.windowCap ?? 0) > (plan.budget.maxWindow ?? original.contextWindow)) {
      throw new AgentRunError("OCTAVE_CONTEXT_WINDOW cannot exceed the model's context window.");
    }
    const previous = options.compaction && options.resume ? readPreviousArchives(options.resume) : undefined;
    const compaction = options.compaction ? new CompactionService({ ...options.compaction, percentages: plan.percentages, contextWindow: options.compaction.contextWindow ?? model.contextWindow },
      [...environmentSecrets(process.env), ...(options.secrets ?? [])],
      checkpointSignal => inspectPythonNames(session!.runtime, checkpointSignal, { internal: Boolean(options.compaction?.percentages) }),
      options.onTrace || extension || options.pluginProfile ? event => {
        if (event.type === "compaction_finished") {
          extension?.refresh();
          if (session?.pluginPrompt) session.pluginPrompt = { ids: session.pluginsOn };
        }
        options.onTrace?.({ ...event, agentId: "main" });
      } : undefined,
      () => session?.agent.state.messages ?? [], previous?.archives) : undefined;
    let creation: Parameters<ReplObserver>[0] | undefined;
    const hooks = traceHooks(compaction || options.resume && options.onTrace ? { ...options, onTrace(event) {
      if (options.resume && !session && event.type === "agent_created") { creation = event; return; }
      compaction?.observe(event);
      options.onTrace?.(event);
    } } : options, "main");
    const resumeStarted = options.resume ? performance.now() : 0;
    // Charger Pi prend plus longtemps que démarrer Python : les deux avancent ensemble.
    const loading = loadAgentResources(options.cwd ?? localKernelRoot, options.resourceDiscovery ?? "project", options.subagents === "enabled");
    loading.catch(() => { /* Attendu après le démarrage de Python, qui sera alors fermé. */ });
    const runtime = await PythonRuntime.start(hooks.onEvent, (data, requestSignal, cell, origin) => session!.handle(data, requestSignal, undefined, cell, origin), options.cwd, extension || options.pluginProfile ? event => {
      if (event.type === "cell_start") {
        extension?.cell?.(event.cellId);
        session?.pluginTurn?.cells.add(event.cellId);
      }
      hooks.observe?.(event);
    } : hooks.observe, {
      displayChars: options.replDisplayChars,
      ...(options.resumeSave ? { sessionId: options.resumeSave.sessionId } : {}),
    });
    try {
      const resources = await loading;
      signal?.throwIfAborted();
      session = new AgentSession(runtime, access, plan, options, resources, mailbox, hooks.observe, compaction);
      if (options.resumeSave) {
        const opened = session, store = session.store = await ExecutionStore.open(options.resumeSave.directory);
        // Le lanceur a pu tester la marque avant qu’un déplacement ne prenne le verrou.
        if (options.resume && readMoved(store.root, true)?.transfer) throw new AgentRunError("This session has moved. Open it at its destination instead.");
        session.sessionEvents = new SessionEvents(store, { now: options.now, trace: options.onTrace, onDeliverable: () => opened.turn.events.wake(), withdrawn: event => extension?.withdrawn?.(event) ?? false });
        session.profile.schedules = true;
        extension?.start({ root: store.root, sessionId: options.resumeSave.sessionId, resumed: options.resume !== undefined });
        if (extension) session.profile.hostFacades = extension.facades;
        session.saver = new ResumeSaver({ ...options.resumeSave, widgetDelayMs: options.widgetSaveDelayMs, widgetMaxWaitMs: options.widgetSaveMaxWaitMs, widgetSpacingMs: options.widgetSaveSpacingMs },
          opened.resumeHost(store, options.resumeSave.sessionId), runtime, session.widgets, options.resume);
      }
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
        const pending = options.resume.pending;
        if (pending && transcript.requestKey !== pending.key) {
          session.agent.state.messages.push({ role: "user", timestamp: pending.source ? 0 : Date.parse(pending.acceptedAt), content: pending.prompt });
        }
        const ignored = widgetRestore?.ignored ?? 0;
        const listed = session.widgets?.handle({ type: "ui.list" }, new AbortController().signal) as WidgetRow[] | undefined;
        const report = widgetReport(listed, options.resume.widgets, ignored, widgetRearm, widgetRearmFailed);
        session.resumeNotice = resumeNotice(options.resume, restored, Boolean(previous?.unavailable), report.notice, session.place);
        options.onTrace?.({ type: "session_resumed", from: transcript.sessionId, lineageId: session.store?.lineageId, messages: transcript.messages.length, turns: transcript.turns,
          restored: count, failed, python: transcript.python,
          widgets: listed?.length ?? 0, widgetHandlers: report.handlers, widgetsLost: ignored, widgetHandlersLost: report.handlersLost,
          ms: Math.round(performance.now() - resumeStarted), lastUser: pending && !pending.source ? pending.prompt : lastMessageText(transcript.messages, "user"),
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

  /**
   * Pendant de `restorePython`, pour un point de reprise. Trop longue, la copie est interrompue. Si une tâche de fond retient
   * encore Python au bout du délai, l'interrompre le ferait tuer : l'hôte renonce, et la copie s'annule quand vient son tour.
   */
  private async copyPython(directory: string, timeoutMs: number): Promise<void> {
    const team = this.subagents === "enabled" ? "True" : "False", compaction = this.compaction ? "True" : "False", path = JSON.stringify(directory);
    const stop = new AbortController();
    let started = false;
    const cell = await this.runtime.execute(`${forkImport}\ntry:\n    if _harness_fork.os.path.isdir(${path}):\n        ${announceStart}\n        _harness_fork.snapshot_for_resume(${path}, ${team}, ${compaction})\nfinally:\n    del _harness_fork`,
      stop.signal, { ...resumeCell, yieldMs: timeoutMs, onDisplay() { started = true; } });
    if (cell.status === "running") {
      if (started) stop.abort();
      throw new Error(started ? "Python state took too long to copy." : "Python is held by a background task.");
    }
    if (cell.status !== "ok") throw new Error("Failed to copy Python state.");
  }

  private resumeHost(store: ExecutionStore, sessionId: string): ResumeHost {
    const session = this;
    return {
      get active() { return session.active; },
      get stopped() { return session.stopped; },
      get requestKey() { return session.turn.receipt?.key; },
      settings: () => this.settings(sessionId),
      messages: () => {
        const source = this.agent.state.messages;
        return (this.compaction?.resumeMessages(source) ?? source)
          .filter(m => m.role !== "assistant" || (m.stopReason !== "error" && m.stopReason !== "aborted"));
      },
      copyPython: (directory, timeoutMs) => this.copyPython(directory, timeoutMs),
      published: generation => {
        const { receipt } = this.turn;
        if (receipt) store.save(Object.assign(receipt, { generation }));
      },
      trace: event => this.options.onTrace?.(event),
    };
  }

  private get place() { return { cwd: this.runtime.cwd, platform: PLATFORM }; }

  private settings(sessionId: string) {
    return { schemaVersion: 1 as const, sessionId, providerSessionId: this.agent.sessionId!,
      model: `${this.model.provider}/${this.model.id}`, effort: this.effort, advisor: this.advisor, subagents: this.subagents,
      budget: this.contextPlan.selection, maxDepth: this.options.maxDepth ?? 2, compaction: this.compaction ? "on" as const : "off" as const,
      // Tant que l'avis de reprise attend une réponse, l'agent en est resté au dossier précédent.
      place: this.resumeNotice ? this.options.resume?.transcript.place : this.place };
  }

  admit(id: string, prompt: string, lookupOnly = false, source?: RequestSource, bundleId?: string) {
    if (!this.options.resumeSave || !this.store || !this.saver) return;
    try {
      return this.store.admit(id, prompt, this.settings(this.options.resumeSave.sessionId), this.saver.turns + 1, this.options.resume, lookupOnly, source, bundleId);
    } catch (error) {
      if (error instanceof AgentRunError) throw error;
      throw new AgentRunError("Could not save the request. Check disk space and permissions.");
    }
  }

  private beginOperation(agent: string) {
    return (call: string, code: string) => {
      if (!this.turn.receipt || !this.store) return;
      try {
        const done = this.store.begin(this.turn.receipt, agent, call, code);
        return (cell: string, failed: boolean) => {
          try { done(cell, failed); }
          catch { throw new AgentRunError("The cell ran, but its receipt is unavailable. Check its effects before retrying."); }
        };
      } catch { throw new AgentRunError("Cell rejected before execution. The recovery log is unavailable."); }
    };
  }

  async waitForResumeSave(): Promise<void> { await this.saver?.pending; }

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
  configure(settings: BudgetChoices & { model?: string; effort?: string; advisor?: string }): void {
    if (this.active || this.agent.state.isStreaming || this.runtime.activeCellId || [...this.turn.workers.values()].some(child => child.status === "running")) {
      throw new AgentRunError("Wait for the current work to finish before changing the model, effort level, advisor or compaction threshold.");
    }
    if (this.stopped || !this.runtime.usable) throw new AgentRunError("Session closed.");
    if (settings.effort !== undefined && !EFFORT_LEVELS.includes(settings.effort as ModelThinkingLevel)) throw new AgentRunError(`Invalid effort level. Choose one of ${EFFORT_LEVELS.join(", ")}.`);
    const { compactAt, compactTarget, windowChoice } = settings;
    if (!validChoices(settings)) throw new AgentRunError("Invalid context window or compaction threshold.");
    if ((compactAt !== undefined || compactTarget !== undefined) && !this.compaction?.thresholds.adjustable)
      throw new AgentRunError("Compaction is disabled for this session. There is no threshold to adjust.");
    const original = settings.model ? this.access.resolve(settings.model) : this.contextPlan.original;
    const previous = this.contextPlan.selection;
    const selection = choices({ ...previous, ...(compactAt !== undefined || compactTarget !== undefined ? { compactAt, compactTarget } : {}),
      windowChoice: windowChoice ?? previous.windowChoice });
    const advisor = settings.advisor === undefined ? this.advisor : this.resolveAdvisor(settings.advisor);
    const plan = sessionBudget(this.access, original, selection, this.options.compaction), { model } = plan;
    this.applyPlan(plan);
    const effort = settings.effort as ModelThinkingLevel ?? this.effort;
    const changed = model.provider !== this.model.provider || model.id !== this.model.id || effort !== this.effort || advisor !== this.advisor;
    this.effort = effort;
    this.advisorChoice = advisor;
    this.useModel(model);
    if (changed || windowChoice !== undefined || compactTarget !== undefined || compactAt !== undefined) this.saver?.settingsChanged();
    if (settings.model || settings.effort) this.options.extension?.configured({ ...(settings.model ? { model: `${model.provider}/${model.id}` } : {}), ...(settings.effort ? { effort } : {}) });
  }

  private applyPlan(plan: ReturnType<typeof sessionBudget>): void {
    try { this.compaction?.configureModel(plan.model.contextWindow, plan.percentages); }
    catch (error) { throw new AgentRunError((error as Error).message); }
    this.contextPlan = plan;
  }

  /** Le catalogue ou la connexion peut changer entre deux tours, sans changement de nom. */
  refreshBudgetIfIdle(): void {
    if (!this.active && !this.stopped && !this.agent.state.isStreaming) this.refreshBudget(this.contextPlan.original);
  }

  private refreshBudget(original: Model<Api>): void {
    const plan = sessionBudget(this.access, original, this.contextPlan.selection, this.options.compaction);
    const changed = original !== this.contextPlan.original || plan.model.contextWindow !== this.model.contextWindow
      || plan.budget.limit !== this.budget.limit || plan.budget.maxWindow !== this.budget.maxWindow;
    this.applyPlan(plan);
    if (changed) this.useModel(plan.model);
  }

  private useModel(model: Model<Api>): void {
    const resized = this.model.contextWindow !== model.contextWindow;
    this.model = model;
    this.agent.state.model = model;
    this.agent.state.thinkingLevel = this.thinking.effectiveThinkingLevel;
    if (resized && this.compaction) {
      const { tokens, window, percent, source } = this.context();
      this.options.onTrace?.({ type: "context_gauge", agentId: "main", tokens, window, percent, source });
    }
    this.options.onTrace?.({ type: "agent_configured", agentId: "main", model: `${model.provider}/${model.id}`, contextWindow: model.contextWindow, advisor: this.advisor, ...this.thinking });
  }

  private resolveAdvisor(selector: unknown): string {
    if (typeof selector !== "string" || !selector.trim()) throw new AgentRunError("advisor must be a provider/model selector or 'off'.");
    if (selector.trim() === ADVISOR_OFF) return ADVISOR_OFF;
    const model = this.access.resolve(selector.trim());
    return `${model.provider}/${model.id}`;
  }

  private mainAdvisor(): string | undefined { return this.subagents === "enabled" ? this.reachableAdvisor(this.advisor) : undefined; }

  /** Advisor à annoncer dans la consigne : aucun s'il est coupé ou si son modèle n'a pas d'accès. */
  private reachableAdvisor(selector: string): string | undefined {
    try { return this.resolveAdvisor(selector) === ADVISOR_OFF ? undefined : selector; } catch { return undefined; }
  }

  /** Ce que la consigne dit du modèle d'un agent et de son advisor. */
  private modelCards(model: Model<Api>, advisor: string | undefined): { model: ModelCard; advisor: ModelCard | undefined } {
    const card = (item: Model<Api>): ModelCard => ({ selector: `${item.provider}/${item.id}`, name: item.name, price: listPrice(item) });
    return { model: card(model), advisor: advisor === undefined ? undefined : card(this.access.resolve(advisor, { requireAuth: false })) };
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
  async runTurn(prompt: string, signal?: AbortSignal, admitted?: Receipt, source?: "btw" | { event: InboxEvent }, attachments?: Attachment[]): Promise<string> {
    const event = typeof source === "object" ? source.event : undefined;
    let pluginNote: string | undefined;
    try {
      if (this.active) throw new AgentRunError("A request is already running.");
      if (this.saver?.pending) {
        const preparing = this.preparing = new AbortController();
        try {
          await this.saver.pending;
          if (preparing.signal.aborted) throw new AgentRunError(TURN_INTERRUPTED);
        } finally { this.preparing = undefined; }
      }
      if (this.stopped) throw new AgentRunError("Session closed.");
      if (!this.runtime.usable) {
        await this.close();
        throw new AgentRunError("Python is unavailable. The conversation has ended.");
      }
      signal?.throwIfAborted();
      const model = this.access.resolve(`${this.model.provider}/${this.model.id}`);
      if (this.access.prepareContext && (this.contextPlan.selection.windowChoice || this.options.compaction?.percentages)) {
        const preparing = this.preparing = new AbortController();
        try {
          const stop = signal ? AbortSignal.any([signal, preparing.signal]) : preparing.signal;
          await this.access.prepareContext(model.provider, stop);
          stop.throwIfAborted();
          if (this.stopped) throw new AgentRunError("Session closed.");
        } catch (error) {
          if (preparing.signal.aborted) throw new AgentRunError(TURN_INTERRUPTED);
          throw error;
        } finally { this.preparing = undefined; }
      }
      this.refreshBudget(model);
      this.pluginNotice = undefined;
      // La consigne ne doit plus bouger ensuite, même si ce premier tour ne peut pas utiliser les plugins.
      if (this.plugins && source) this.pluginPrompt ??= {};
      if (this.plugins && !source) {
        const preparing = this.preparing = new AbortController();
        try {
          pluginNote = await this.pluginNote(signal ? AbortSignal.any([signal, preparing.signal]) : preparing.signal);
          signal?.throwIfAborted();
          if (preparing.signal.aborted) throw new AgentRunError(TURN_INTERRUPTED);
          if (this.stopped) throw new AgentRunError("Session closed.");
        } finally { this.preparing = undefined; }
      }
      if (event && !this.events?.waiting(event.id)) throw new AgentRunError("This event is no longer pending.");
      // L'identifiant vient de l'événement et du rang de l'essai : même après une coupure, un essai n'ouvre qu'un tour. Admis d'abord, retiré de la boîte à la première réponse.
      const admission = admitted ? { row: admitted, duplicate: false } : this.admit(event ? this.events!.requestId(event.id) : randomUUID(), prompt, false, event ? "event" : source as "btw" | undefined);
      if (event && admission?.duplicate) throw new AgentRunError("This event has already opened a turn.");
      const receipt = admission?.row;
      if (this.turn.closed) this.turn = new Turn(new TeamMailbox(this.options.teamReminderEvery, this.options.onTrace), this.remindersFor("main"));
      this.turn.begin(prompt, receipt);
      this.events?.begin(event, receipt);
    } catch (error) {
      if (event && this.events?.defer(event.id)) this.options.extension?.deferred?.(event);
      // Rien n'a commencé : le noter évite une « issue inconnue » si la demande est renvoyée ou la session reprise.
      const reason = error instanceof AgentRunError ? error.message : "Turn interrupted or failed.";
      if (admitted) try { this.store?.save(Object.assign(admitted, { result: { ok: false, reason }, unanswered: true })); } catch { /* La demande garde une issue inconnue. */ }
      this.saver?.schedule();
      throw error;
    }
    const { turn, saver } = this, { extension } = this.options, note = extension?.open({ prompt, ...(source ? { source: event ?? "btw" } : {}) }) ?? pluginNote;
    const typed = [...(note ? [{ type: "text" as const, text: note }] : []), { type: "text" as const, text: prompt }];
    saver?.beginTurn();
    const started = Date.now();
    const abort = () => this.abort();
    const { messages } = this.agent.state, before = messages.length;
    let withdrawn: typeof messages = [];
    let done = false, reply: string | undefined;
    try {
      signal?.addEventListener("abort", abort, { once: true });
      // Pi libère le streaming à la fin du prompt. Ses transports filtrent
      // les réponses assistant en erreur ou interrompues à la conversion fournisseur.
      let answer: string;
      // Les messages synthétiques de l'hôte portent la date 0, y compris au premier tour après reprise.
      const user: UserMessage | undefined = this.resumeNotice || source || note ? {
        role: "user", timestamp: source ? 0 : Date.now(),
        content: this.resumeNotice ? [{ type: "text", text: this.resumeNotice + "\n\n" }, ...typed] : note ? typed : prompt,
      } : undefined;
      try {
        if (attachments && this.model.input.includes("image")) await this.runtime.images.prepareUser(attachments);
        signal?.throwIfAborted();
        if (this.closed || turn.interrupted) throw new AgentRunError(TURN_INTERRUPTED);
        if (this.plugins && !source) this.pluginTurn = { controller: new AbortController(), cells: new Set() };
        answer = await runPrompt(this.agent, user ?? prompt, turn.completion);
      }
      finally {
        this.runtime.images.clearUser();
        this.user.clear();
        this.agent.clearSteeringQueue();
        // Tant qu'aucune réponse n'a abouti, l'avis sera rattaché à la prochaine tentative.
        if (user && this.resumeNotice) user.content = typed;
        this.endPluginTurn();
        extension?.endCells?.();
        this.runtime.endTurn();
        turn.settle();
        for (const child of turn.workers.values()) this.cancel(child);
        const children = await Promise.allSettled([...turn.workers.values()].map(child => child.done));
        await this.disposeWorkspaces();
        turn.releaseTeam();
        clearWorkerNotices(this.runtime.processNotices);
        const failed = children.find(child => child.status === "rejected");
        if (failed) throw failed.reason;
      }
      signal?.throwIfAborted();
      if (this.closed || turn.interrupted) throw new AgentRunError("Execution interrupted.");
      if (turn.receipt) turn.receipt.result = { ok: true, text: answer, ...(this.result ? { task: this.result } : {}) };
      done = true;
      return reply = answer;
    } catch (error) {
      if (turn.receipt) turn.receipt.result = { ok: false, reason: error instanceof AgentRunError ? error.message : "Turn interrupted or failed." };
      if (turn.receipt && this.events?.unanswered && !turn.interrupted) turn.receipt.unanswered = true;
      const received = this.events?.received();
      if (received) this.agent.state.messages.push({ role: "user", timestamp: 0, content: received });
      const pythonLost = !this.stopped && !this.runtime.usable;
      if (this.closed && !saver) await this.close();
      if (pythonLost) throw new AgentRunError("Python is unavailable. The conversation has ended.");
      if (turn.interrupted && !this.stopped) throw new AgentRunError(TURN_INTERRUPTED);
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.btwInbox.endTurn();
      try {
        if (!this.compaction && this.options.onTrace && this.options.budget) {
          const { tokens, window, percent, source } = this.context();
          this.options.onTrace({ type: "context_gauge", agentId: "main", tokens, window, percent, source });
        }
        if (turn.interrupted) this.options.onTrace?.({ type: "turn_interrupted", agentId: "main", reason: "Interruption requested." });
        this.options.onTrace?.({ type: "turn_settled", agentId: "main", durationMs: Date.now() - started, resultStatus: this.result?.status ?? null,
          reusable: !this.closed });
      } finally {
        if (saver) {
          ++saver.turns;
          // Le résultat est consultable même si la publication du snapshot échoue.
          try {
            if (turn.receipt) this.store!.save(turn.receipt);
            // Rien n'a eu lieu : la demande quitte le transcript, le prochain essai la remettra.
            if (turn.receipt?.unanswered) withdrawn = messages.splice(before);
          } catch {
            // La publication réessaie de lier le reçu à sa génération. Sans preuve enregistrée ici, pas d'autre essai.
            if (turn.receipt) turn.receipt.unanswered = undefined;
          }
          await saver.saveTurn();
          // Arrêté pendant cette sauvegarde, il n'y aura pas d'autre essai : la conversation garde la demande.
          if (turn.interrupted) messages.push(...withdrawn);
          saver.endTurn();
          if (this.closed) void this.close().catch(() => { /* close() garde la promesse de fermeture. */ });
        }
        extension?.settle(turn.interrupted ? "interrupted" : done ? "done" : withdrawn.length ? "withdrawn" : "failed", reply, this.events?.outside ?? []);
        this.events?.end(turn.interrupted ? "interrupted" : done ? "done" : "failed");
        turn.close();
        saver?.schedule();
      }
    }
  }

  background(agentId: string, cellId: string): boolean {
    if (!this.turn.accepting || this.turn.interrupted) return false;
    const runtime = agentId === "main" ? this.runtime : this.turn.workers.get(agentId)?.runtime;
    return runtime?.background(cellId) ?? false;
  }

  steer(text: string): void {
    if (this.turn.request === undefined || !this.turn.accepting || !this.agent.state.isStreaming || this.turn.completion.result || this.turn.interrupted) {
      throw new AgentRunError("No active turn to steer. Send a new message.");
    }
    this.agent.steer(correction(text));
    this.turn.correct(text);
    this.options.extension?.corrected(text);
    this.runtime.correctWait();
  }

  /** Arrête le tour actif en conservant le kernel principal et l'historique. */
  interrupt(): void {
    if (this.preparing) { this.preparing.abort(); return; }
    if (!this.active || this.stopped || this.turn.interrupted) return;
    this.turn.interrupted = true;
    this.stopTurn();
  }

  abort(): void {
    this.stopped = true;
    this.events?.close();
    this.stopTurn();
  }

  /** La consigne donne les plugins ouverts au premier appel. Ensuite elle ne bouge plus, pour garder le cache du fournisseur : une note jointe à la demande donne la nouvelle liste. */
  private async pluginNote(signal: AbortSignal): Promise<string | undefined> {
    const ids = await openPlugins(this.plugins!.profile, this.plugins!.session, signal).catch(() => undefined);
    this.pluginPrompt ??= { ids };
    if (!ids) return;
    this.pluginsOn = ids;
    return this.pluginsWritten(ids) ? undefined : pluginNote(ids);
  }

  /** La conversation dit-elle déjà cette liste ? Sa dernière note fait foi, sinon la consigne. */
  private pluginsWritten(ids: readonly string[]): boolean {
    const { messages } = this.agent.state, last = (this.compaction?.projection(messages).messages ?? messages)
      .flatMap(message => message.role === "user" && Array.isArray(message.content) ? message.content : [])
      .findLast(part => part.type === "text" && part.text.startsWith(EXTENSION_NOTICE_PREFIX));
    return last?.type === "text" ? last.text === pluginNote(ids) : samePlugins(this.pluginPrompt?.ids ?? [], ids);
  }

  /** Un plugin allumé ou éteint pendant le travail : l'agent l'apprend à l'appel suivant, sans jamais attendre longtemps le service. */
  private async watchPlugins(): Promise<void> {
    const { plugins, pluginTurn } = this, { extension } = this.options;
    if (extension?.plugins) { const line = extension.plugins(); this.pluginNotice = line && pluginNotice(line); }
    if (!plugins || !pluginTurn) return;
    const ids = await openPlugins(plugins.profile, plugins.session, pluginTurn.controller.signal, 300).catch(() => undefined);
    // Sans réponse, la dernière liste connue reste annoncée.
    if (!ids || this.pluginTurn !== pluginTurn) return;
    this.pluginsOn = ids;
    this.pluginNotice = this.pluginsWritten(ids) ? undefined : pluginNotice(pluginState(ids));
  }

  private endPluginTurn(): void {
    this.pluginTurn?.controller.abort();
    this.pluginTurn = undefined;
  }

  private stopTurn(): void {
    this.endPluginTurn();
    this.options.extension?.endCells?.();
    this.turn.stop();
    this.user.clear();
    this.agent.abort();
    for (const child of this.turn.workers.values()) this.cancel(child);
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown().finally(() => { this.options.extension?.close(); this.store?.close(); });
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
    await this.saver?.close();
    const cleanup = await Promise.allSettled([this.runtime.close(), ...Array.from(this.btwForks, fork => fork.close()), ...Array.from(this.turn.workers.values(), child => child.done)]);
    await this.disposeWorkspaces();
    for (const base of this.checkpoints.values()) rmSync(base.snapshot.directory, { recursive: true, force: true });
    this.checkpoints.clear();
    this.shared.close();
    if (!this.turn.active) this.turn.close();
    this.widgets?.close();
    await this.agent.waitForIdle();
    if (cleanup.some(result => result.status === "rejected")) throw new AgentRunError("Session cleanup failed.");
  }

  private cancel(child: Worker): void {
    if (!child.cancel()) return;
    child.launch?.abort();
    this.shared.revoke(child.id);
    child.agent?.abort();
    // Le finally de l'enfant attend aussi cette fermeture idempotente.
    if (child.runtime) {
      this.traceWorkerVariables(child);
      void child.runtime.close().catch(() => {});
    }
  }

  private traceWorkerVariables(child: Worker, snapshot?: PythonNames): void {
    if (!this.options.onTrace || child.variablesObserved) return;
    child.variablesObserved = true;
    try { this.options.onTrace({ type: "worker_variables", agentId: child.id, ...(snapshot
      ? { names: snapshot.names, count: snapshot.names.length + snapshot.omitted, truncated: snapshot.omitted > 0 }
      : { unavailable: true }) }); }
    catch { /* L'observation ne doit pas retarder la fermeture du kernel. */ }
  }

  private async inspectWorkerVariables(child: Worker): Promise<void> {
    let snapshot: PythonNames | undefined;
    if (child.runtime && child.status !== "cancelled") {
      try { snapshot = await inspectPythonNames(child.runtime, undefined, { limit: MAX_WORKER_VARIABLE_NAMES, internal: true, waitMs: 2_000 }); }
      catch { /* Le kernel peut être occupé ou indisponible. */ }
    }
    this.traceWorkerVariables(child, snapshot);
  }

  /** Branches isolées encore ouvertes : workers dont la copie Git n'a été ni intégrée ni abandonnée. */
  branches() {
    return [...this.turn.workers.values()].filter(child => child.workspace).map(child => ({ id: child.id, name: child.name, running: child.status === "running",
      status: child.status === "done" ? child.result?.status ?? "done" : child.status }));
  }

  /** Différences d'une branche isolée avec son point de départ, entières : l'interface les masque puis les coupe. */
  async branchDiff(id: string, signal: AbortSignal): Promise<string> {
    const child = this.turn.workers.get(id);
    if (!child?.workspace) throw new AgentRunError("Isolated branch unavailable.");
    return this.workspaceOperation(async () => {
      if (!child.workspace) throw new AgentRunError("Isolated branch unavailable.");
      return await child.workspace.changes(false, signal) as string;
    });
  }

  /** Intègre ou abandonne une branche terminée, avec les mêmes contrôles que `task.merge` et `task.discard`. */
  async settleBranch(id: string, action: "merge" | "discard", signal: AbortSignal): Promise<void> {
    const child = this.turn.workers.get(id);
    if (!child?.workspace) throw new AgentRunError("Isolated branch unavailable.");
    const working = () => child.status === "running";
    if (working()) throw new AgentRunError("The branch is still running. Wait for it to finish.");
    // Un worker gardé pour une relance ne se ferme pas : son agent règle lui-même la branche.
    if (child.parked) throw new AgentRunError("This worker was kept for another run. Its agent handles the branch.");
    // Comme `task.merge` : la copie n'est touchée qu'après la fermeture du Python de la branche.
    await child.done;
    await this.workspaceOperation(async () => {
      signal.throwIfAborted();
      if (!child.workspace) throw new AgentRunError("Isolated branch unavailable.");
      if (!this.turn.accepting || this.stopped || working()) throw new AgentRunError("The turn stopped or the branch restarted. The branch remains unresolved.");
      if (action === "merge") await child.workspace.changes(true, signal);
      child.settledBy = action;
      child.markRead();
      await this.disposeWorkspace(child);
      this.options.onTrace?.({ type: "branch_settled", agentId: child.id, action, source: "interface" });
    });
  }

  /** Coordination de l'équipe, en lecture seule et sans Python : espaces et lots, droits, messages, progressions, rappels. */
  coordination() {
    const reminders: Record<string, ReturnType<Reminders["overview"]>> = {};
    if (this.turn.reminders?.overview().length) reminders.main = this.turn.reminders.overview();
    for (const child of this.turn.workers.values()) if (child.status === "running" && child.reminders?.overview().length) reminders[child.id] = child.reminders.overview();
    return { ...this.shared.overview(), ...this.turn.mailbox.overview(), reminders };
  }

  // Les appels hôte issus d’une même cellule peuvent arriver en parallèle.
  private workspaceOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.workspaceQueue.then(operation);
    this.workspaceQueue = result.then(() => {}, () => {});
    return result;
  }

  private disposeWorkspaces() {
    return this.workspaceOperation(() => Promise.all([...this.turn.workers.values()].map(child => this.disposeWorkspace(child))));
  }

  /** Une copie que le disque refuse d'effacer se signale au journal, sans remettre en cause la fusion ni la réponse acquises. */
  private async disposeWorkspace(child: Worker): Promise<void> {
    const workspace = child.workspace;
    child.workspace = undefined;
    try { await workspace?.dispose(); }
    catch { this.options.onTrace?.({ type: "branch_cleanup_failed", agentId: child.id }); }
  }

  private async handle(data: Record<string, unknown>, signal: AbortSignal, owner?: Worker, sourceCell?: string, originCell?: string): Promise<unknown> {
    const parentId = owner?.id ?? "main";
    if (typeof data.type === "string" && data.type.startsWith("user.")) {
      if (owner || !this.turn.accepting || this.turn.request === undefined) throw new AgentRunError("Only the main agent can use dialogue during an active turn.");
      const unasked = data.type === "user.ask" ? this.options.extension?.unasked?.() : undefined;
      if (unasked) throw new AgentRunError(unasked);
      return this.user.handle(data, signal);
    }
    if (typeof data.type === "string" && data.type.startsWith("ui.")) {
      if (owner) throw new AgentRunError("Only the main agent can use widgets.");
      if (!this.widgets) throw new AgentRunError("Widgets are disabled. They require a GUI-launched engine with OCTAVE_WIDGETS set to a value other than off or left unset.");
      return this.widgets.handle(data, signal);
    }
    if (data.type === "plugins.propose") {
      if (owner || !this.plugins || !originCell || !this.pluginTurn?.cells.has(originCell) || !this.turn.accepting || this.events?.outside.length)
        throw new AgentRunError("Only the main agent can propose a plugin, while it answers the person.");
      signal.throwIfAborted();
      return this.user.propose(data.server, data.reason);
    }
    if (typeof data.type === "string" && data.type.startsWith("plugins.")) {
      const { plugins, pluginTurn } = this;
      return queryPlugin(data, () => {
        if (owner || !plugins || !pluginTurn || !originCell || !pluginTurn.cells.has(originCell)) throw new Error();
        return { profile: plugins.profile, target: { bot: "profile", session: plugins.session },
          signal: AbortSignal.any([signal, pluginTurn.controller.signal]),
          allowed: () => !this.stopped && this.pluginTurn === pluginTurn && this.turn.accepting && !this.events?.outside.length };
      });
    }
    // Avant `schedule.` : une extension peut tenir elle-même les échéances.
    if (typeof data.type === "string" && this.options.extension?.handles(data.type)) {
      signal.throwIfAborted();
      if (owner) throw new AgentRunError("Only the main agent can use this service.");
      if (this.stopped) throw new AgentRunError("Session closed.");
      return this.options.extension.handle(data, this.events?.outside ?? [], originCell ?? null);
    }
    if (!owner && typeof data.type === "string" && data.type.startsWith("reminder.")) {
      return this.reminderRequest(data, signal, this.turn.reminders, sourceCell);
    }
    if (typeof data.type === "string" && data.type.startsWith("schedule.")) {
      signal.throwIfAborted();
      if (owner) throw new AgentRunError("Only the main agent can use schedules.");
      if (!this.events) throw new AgentRunError("Schedules require a saved session.");
      return this.events.handle(data);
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
      return this.decisions.handle(parentId, sourceCell, data, signal);
    }
    if (typeof data.type === "string" && data.type.startsWith("team.")) {
      signal.throwIfAborted();
      assertSubagentOperation(this.subagents, data.type);
      if (this.stopped || this.turn.request === undefined || (owner && owner.status !== "running")) throw new AgentRunError("Agent inactive or turn ended.");
      const sent = this.turn.mailbox.handle(parentId, this.turn.workers.teamPeers(owner), owner?.assignment.teamBrief !== undefined, data);
      if (data.type === "team.send") this.turn.events.wake();
      return sent;
    }
    if (owner && (owner.status !== "running" || owner.assignment.depth >= (this.options.maxDepth ?? 2))) throw new AgentRunError("Leaf agent: delegation unavailable.");
    if (owner && !["task.wait", "task.collect", "task.ack", "task.steer", "task.cancel", "task.follow_up",
      "task.spawn", "task.advise", "task.models", "task.list", "task.delete",
      "rlm.find_models", "rlm.run", "rlm.list_subagents", "rlm.collect", "rlm.delete_subagent"].includes(String(data.type))) throw new AgentRunError("This service is unavailable to workers.");
    signal.throwIfAborted();
    if (this.stopped) throw new AgentRunError("Session closed.");
    assertSubagentOperation(this.subagents, data.type);
    switch (data.type) {
      case "task.request": {
        if (this.turn.request === undefined) throw new AgentRunError("No active request.");
        return this.turn.request;
      }
      case "task.finish": {
        if (this.turn.request === undefined) throw new AgentRunError("No active request.");
        return this.turn.completion.submit(data, this.runtime.activeCellId, () => this.deferFinish("main", this.turn.budget.used, this.turn.reminders));
      }
      case "task.follow_up": {
        const child = this.turn.workers.target(data.target, parentId);
        child.followUp(data.text);
        return true;
      }
      case "task.steer": {
        const child = this.turn.workers.target(data.target, parentId);
        if (child.status !== "running" || (child.agent && !child.agent.state.isStreaming)) throw new AgentRunError("Worker inactive.");
        const message = correction(data.text);
        child.corrections.push(message);
        child.agent?.steer(message);
        child.runtime?.correctWait();
        this.turn.events.wake();
        return true;
      }
      case "rlm.delete_subagent":
      case "task.delete":
      case "task.cancel": {
        const child = this.turn.workers.target(data.target, parentId);
        this.cancel(child);
        await child.done;
        if (data.detached !== true) child.markRead();
        if (data.type !== "task.cancel") {
          if (child.workspace) await this.workspaceOperation(() => this.disposeWorkspace(child));
          this.turn.workers.delete(child.id);
        }
        return data.type === "rlm.delete_subagent" ? { subagent: child.roster() } : child.snapshot();
      }
      case "task.feedback": {
        const child = this.turn.workers.target(data.target, parentId);
        if (child.status !== "done" || !child.attempt?.rate(data.feedback_id, data.rating))
          throw new AgentRunError("Feedback unavailable or already recorded.");
        return { rating: data.rating };
      }
      case "task.ack": {
        if (data.detached === true || data.cell === undefined || data.cell !== (owner ?? this).runtime?.activeCellId) return false;
        if (!data.handoffs || typeof data.handoffs !== "object") throw new AgentRunError("Expected handoff identifiers.");
        this.turn.workers.acknowledge(parentId, data.handoffs);
        return true;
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
        const selected = data.targets.length ? [...new Set(data.targets.map(value => this.turn.workers.target(value, parentId)))] : this.turn.workers.direct(parentId);
        // Une attente laissée en arrière-plan par une cellule finie, ou par un gestionnaire de widget, ne retient pas l'agent.
        const { agent, runtime } = owner ?? this;
        const foreground = () => data.detached !== true && data.cell !== undefined && data.cell === runtime?.activeCellId;
        const corrected = () => foreground() && !!agent?.hasQueuedMessages();
        if (timeout !== 0) await this.turn.events.wait(signal, timeout as number | undefined, { selected, corrected });
        return { results: selected.map(child => {
          const result = child.collect(data.peek === true, foreground());
          const attempt = child.attempt;
          if (!attempt || child.status !== "done" || data.type === "rlm.collect") return result;
          attempt.settle(child.status);
          if (!attempt.token) return result;
          if (!attempt.notified) {
            attempt.notified = true;
            runtime?.workerNotice(sourceCell, `[Worker ${child.name}] After verifying this handoff, optionally call await r.feedback("accepted") if usable as is, "rework" if it needs fixes, or "rejected" if unusable. Use your handoff variable for r. Skip if unsure.`);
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
          .slice(0, Number(data.limit)).map(model => ({ provider: model.provider, id: model.id, name: model.name, selector: `${model.provider}/${model.id}`, usd_per_million: listPrice(model) ?? null })) };
      }
      case "task.checkpoint": return this.checkpoint(data);
      case "task.fork": {
        const filter = this.childFilter(data.authorize, owner);
        if (data.workspace === undefined || data.workspace === "shared") return this.fork(data, filter);
        if (data.workspace !== "isolated") throw new AgentRunError("workspace must be shared or isolated.");
        return this.turn.launch(signal, signal => this.workspaceOperation(async () => {
          signal.throwIfAborted();
          const workspace = await ForkWorkspace.create(this.runtime.cwd, !!this.options.childKernel, signal);
          try {
            signal.throwIfAborted();
            return this.fork(data, filter, workspace);
          } catch (error) { await workspace.dispose(); throw error; }
        }));
      }
      case "task.diff":
      case "task.merge":
      case "task.discard": {
        const child = this.turn.workers.target(data.target, parentId);
        if (child.status === "running") throw new AgentRunError("Wait for the branch to finish with task.wait.");
        await child.done;
        return this.workspaceOperation(async () => {
          signal.throwIfAborted();
          if (!child.workspace && child.settledBy) throw new AgentRunError(child.settledBy === "merge"
            ? "Branch already merged into the project from the UI." : "Branch already discarded from the UI.");
          if (!this.turn.accepting || !child.workspace) throw new AgentRunError("Isolated branch unavailable.");
          if (data.type === "task.diff") return child.workspace.changes(false, signal);
          if (data.type === "task.merge") await child.workspace.changes(true, signal);
          if (data.detached !== true) child.markRead();
          await this.disposeWorkspace(child);
          return true;
        });
      }
      case "task.spawn":
      case "rlm.run": {
        const spawn = (signal: AbortSignal) => this.spawn(data, this.childFilter(data.authorize, owner), signal, owner, sourceCell);
        return owner ? spawn(signal) : this.turn.launch(signal, spawn);
      }
      case "task.advise": {
        const advisor = owner?.assignment.advisor ?? this.advisor;
        if (advisor === ADVISOR_OFF) throw new AgentRunError("The advisor is off for this agent. Continue without it.");
        const consult = (signal: AbortSignal) => this.spawn({ type: data.type, prompt: data.question, kwargs: { model: advisor }, defaultName: "advisor" }, undefined, signal, owner, sourceCell);
        return owner ? consult(signal) : this.turn.launch(signal, consult);
      }
      case "task.list": return { children: this.turn.workers.direct(parentId).map(child => ({
        rlm_child_id: child.id, name: child.name, model: `${child.assignment.model.provider}/${child.assignment.model.id}`,
        status: child.status === "done" ? child.result?.status ?? "unstructured" : child.status,
      })) };
      case "rlm.list_subagents": return { subagents: this.turn.workers.direct(parentId).map(child => child.roster()) };
      default: throw new AgentRunError(`Unsupported host_request: ${String(data.type)}.`);
    }
  }

  private remindersFor(actor: string) {
    if (this.options.reminders !== false) return new Reminders((space, lot) => this.shared.revision(actor, space, lot));
  }

  private reminderRequest(data: Record<string, unknown>, signal: AbortSignal, reminders?: Reminders, cell?: string) {
    signal.throwIfAborted();
    if (!reminders || this.stopped || this.turn.interrupted || this.turn.request === undefined) throw new AgentRunError("Reminders unavailable.");
    return reminders.handle(data, cell);
  }

  private deferFinish(actor: string, calls: number, reminders?: Reminders) {
    if (this.stopped || this.turn.interrupted || this.options.maxModelCalls !== undefined && calls >= this.options.maxModelCalls) return;
    if (reminders?.reviewRequested) return reminders.reviewPending ? { unread: 0, reminder: true } : undefined;
    const unread = this.turn.mailbox.deferFinish(actor);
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

  private childFilter(encoded: unknown, owner?: Worker): ChildFilter | undefined {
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

  private async spawn(data: Record<string, unknown>, filter: ChildFilter | undefined, signal: AbortSignal, owner?: Worker, sourceCell?: string) {
    if (!this.turn.accepting) throw new AgentRunError("No active request. Previous child agents are unavailable.");
    const kwargs = data.kwargs;
    if (!kwargs || typeof kwargs !== "object" || Array.isArray(kwargs)) throw new AgentRunError("Invalid spawn options.");
    const args = kwargs as Record<string, unknown>;
    for (const key of Object.keys(args)) {
      if (!["name", "model", "thinking", "advisor", "access", "team_brief"].includes(key)) throw new AgentRunError(`Unsupported spawn option: ${key}.`);
    }
    if (args.thinking !== undefined && !EFFORT_LEVELS.includes(args.thinking as ModelThinkingLevel)) throw new AgentRunError(`Invalid thinking level. Choose one of ${EFFORT_LEVELS.join(", ")}.`);
    if (typeof data.prompt !== "string" || !data.prompt.trim() || data.prompt.length > MAX_CELL_CHARS) throw new AgentRunError("Child prompt is empty or too long.");
    const checkAdmission = () => {
      if (!this.turn.accepting || this.stopped || this.turn.interrupted || (owner && owner.status !== "running")) throw new AgentRunError("Agent inactive or turn ended.");
      const name = args.name === undefined ? this.defaultWorkerName(data.defaultName) : args.name;
      return this.turn.workers.check(name, owner?.id ?? "main", this.options.childLimits ?? LIMITS);
    };
    let name = checkAdmission();
    if (args.model !== undefined && (typeof args.model !== "string" || !args.model.trim())) throw new AgentRunError("Empty or invalid model selector. Omit model for default routing.");
    if (data.keep !== undefined && typeof data.keep !== "boolean") throw new AgentRunError("keep must be a boolean.");
    const base = owner?.assignment.cwd ?? this.runtime.cwd;
    if (data.cwd !== undefined && (typeof data.cwd !== "string" || !data.cwd.trim())) throw new AgentRunError("Invalid child working directory.");
    // Une VM ne choisit jamais de chemin hôte. Réutiliser le montage du manager tel quel.
    const guestCwd = owner && this.options.childKernel ? owner.runtime?.process.guestCwd ?? "." : undefined;
    if (guestCwd && data.cwd !== undefined && data.cwd !== "." && data.cwd !== guestCwd) {
      throw new AgentRunError("Sandboxed workers must use their initial workspace. Omit cwd.");
    }
    let cwd = !guestCwd && typeof data.cwd === "string" ? resolve(base, data.cwd) : base;
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new AgentRunError("Child working directory not found.");
    if (this.options.childKernel) {
      cwd = realpathSync(cwd);
      const path = relative(guestCwd ? base : realpathSync(base), cwd);
      if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
        throw new AgentRunError("The child's working directory must stay within the project.");
      }
    }
    const advises = data.type === "task.advise";
    // Un advisor n'a pas lui-même d'advisor : une question ne peut pas en ouvrir une autre.
    const advisor = advises ? ADVISOR_OFF : args.advisor === undefined ? owner?.assignment.advisor ?? this.advisor : this.resolveAdvisor(args.advisor);
    const depth = (owner?.assignment.depth ?? 0) + 1;
    if (args.advisor !== undefined && advisor !== ADVISOR_OFF && this.isLeaf(depth, filter)) {
      throw new AgentRunError("advisor= is unavailable here. This worker cannot delegate, so it cannot consult an advisor. Omit advisor.");
    }
    const inherited = owner?.assignment.model ?? this.model;
    const brief = teamBrief(args.team_brief);
    const effort = args.thinking as ModelThinkingLevel | undefined ?? owner?.assignment.effort ?? this.effort;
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
          owner?.id ?? "main", sourceCell, signal, !!this.options.childKernel);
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
    let model: Model<Api>;
    try { model = this.access.resolve(selector); }
    catch (error) {
      if (!advises || !(error instanceof AgentRunError)) throw error;
      throw new AgentRunError(`Advisor ${selector} is unavailable. ${error.message} Continue without it.`);
    }
    if (model.provider === this.model.provider && model.id === this.model.id) model = this.model;
    const session = advises ? this.adviseOn(data.prompt, owner) : owner?.session;
    const child = new Worker({
      id: `child:${++this.sequence}`, name, cwd, parentCwd: guestCwd, parentId: owner?.id ?? "main", depth,
      model, effort, advisor, routing, costOwner: owner?.assignment.costOwner ?? attempt, teamBrief: brief,
    }, { keep: data.keep === true, attempt, session, advises });
    this.shared.grant(child.id, args.access ?? {}, child.parentId);
    this.workerNames.add(child.name);
    this.turn.workers.add(child);
    this.options.onTrace?.({ type: "child_admitted", agentId: child.id, parentAgentId: child.parentId, depth: child.assignment.depth, name: child.name,
      model: `${model.provider}/${model.id}`, objective: data.prompt, ...(advises ? { kind: "advisor" } : {}), ...(brief !== undefined ? { teamBrief: brief } : {}), access: this.shared.permissions(child.id) });
    // L'admission ne dépend ni du démarrage Python ni du premier appel fournisseur.
    if (routing) actor.workerNotice(sourceCell, `[Worker ${name}] ${model.provider}/${model.id} (${routing.mode}, ${routing.skill ? routing.skill + ", " : ""}${routing.reason}${routing.sync ? ", benchmarks " + routing.sync : ""}${routing.quota_excluded ? ", quota excluded " + routing.quota_excluded : ""})`);
    child.done = this.runChild(child, advises ? session!.mission : data.prompt, filter).finally(() => this.turn.events.wake());
    return { rlm_child_id: child.id, name: child.name, session_dir: child.sessionDir, model: `${model.provider}/${model.id}`, routing };
  }

  /** Copie masquée de la session de l'appelant, prise pendant la cellule qui demande conseil. */
  private adviseOn(question: string, owner?: Worker): AdvisedSession {
    const messages = (owner?.agent ?? this.agent).state.messages, runtime = owner?.runtime ?? this.runtime;
    // Seule la synthèse compte : l'avis sur les variables, ajouté ensuite, parle du Python de l'agent et non de celui de l'advisor.
    const summary = owner ? undefined : this.compaction?.projection(messages).added[0];
    return shareSession(owner?.name ?? "main", question,
      sessionEntries(messages, { of: call => runtime.cellOf(call), capture: id => runtime.retained(id) }, summary),
      [...environmentSecrets(process.env), ...(this.options.secrets ?? [])], this.turn.request);
  }

  /** Captured inside the parent's running cell: the transcript ends on that still-open tool call. */
  private capture(snapshot: unknown): ForkBase {
    const messages = this.agent.state.messages;
    return { messages: structuredClone(this.compaction?.resumeMessages(messages) ?? messages),
      history: this.runtime.captureHistory(), snapshot: parseSnapshot(snapshot) };
  }

  private checkpoint(data: Record<string, unknown>) {
    if (this.turn.request === undefined) throw new AgentRunError("No active request.");
    if (typeof data.name !== "string" || !/^[\w-]{1,64}$/.test(data.name)) throw new AgentRunError("Checkpoint names must be 1 to 64 characters long and contain only ASCII letters, digits, _ or -.");
    if (this.checkpoints.has(data.name)) throw new AgentRunError("Checkpoint name already in use.");
    if (this.checkpoints.size >= LIMITS.checkpoints) throw new AgentRunError(`Reached the limit of ${LIMITS.checkpoints} checkpoints per conversation.`);
    const base = this.capture(data.snapshot);
    this.checkpoints.set(data.name, base);
    this.options.onTrace?.({ type: "checkpoint_created", agentId: "main", name: data.name, messages: base.messages.length, skipped: base.snapshot.skipped });
    return { name: data.name, skipped: base.snapshot.skipped };
  }

  private fork(data: Record<string, unknown>, filter?: ChildFilter, workspace?: ForkWorkspace) {
    if (!this.turn.accepting) throw new AgentRunError("No active request. Previous child agents are unavailable.");
    if (typeof data.objective !== "string" || !data.objective.trim() || data.objective.length > MAX_CELL_CHARS) throw new AgentRunError("Fork objective is empty or too long.");
    const name = this.turn.workers.check(data.name === undefined ? this.defaultWorkerName(data.defaultName) : data.name,
      "main", this.options.childLimits ?? LIMITS);
    const brief = teamBrief(data.team_brief);
    let base: ForkBase, owned = false;
    if (data.at === null || data.at === undefined) { base = this.capture(data.snapshot); owned = true; }
    else {
      const found = typeof data.at === "string" ? this.checkpoints.get(data.at) : undefined;
      if (!found) throw new AgentRunError(`Unknown checkpoint: ${String(data.at)}.`);
      base = found;
    }
    const child = new Worker({
      id: `child:${++this.sequence}`, name, cwd: workspace?.cwd ?? this.runtime.cwd, parentId: "main", depth: 1,
      model: this.model, effort: this.effort, advisor: this.advisor, teamBrief: brief,
    }, { workspace });
    try { this.shared.grant(child.id, data.access ?? {}); }
    catch (error) { if (owned) rmSync(base.snapshot.directory, { recursive: true, force: true }); throw error; }
    this.workerNames.add(child.name);
    this.turn.workers.add(child);
    this.options.onTrace?.({ type: "child_admitted", agentId: child.id, parentAgentId: child.parentId, depth: child.assignment.depth, name: child.name, kind: "fork",
      base: owned ? "tip" : data.at, model: `${this.model.provider}/${this.model.id}`, objective: data.objective,
      ...(brief !== undefined ? { teamBrief: brief } : {}), access: this.shared.permissions(child.id) });
    child.done = this.runChild(child, data.objective, filter, { base, owned }).finally(() => this.turn.events.wake());
    return { rlm_child_id: child.id, name: child.name, session_dir: child.sessionDir, model: `${this.model.provider}/${this.model.id}`,
      kind: "fork", workspace: workspace ? "isolated" : "shared", skipped: base.snapshot.skipped };
  }

  /** Réglages `percentages` du principal, dont `compactAt` et `windowCap`, sur la fenêtre du modèle de l'enfant. Les autres, comme `thresholdTokens`, ne sont pas transmis. `keeps` désigne ce que rend `task.request()` et l'avis de branche. */
  private childCompaction(child: Worker, keeps: (message: AgentMessage) => boolean): CompactionService | undefined {
    if (!this.options.compaction) return;
    return new CompactionService({ keeps, objective: "Complete the delegated mission.",
      contextWindow: child.assignment.model.contextWindow, useProviderUsage: true,
      percentages: { ...this.options.compaction.percentages, ...this.contextPlan.selection,
        compactAt: this.contextPlan.selection.compactAt, inputLimit: child.assignment.model === this.model ? this.budget.limit : undefined } },
      [...environmentSecrets(process.env), ...(this.options.secrets ?? [])],
      signal => inspectPythonNames(child.runtime!, signal, { internal: true }),
      this.options.onTrace && (event => this.options.onTrace?.({ ...event, agentId: child.id })),
      () => child.agent?.state.messages ?? []);
  }

  private isLeaf(depth: number, filter?: ChildFilter): boolean {
    return !!filter || !canDelegate(this.options.childKernel) || depth >= (this.options.maxDepth ?? 2);
  }

  private async runChild(child: Worker, prompt: string, filter?: ChildFilter, fork?: { base: ForkBase; owned: boolean }): Promise<void> {
    // L’advisor et ses workers peuvent être chez un autre fournisseur : ils lisent la demande masquée.
    const sourceRequest = child.session ? child.session.request : this.turn.request;
    const { model, cwd, effort, depth, teamBrief, costOwner } = child.assignment;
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
      // Un filtre ne peut jamais être perdu par une nouvelle délégation.
      const leaf = !!fork || this.isLeaf(depth, filter);
      child.phase = "kernel";
      child.runtime = await PythonRuntime.start(hooks.onEvent, async (data, signal, cell) => {
        if (typeof data.type === "string" && data.type.startsWith("reminder.")) {
          if (child.status !== "running") throw new AgentRunError("Agent inactive.");
          return this.reminderRequest(data, signal, reminders, cell);
        }
        if (data.type === "task.request") return [prompt, ...child.corrections.map(c => c.content)].join("\n\n");
        if (data.type === "task.finish") return completion.submit(data, child.runtime?.activeCellId, () => this.deferFinish(child.id, modelCallBudget.used, reminders));
        // L'appel part de l'hôte, hors de la sandbox : un enfant filtré y ferait sortir ses données sans passer par authorize.
        if (filter && typeof data.type === "string" && data.type.startsWith("decide.")) {
          throw new AgentRunError("decide: unavailable to a child started with authorize= because its data would bypass the filter via the host.");
        }
        if (typeof data.type === "string" && ["shared.", "team.", "compaction.", "decide."].some(prefix => (data.type as string).startsWith(prefix))) {
          return this.handle(data, signal, child, cell);
        }
        if (!leaf) return this.handle(data, signal, child, cell);
        throw new AgentRunError("Leaf agent: recursive delegation and host services are unavailable.");
      }, cwd, hooks.observe, {
        displayChars: this.options.replDisplayChars,
        ...(this.options.resumeSave ? { sessionId: this.options.resumeSave.sessionId } : {}),
        kernel: launcher && { launcher, launch: {
          agentId: child.id, kind: fork ? "fork" : "spawn", signal: child.launch.signal,
          isolatedRoot: child.workspace?.root, snapshot: fork?.base.snapshot.directory ?? child.session?.directory,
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
        reminders: !!reminders, sandbox: launcher ? "child" : undefined, filtered: !!filter, report: teamBrief !== undefined, advises: child.advises,
        advisor: leaf ? undefined : this.reachableAdvisor(child.assignment.advisor),
      };
      const childBootstrap = bootstrap(profile, model);
      child.phase = "bootstrap";
      const boot = await child.runtime.execute(childBootstrap);
      if (boot.status !== "ok") throw new AgentRunError("Child bootstrap failed.");
      if (child.session) {
        const directory = child.runtime.process.guestSnapshot ?? child.session.directory;
        const loaded = await child.runtime.execute(`session = __import__('harness_advise').load_session(${JSON.stringify(directory)})`, undefined, { internal: true, numbered: false });
        if (loaded.status !== "ok") throw new AgentRunError("Could not load the session to advise on.");
      }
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
      // Le manager et son enfant partagent le montage. Ne pas redécouvrir depuis l’hôte
      // des consignes ou des liens que l’invité aurait modifiés entre les deux lancements.
      if (child.assignment.parentCwd !== undefined) {
        child.resourcePrompt = this.turn.workers.get(child.parentId)?.resourcePrompt ?? "";
      } else {
        const resources = fork || cwd === this.runtime.cwd ? this.resources :
          await loadAgentResources(cwd, this.options.resourceDiscovery ?? "project", true);
        child.resourcePrompt = resources.prompt;
      }
      if (child.status !== "running") return;
      child.phase = "agent";
      const instructions = branch && !launcher
        ? (model: Model<Api>) => this.mainInstructions(model, !profile.discovery)
        : (model: Model<Api>) => agentInstructions(profile.role, {
        ...profile, spaces: Object.keys(profile.access).length > 0, images: model.input.includes("image"),
        displayChars: child.runtime!.displayChars, completion: true, resources: child.resourcePrompt,
        sourceRequest: branch || prompt === sourceRequest ? undefined : sourceRequest,
        session: !!child.session, ...this.modelCards(model, profile.advisor),
      });
      const stream = costOwner?.meter(this.access.stream) ?? this.access.stream;
      const notice = branch?.messages.at(-1);
      const compaction = this.childCompaction(child, message => message === notice || message === mission || child.corrections.some(c => c === message));
      child.agent = createPythonAgent(child.runtime, model, stream, { instructions, compaction, begin: this.beginOperation(child.id), getThinkingLevel: () => effort, maxModelCalls: this.options.maxModelCalls, modelRetry: this.options.modelRetry, retries: this.retries, modelCallBudget, observe: hooks.observe, completion,
        reminders, teamNotice: () => this.turn.mailbox.notice(child.id), deferFinish: () => this.deferFinish(child.id, modelCallBudget.used, reminders),
        fork: branch });
      this.options.onTrace?.({ type: "agent_configured", agentId: child.id, model: `${model.provider}/${model.id}`, contextWindow: model.contextWindow, ...thinkingPolicy(model, effort) });
      this.options.onAgent?.(child.agent, child.id, child.runtime);
      for (const message of child.corrections) child.agent.steer(message);
      while (child.status === "running") {
        mission = { role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() };
        const answer = await runPrompt(child.agent, mission, completion);
        child.runtime.endTurn();
        if (answer.length > MAX_CELL_CHARS) throw new AgentRunError("Child response too large.");
        const next = child.answer(answer, completion.result);
        if (!next) break;
        this.turn.events.wake();
        const instruction = await next;
        if (instruction === undefined) break;
        prompt = instruction;
        completion.reset();
      }
      if (this.options.onWorkerClosing && (child.status === "running" || child.status === "done")) {
        try { await this.options.onWorkerClosing(child.agent, child.id, child.runtime); }
        catch { this.options.onTrace?.({ type: "worker_inspection_error", agentId: child.id }); }
      }
      child.finish();
    } catch (error) {
      child.fail(error);
    } finally {
      reminders?.clear();
      this.shared.revoke(child.id);
      const descendants = this.turn.workers.direct(child.id);
      for (const descendant of descendants) this.cancel(descendant);
      await Promise.all(descendants.map(descendant => descendant.done));
      if (this.options.onTrace && !child.variablesObserved) await this.inspectWorkerVariables(child);
      try {
        try { await child.runtime?.close(); }
        finally { await authorizer?.close(); }
      } catch (error) {
        child.failShutdown(error);
      }
      if (fork?.owned) rmSync(fork.base.snapshot.directory, { recursive: true, force: true });
      if (child.advises) rmSync(child.session!.directory, { recursive: true, force: true });
      const durationMs = child.settle();
      this.options.onTrace?.({ type: "agent_settled", agentId: child.id, durationMs, status: child.status, resultStatus: child.result?.status ?? null,
        ...(child.error ? { error: child.error } : {}), ...(child.failure ? { failure: child.failure } : {}),
        ...(child.status === "error" ? { phase: child.phase, ...(child.cause ? { cause: causeOf(child.cause, child.phase) } : {}) } : {}) });
    }
  }
}
