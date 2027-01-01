import { finishBatch, type TurnEndOptions } from "./turn-end.ts";
import type { UserChannel } from "./user-channel.ts";
import type { WidgetBoard } from "./widgets.ts";
import type { Reminders } from "./reminders.ts";
import type { CompactionService } from "./compaction/service.ts";
import { randomUUID } from "node:crypto";
import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage, AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, TranscriptContext } from "@earendil-works/pi-ai";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { MODEL_CALL_LIMIT_MESSAGE } from "./agent-run.ts";
import { DEFAULT_MODEL_RETRY, providerFailure, withModelRetry } from "./model-retry.ts";
import type { ModelRetryPolicy, RetryCoordinator } from "./model-retry.ts";
import { thinkingPolicy } from "./models.ts";
import { cellChannels, clip, DEFAULT_DISPLAY_CHARS, MAX_CELL_CHARS, TRUNCATION_NOTICE } from "./python-runtime.ts";
import type { CellResult, PythonRuntime } from "./python-runtime.ts";
import type { TeamNotice } from "./team-mailbox.ts";
import { currentDirectory, withEnvironment } from "./agent-environment.ts";
import { readPython } from "./python-state.ts";

import { subagentPolicy } from "./subagents.ts";
import type { SubagentPolicy } from "./subagents.ts";

const parameters = obj({
  code: str({ description: "Python cell to execute in the persistent session" }),
  yield_time_ms: opt(int({ minimum: 0, maximum: 2147483647, description: "Return control after this many milliseconds (default 30000, 0 immediately). Execution continues. Use await repl.wait(id) to retrieve it." })),
  preview_limit: opt(int({ minimum: 1024, maximum: MAX_CELL_CHARS, description: "Preview size for this cell only, in UTF-16 code units." })),
});

/** Host-only observation; never added to tools, messages or the Python namespace. */
export type ReplObserver = (event: { type: string; [key: string]: unknown }) => void;

function teamNoticeText(notice: TeamNotice): string {
  const { kind, pending, oldestAt, latestAt } = notice;
  const label = kind === "finish" ? "Submission deferred once. " : kind === "reminder" ? "Reminder. " : "";
  const guidance = kind === "finish" ? "Read your messages, then submit your result." : "Read your messages when useful and before submitting your result.";
  const timing = pending === 1 ? `Received at ${oldestAt}.` : `First at ${oldestAt}, last at ${latestAt}.`;
  return `[Team inbox] ${label}${pending} unread message(s). ${timing} ${guidance} await team.messages(unread=True).`;
}

function withNotice(context: TranscriptContext, text: string): TranscriptContext {
  const block = { type: "text" as const, text };
  const last = context.messages.at(-1);
  if (last?.role === "toolResult") {
    return { ...context, messages: [...context.messages.slice(0, -1), { ...last, content: [...last.content, block] }] };
  }
  if (last?.role === "user") {
    const content = typeof last.content === "string" ? `${last.content}\n\n${text}` : [...last.content, block];
    return { ...context, messages: [...context.messages.slice(0, -1), { ...last, content }] };
  }
  return { ...context, messages: [...context.messages, { role: "user", content: text, timestamp: Date.now() }] };
}

function payloadFields(payload: unknown): object {
  if (!payload || typeof payload !== "object") return { unsupportedPayload: true };
  const allowed = ["messages", "input", "instructions", "model", "max_tokens", "max_completion_tokens", "max_output_tokens",
    "temperature", "top_p", "stream", "stream_options", "reasoning_effort", "reasoning", "text", "tool_choice", "tools",
    "parallel_tool_calls", "store", "service_tier"];
  return Object.fromEntries(allowed.filter(key => key in payload).map(key => [key, (payload as Record<string, unknown>)[key]]));
}

function cellPreview(result: CellResult, displayChars: number) {
  const channels = cellChannels(result);
  const lengths = Object.fromEntries(Object.entries(channels).map(([key, text]) => [key, text.length]));
  const sections = Object.entries(channels).filter(([, text]) => text.length);
  const running = result.status === "running" ? ` elapsed_ms=${result.elapsedMs}\nThis cell is still running in the background. Continue independent work or run await repl.wait("${result.id}") on its own to see the result, even if the kernel is busy. To check now, use await repl.wait("${result.id}", timeout=0). Do not rerun the original code.` : "";
  const interruption = result.status === "wait_interrupted"
    ? "\nA new message interrupted this wait. Read it before continuing. The target cell was not stopped." : "";
  const header = (previewTruncated: boolean) => `cell=${result.id} status=${result.status}${running}${interruption}${result.errorType ? ` error=${JSON.stringify(result.errorType).slice(0, 120)}` : ""}\n` +
    `capture_truncated=${result.truncated} preview_truncated=${previewTruncated} upstream_omitted=unknown unit=UTF-16\n` +
    `retained=${JSON.stringify(lengths)}\n`;
  const footer = `\n${result.truncated ? `${TRUNCATION_NOTICE}${result.lost ? ` lost=${JSON.stringify(result.lost)}` : ""}\n` : ""}Reread with await repl.read('${result.id}', channel='stdout', offset=0, limit=2000)`;
  let body = sections.map(([channel, text]) => `[${channel}]\n${text}`).join("\n");
  const previewTruncated = header(false).length + body.length + footer.length > displayChars;
  if (previewTruncated) {
    // Shortest first: what a short channel leaves goes to the longer ones, so stdout cannot hide the error or waste its share.
    let room = displayChars - header(true).length - footer.length - sections.reduce((size, [channel]) => size + channel.length + 4, 0);
    const shown = new Map<string, string>();
    for (const [i, [channel, text]] of sections.toSorted(([, a], [, b]) => a.length - b.length).entries()) {
      const part = clip(text, Math.floor(room / (sections.length - i)), "not shown").text;
      shown.set(channel, part);
      room -= part.length;
    }
    body = sections.map(([channel]) => `[${channel}]\n${shown.get(channel)}`).join("\n");
  }
  return { text: header(previewTruncated) + body + footer,
    metadata: { id: result.id, status: result.status, ...(running ? { elapsedMs: result.elapsedMs } : {}), captureTruncated: result.truncated, previewTruncated,
      upstreamOmitted: "unknown" as const, lengthUnit: "UTF-16 code units", lengths, errorType: result.errorType } };
}

export function formatCell(result: CellResult, displayChars = DEFAULT_DISPLAY_CHARS): string {
  return cellPreview(result, displayChars).text;
}

type BeginOperation = (call: string, code: string) => ((cell: string, failed: boolean) => void) | undefined;

export function pythonReplTool(runtime: PythonRuntime, observe?: ReplObserver, begin?: BeginOperation): AgentTool<typeof parameters, ReturnType<typeof cellPreview>["metadata"]> {
  return {
    name: "python_repl",
    label: "Persistent Python",
    description: "Run local Python with persistent state and top-level await. See a bounded preview of stdout, stderr, repr and errors. Reread the separate capture via repl.read if available.",
    parameters,
    executionMode: "sequential",
    async execute(toolCallId, { code, yield_time_ms = 30_000, preview_limit = runtime.displayChars }, signal) {
      if (!Number.isSafeInteger(yield_time_ms) || yield_time_ms < 0 || yield_time_ms > 2147483647) {
        throw new Error("yield_time_ms must be an integer from 0 to 2147483647.");
      }
      if (!Number.isSafeInteger(preview_limit) || preview_limit < 1024 || preview_limit > MAX_CELL_CHARS) {
        throw new Error(`preview_limit must be an integer from 1024 to ${MAX_CELL_CHARS}.`);
      }
      observe?.({ type: "repl_start", toolCallId, code });
      try {
        const done = begin?.(toolCallId, code);
        const result = await runtime.execute(code, signal, { yieldMs: yield_time_ms, receipt: done, call: toolCallId });
        runtime.images.bind(result.id, toolCallId);
        const preview = cellPreview(result, preview_limit);
        const output = { content: [{ type: "text" as const, text: [preview.text, ...runtime.takeNotices(result.id)].join("\n") }], details: preview.metadata, isError: result.status === "error" };
        observe?.({ type: "repl_end", toolCallId, cellId: result.id, output });
        // Observation de l'hôte (variables en direct) : elle ne change jamais le résultat rendu à l'agent.
        try { if (!runtime.hasBackground) await runtime.afterCell?.(signal); } catch { /* Le tour continue sans elle. */ }
        return output;
      } catch (error) {
        observe?.({ type: "repl_failure", toolCallId,
          error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) } });
        throw error;
      }
    },
  };
}

/** Dit au Python de l'agent quel advisor il peut consulter. */
export const configureAdvisor = (advisor?: string) => `__import__('harness_advise').advise._configure(${advisor ? JSON.stringify(advisor) : "None"})`;

export function createPythonAgent(runtime: PythonRuntime, model: Model<Api>, streamFn: StreamFn, options: TurnEndOptions & {
  subagents?: SubagentPolicy;
  /** Advisor joignable, relu avant chaque appel : `print(advise)` et `discover` suivent le réglage. */
  advisor?: () => string | undefined;
  modelCallBudget?: { used: number };
  compaction?: CompactionService;
  instructions?: (model: Model<Api>) => string;
  discovery?: boolean;
  begin?: BeginOperation;
  /** Nouveaux essais d'un appel revenu en erreur passagère ; par défaut `DEFAULT_MODEL_RETRY`. Un essai ne compte pas dans `maxModelCalls`. */
  modelRetry?: ModelRetryPolicy;
  retries?: RetryCoordinator;
  getThinkingLevel?: () => ModelThinkingLevel;
  teamNotice?: () => TeamNotice | undefined;
  reminders?: Reminders;
  /** Jointe à chaque appel du modèle tant qu'elle est rendue, sans entrer dans la conversation. */
  standing?(): string | undefined;
  /** Fork: continue this exact transcript (system prompt and tool declarations included) instead of building a prompt. */
  fork?: { messages: AgentMessage[]; sessionId?: string; callScope: string };
  resume?: { messages: AgentMessage[]; sessionId: string } } = {}): Agent {
  if (options.maxModelCalls !== undefined && (!Number.isSafeInteger(options.maxModelCalls) || options.maxModelCalls < 1)) {
    throw new Error("maxModelCalls must be a positive integer.");
  }
  const subagents = subagentPolicy(options.subagents);
  const guestRoot = runtime.process.guestRoot ?? runtime.process.guestCwd;
  // Sans le bootstrap d’AgentSession, seul le REPL est garanti.
  const instructions = options.instructions ?? (() => "Reply in the user's language. python_repl runs persistent Python with top-level await. Use dir() and help() to explore available objects.");
  const reminders = (mode: UserChannel["mode"], images: boolean, widgets: WidgetBoard["mode"], advisor?: string) => JSON.stringify([mode ?? "off", images, widgets, advisor ?? null]);
  /** Réglages que les rappels Python reflètent. Inconnus tant qu’une mise à jour envoyée n’est pas confirmée. */
  let reminded: string | undefined = reminders(undefined, model.input.includes("image"), "off", options.advisor?.());
  /** Faux si une mise à jour a rendu la main avant sa fin : elle peut encore s’exécuter après la suivante. */
  let settled = true;
  let calls = 0;
  const fallback = { used: 0 };
  const budget = () => options.modelCallBudget ?? fallback;
  const observe = options.observe;
  const policy = thinkingPolicy(model, options.getThinkingLevel?.());
  const instanceId = randomUUID();
  const callScope = options.fork?.callScope ?? (options.resume ? instanceId : undefined);
  let gaugeCallId: string | undefined;
  /** Avis partis avec l'appel en cours, rendus s'il échoue : le modèle ne les a pas lus. */
  let announced: string[] = [], widgetsAnnounced = false;
  type Extras = { notices: string[]; images?: (context: TranscriptContext) => TranscriptContext };
  const callStream = (purpose: "agent" | "compaction", args: Parameters<StreamFn>, extras?: Extras, cwd?: string | null): ReturnType<StreamFn> => {
    const [currentModel, originalContext, streamOptions] = args;
    streamOptions?.signal?.throwIfAborted();
    if (options.maxModelCalls !== undefined && budget().used >= options.maxModelCalls) throw new Error(MODEL_CALL_LIMIT_MESSAGE);
    ++budget().used;
    ++calls; // Trace identities span the conversation, independently of request limits.
    const initial = purpose === "agent" && !extras;
    const notice = initial ? options.teamNotice?.() : undefined;
    const contextNotice = initial ? options.compaction?.notice() : undefined;
    const personal = initial ? options.reminders?.notice() : undefined;
    const notices = extras?.notices ?? [];
    if (notice) notices.push(teamNoticeText(notice));
    if (personal) notices.push(personal.text);
    if (initial) {
      const btw = options.btwInbox?.notice();
      if (btw) notices.push(btw);
      const events = options.events?.notice();
      if (events) notices.push(events);
      const userNotice = options.user?.notice();
      if (userNotice) notices.push(userNotice);
      const widgetNotice = options.widgets?.notice();
      if (widgetNotice) notices.push(widgetNotice);
      runtime.images.enabled = currentModel.input.includes("image");
      const standing = options.standing?.();
      if (standing) notices.push(standing);
      announced = runtime.processNotices.splice(0);
      if (announced.length) notices.push(announced.join("\n"));
      widgetsAnnounced = !!widgetNotice;
    }
    const images = initial ? runtime.images.take() : extras?.images;
    let context = notices.reduce(withNotice, originalContext);
    if (contextNotice) context = withNotice(context, contextNotice.text);
    const outgoing = images ? images(context) : context;
    const currentPolicy = thinkingPolicy(currentModel, options.getThinkingLevel?.());
    const effectiveOptions = { ...streamOptions,
      reasoning: currentPolicy.effectiveThinkingLevel === "off" ? undefined : currentPolicy.effectiveThinkingLevel };
    const callId = `${agent.sessionId}:${callScope ? callScope + ":" : ""}${calls}`;
    if (purpose === "agent" && options.compaction) gaugeCallId = callId;
    const recover = initial && options.compaction ? async () => {
      if (options.maxModelCalls !== undefined && budget().used + 2 > options.maxModelCalls) return;
      const previous = options.compaction!.status().current;
      const messages = await transform(agent.state.messages, streamOptions?.signal, true, !!images);
      if (options.compaction!.status().current === previous) return;
      const reduced = withEnvironment(normalizeContext({ messages }), currentModel, cwd ?? null, guestRoot, instructions(currentModel));
      return callStream("agent", [currentModel, reduced, streamOptions], { notices, images });
    } : undefined;
    // Les nouveaux essais restent sous cet appel : un seul `model_input`, une seule unité du plafond d'appels.
    const send = withModelRetry(streamFn, options.modelRetry ?? DEFAULT_MODEL_RETRY, retry => observe?.({ type: "model_retry", callId, purpose, ...retry }),
      options.retries, rank => observe?.({ type: "model_attempt", callId, purpose, rank, provider: currentModel.provider }), recover);
    if (!observe) return send(currentModel, outgoing, effectiveOptions);
    if (personal) observe({ type: "reminder_notice", callId, kinds: personal.kinds });
    if (notice) observe({ type: "team_notice", callId, ...notice });
    if (contextNotice) observe({ type: "context_notice", callId, percent: contextNotice.percent });
    observe({ type: "model_input", callId, purpose, boundary: "streamFn-context/pre-provider-conversion",
      model: `${currentModel.provider}/${currentModel.id}`, ...currentPolicy, context });
    return send(currentModel, outgoing, { ...effectiveOptions, onPayload: async (payload, payloadModel) => {
      const replacement = await streamOptions?.onPayload?.(payload, payloadModel);
      const sentPayload = replacement ?? payload;
      const providerThinkingType = sentPayload && typeof sentPayload === "object" && "thinking" in sentPayload
        ? (sentPayload as { thinking?: { type?: unknown } }).thinking?.type : undefined;
      observe({ type: "model_payload", callId, purpose, boundary: "provider-onPayload/post-conversion/pre-send",
        ...currentPolicy, providerThinkingType: typeof providerThinkingType === "string" ? providerThinkingType : null,
        payload: outgoing === context ? payloadFields(sentPayload) : { imagesOmitted: true } });
      return replacement;
    } });
  };
  function transform(messages: AgentMessage[], signal?: AbortSignal, recovery = false, images = runtime.images.waiting): Promise<AgentMessage[]> {
    return options.compaction!.transform(messages, signal,
      async request => (await callStream("compaction", [agent.state.model, request.context, {
        signal: request.signal, maxTokens: request.maxTokens, sessionId: `${agent.sessionId}:compaction`, cacheRetention: "none",
      }])).result(),
      { reserveLastCall: options.reminders?.reviewPending && options.maxModelCalls !== undefined && budget().used + 1 >= options.maxModelCalls,
        protectLatestTools: images, recovery, model: agent.state.model,
        remainingCalls: options.maxModelCalls === undefined ? undefined : options.maxModelCalls - budget().used });
  }
  const agent = new Agent({
    sessionId: options.fork?.sessionId ?? instanceId,
    initialState: {
      model,
      thinkingLevel: policy.effectiveThinkingLevel,
      messages: (options.resume ?? options.fork)?.messages,
      systemPrompt: options.fork || options.resume?.messages.length ? undefined : instructions(model),
      tools: [pythonReplTool(runtime, observe, options.begin)],
    },
    ...(options.compaction ? { transformContext: transform } : {}),
    toolExecution: "sequential",
    steeringMode: "all",
    ...(options.completion ? { finishTurn: (batch, signal) => finishBatch(batch, signal, agent, options, budget) } : {}),
    streamFn: async (currentModel, context, streamOptions) => {
      // Le principal garde son kernel quand l’interface se connecte ou le modèle change.
      // Ne jamais réaffecter les noms qu’il a pu redéfinir dans son espace de travail.
      const mode = options.user?.mode, images = currentModel.input.includes("image");
      const widgets = options.widgets?.mode ?? "off";
      const advisor = options.advisor?.();
      const wanted = reminders(mode, images, widgets, advisor);
      if (options.user && wanted !== reminded) {
        reminded = undefined;
        const update = await readPython(runtime,
          [
            `__import__('harness_user').user._configure('${mode ?? "off"}')`,
            `__import__('harness_repl').repl._configure(${images ? "True" : "False"})`,
            options.discovery && `__import__('harness_discovery').configure(globals().get('discover'), ${images ? "True" : "False"}, '${mode ?? "off"}', '${widgets}', ${advisor ? "True" : "False"})`,
            options.advisor && configureAdvisor(advisor),
            options.widgets && `__import__('harness_ui').ui._configure('${widgets}')`,
          ].filter(Boolean).join("\n"),
          // Un calcul synchrone en arrière-plan ne doit pas retenir l’agent : au-delà de ce délai, nouvel essai au prochain appel.
          streamOptions?.signal, { waitMs: 250 });
        const ordered = settled;
        settled = update.status === "ok";
        if (settled && ordered) reminded = wanted;
      }
      const cwd = await currentDirectory(runtime, calls === 0 && !options.resume && !options.fork, streamOptions?.signal);
      return callStream("agent", [currentModel, withEnvironment(context, currentModel, cwd, guestRoot, instructions(currentModel)), streamOptions], undefined, cwd);
    },
  });
  runtime.hasCorrection = () => agent.hasQueuedMessages();
  agent.subscribe(event => {
    if (event.type === "agent_end") runtime.images.clear(true);
    if (event.type === "message_end" && event.message.role === "assistant") {
      runtime.forgetCalls();
      if (event.message.stopReason === "error" || event.message.stopReason === "aborted") {
        runtime.processNotices.unshift(...announced);
        if (widgetsAnnounced) options.widgets!.returnNotice();
      }
      announced = [];
      widgetsAnnounced = false;
    }
    if (event.type === "message_end" && event.message.role === "assistant" && (options.btwInbox || options.events)) {
      const { btwInbox, events } = options, message = event.message, category = providerFailure(message)?.category;
      if (message.stopReason === "stop" || message.stopReason === "toolUse") { btwInbox?.settle("delivered"); events?.settleNotice("delivered"); }
      // Le transport a déjà tenté sa récupération. Ne pas bloquer tous les tours avec la même tranche.
      else if (category === "context_overflow") { btwInbox?.settle("overflow"); events?.settleNotice("refused"); }
      // Ni panne passagère ni accès : la demande elle-même a pu être refusée, à cause du texte d'un événement joint.
      else if (category === "invalid_request" || category === "unknown") events?.settleNotice("refused");
    }
  });
  if (options.resume) agent.sessionId = options.resume.sessionId;
  if (options.fork) options.compaction?.inherit(options.fork.messages);
  if (observe || options.compaction) {
    observe?.({ type: "agent_created", sessionId: agent.sessionId, model: `${model.provider}/${model.id}`, subagents,
      ...(options.compaction ? { compaction: "on" } : {}), ...policy });
    agent.subscribe(event => {
      if (event.type === "message_end") {
        observe?.({ type: "message", message: event.message });
        if (event.message.role === "assistant" && gaugeCallId && options.compaction) {
          const callId = gaugeCallId;
          gaugeCallId = undefined;
          const gauge = options.compaction.agentCallEnded(event.message);
          observe?.({ type: "context_gauge", callId, ...gauge });
        }
      }
      if (event.type === "tool_execution_end") observe?.({ type: "tool_execution_end", toolCallId: event.toolCallId,
        result: event.result, isError: event.isError });
    });
  }
  return agent;
}
