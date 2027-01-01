import { childSandbox, sandboxAtStartup } from "./child-sandbox.ts";
import { renderUserEvent } from "./user-channel.ts";
import { terminalText } from "./chat-cells.ts";
import { once } from "node:events";
import { fstatSync } from "node:fs";
import { isatty } from "node:tty";
import { childLimits, interactiveCompaction, modelRetrySettings, parseServeArgs, parseSubagentsArgs, widgetsEnabled } from "./cli-options.ts";
import { DEFAULT_PROVIDER_RETRY } from "./model-retry.ts";
import { AgentRunError } from "./agent-run.ts";
import { runChat } from "./chat.ts";
import { ChatUI } from "./chat-ui.ts";
import { DEFAULT_MODEL, EFFORT_LEVELS, REQUESTED_THINKING_LEVEL, SUGGESTED_MODELS, createModelAccess } from "./models.ts";
import { OLLAMA_CONTEXT } from "./ollama.ts";
import { checkConnectionSandbox, readPreferences } from "./preferences.ts";
import { createModelAuth, hasModelAuth, ModelAuthDirectoryError, modelAuthDirectory } from "./model-auth.ts";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { projectRouter } from "./routing/router.ts";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { AgentSession, LIMITS } from "./session.ts";
import { SessionLog, SessionLogError, inspectSession, listSessions, sessionLogRoot } from "./session-log.ts";
import { loadResume, readyForSend, resumeCompaction, resumeDelegation } from "./session-resume.ts";
import type { EngineHub } from "./engine/hub.ts";

const usage = `Usage: npm --silent start -- "request"
  npm run chat (or npm --silent start -- --chat) starts a persistent terminal chat.
  --chatgpt  Use only ChatGPT with --chat, without an API key (npm run chatgpt)
  --chat     /login, /logout, /model, /effort, /advisor, /help, /exit, /quit. In the TUI, press Ctrl+C to stop the turn or twice while idle to quit.
             No overall message or inactivity timeout
  --max-depth 1|2   Maximum delegation depth (default 2)
  --subagents on|off   Enable or disable subagents (default on). Works with --chat.
  --debug    Show technical diagnostics alongside messages and actions in --chat
  --serve [--port N] [--allow-origin URL]… [--widgets on|off]   Start the engine on 127.0.0.1. Use --widgets on to give the agent web widgets (enabled by the GUI, otherwise off by default).
             Add --stop-with-stdin to stop the engine cleanly when its standard input closes.
  --resume [id]   Resume a closed session with --chat or --serve
  --resume id --here   Continue it in this folder when it was saved in another one, for example after moving the project
  --compaction on|off   Compact context in chat and the engine (default on)
  --model provider/model, --effort level   Set the model and effort for --chat or --serve, overriding PI_MODEL and preferences
  --attach [session directory]   Connect to the engine (TUI in a terminal, line client otherwise)
  --sessions List local logs without contacting a provider
  --session UUID [--worker name|child:N] [--tail N]   Inspect activities and recent events
  --help     Show help without contacting a provider
  --models   List the local catalogs of all supported providers. Verify access with the provider.
OCTAVE_CHILD_SANDBOX=local|gondolin sets the child environment and overrides preferences.
HARNESS_TEAM_REMINDER_EVERY=5 sets the number of model calls by the recipient between reminders. Set to 0 to disable.
OCTAVE_COMPACTION_INVITE=60 and OCTAVE_COMPACTION_NET=85 set compaction thresholds as percentages.
  --model-retries N   Retry model calls after transient failures (default 3, 0 to disable). --model-retry-max-wait S sets the maximum wait in seconds (default 60).
OCTAVE_MODEL_RETRIES and OCTAVE_MODEL_RETRY_MAX_WAIT set the same options. OCTAVE_MODEL_TIMEOUT and OCTAVE_MODEL_IDLE_TIMEOUT set total and idle timeouts per call in seconds.
OCTAVE_CONTEXT_WINDOW sets a smaller compaction window for testing, in tokens.
OCTAVE_WIDGETS=on|off enables or disables agent widgets (ui.show) in the engine, overriding --widgets.
PI_MODEL=provider/model (default ${DEFAULT_MODEL}). An unprefixed ID selects OpenAI.
For openai, use /login openai (ChatGPT) or OPENAI_API_KEY. For openai-codex, use /login openai-codex. For github-copilot, use /login github-copilot.
opencode-go uses OPENCODE_GO_API_KEY first, then OPENCODE_API_KEY.
anthropic uses ANTHROPIC_API_KEY, openrouter OPENROUTER_API_KEY, google GEMINI_API_KEY, xai XAI_API_KEY and mistral MISTRAL_API_KEY.
deepseek uses DEEPSEEK_API_KEY, groq GROQ_API_KEY, cerebras CEREBRAS_API_KEY, fireworks FIREWORKS_API_KEY, huggingface HF_TOKEN and vercel-ai-gateway AI_GATEWAY_API_KEY.
moonshotai uses MOONSHOT_API_KEY, kimi-coding KIMI_API_KEY, minimax MINIMAX_API_KEY, zai ZAI_API_KEY, xiaomi XIAOMI_API_KEY and opencode (OpenCode Zen) OPENCODE_ZEN_API_KEY. Logins are stored in HARNESS_AUTH_DIR (default ~/.harness).
For local models, start Ollama and use /login ollama. OLLAMA_HOST sets its address (default 127.0.0.1:11434) and connects it without a login. OCTAVE_OLLAMA_CONTEXT sets the context window to load, in tokens (default ${OLLAMA_CONTEXT}).
Chat starts without a key so you can use /login. Authentication is required before any call. Octave loads .env.local if present.
In python_repl, use await task.models(), h = await task.spawn('task', name='analysis', model='provider/model'), await task.wait(h, timeout=1).
By default, the main agent and all children request medium reasoning. Use /effort in chat to adjust it. Effective effort depends on the model. At spawn, omit thinking to inherit it or set another level.
OCTAVE_MAX_CONCURRENT_CHILDREN=${LIMITS.concurrent} and OCTAVE_MAX_CHILDREN=${LIMITS.children} set the limits on concurrent child agents and on launches per request. Output uses the native model/provider limit. The harness sets no call cap or global timeout. Press Ctrl-C to stop.`;

async function main(): Promise<void> {
  if (process.argv[2] === "--attach") {
    if (process.argv.length > 4 || process.argv[3]?.startsWith("--")) throw new AgentRunError("Usage: --attach [session directory]");
    checkConnectionSandbox(modelAuthDirectory(), process.env);
    const { findEngine } = await import("./engine/discovery.ts");
    const info = findEngine(sessionLogRoot(), process.argv[3]);
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const { runEngineTui } = await import("./engine/tui-client.ts");
      process.exitCode = await runEngineTui(info);
    } else {
      const { runEngineClient } = await import("./engine/client.ts");
      process.exitCode = await runEngineClient(info);
    }
    return;
  }
  const parsed = parseSubagentsArgs(process.argv.slice(2));
  const { args, resume } = parsed;
  if (resume && !args.includes("--chat") && args[0] !== "--serve") throw new AgentRunError("--resume requires --chat or --serve.");
  if (args[0] === "--sessions" || args[0] === "--session") {
    try {
      const root = sessionLogRoot();
      if (args[0] === "--sessions") {
        if (args.length !== 1) throw new Error("Usage: --sessions");
        const sessions = await listSessions(root);
        process.stdout.write(sessions.length ? sessions.map(item => `${item.identity.sessionId}  ${item.status}  ${item.activity}  ${item.identity.startedAt}  ${item.identity.cwd}`).join("\n") + "\n" : `No sessions in ${root}\n`);
      } else {
        if (!args[1] || args.length % 2 !== 0) throw new Error("Usage: --session UUID [--worker name|child:N] [--tail N]");
        const options: { worker?: string; tail?: number } = {};
        for (let i = 2; i < args.length; i += 2) {
          if (args[i] === "--worker" && options.worker === undefined) options.worker = args[i + 1];
          else if (args[i] === "--tail" && options.tail === undefined) options.tail = Number(args[i + 1]);
          else throw new Error("Unknown or repeated inspection option.");
        }
        process.stdout.write(JSON.stringify(await inspectSession(root, args[1], options), null, 2) + "\n");
      }
    } catch (error) { throw new AgentRunError(error instanceof Error ? error.message : "Inspection failed."); }
    return;
  }
  const chatGPT = args.includes("--chatgpt");
  const environment = chatGPT ? {} : process.env;
  // Les préférences ne sont lues qu'après la création de l'accès : le réglage du transport est complété plus bas.
  const providerRetry = { ...DEFAULT_PROVIDER_RETRY };
  let access = createModelAccess(environment, { oauthOnly: chatGPT, retry: providerRetry });
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) { process.stdout.write(`${usage}\n`); return; }
  if (args.length === 1 && args[0] === "--models") {
    process.stdout.write(access.list().map(model => `${model.provider}/${model.id}`).join("\n") + "\n");
    return;
  }
  const prompt = args.join(" ").trim();
  const chat = args.includes("--chat") && args.every(arg => ["--chat", "--debug", "--chatgpt"].includes(arg)) && args.filter(arg => arg === "--chat").length === 1;
  if (chatGPT && (!chat || args.filter(arg => arg === "--chatgpt").length !== 1)) throw new AgentRunError("Usage: --chat --chatgpt");
  const debug = chat && args.includes("--debug");
  const serve = args[0] === "--serve" ? parseServeArgs(args.slice(1)) : undefined;
  const widgets = widgetsEnabled(serve, process.env);
  if (parsed.compaction && !chat && !serve) throw new AgentRunError("--compaction requires --chat or --serve.");
  if ((parsed.model || parsed.effort) && !chat && !serve) throw new AgentRunError("--model and --effort require --chat or --serve.");
  if (parsed.model && chatGPT) throw new AgentRunError("--model cannot be combined with --chatgpt. Choose the model with /model.");
  if (!chat && !serve && (!prompt || args[0]?.startsWith("--"))) throw new AgentRunError(usage);
  const skippedResumes: string[] = [];
  // Les conversations d'un bot restent dans son dossier : `--resume` et la liste du projet où il travaille ne montrent que celles de la personne.
  const sessionRoot = serve?.bot ? join(serve.bot, "sessions") : sessionLogRoot();
  let resumeBase = resume ? await loadResume(sessionRoot, process.cwd(), resume.id, (id, reason) => {
    skippedResumes.push(`Skipped snapshot ${id}. ${reason}`);
  }, resume.here) : undefined;
  // Envoi depuis un journal : contrôler la génération réellement chargée, sans repli silencieux.
  const journal = serve && resume?.id && process.env.OCTAVE_JOURNAL_RESUME;
  delete process.env.OCTAVE_JOURNAL_RESUME;
  const expected = journal !== "review" && journal;
  if (expected && (!resumeBase || !readyForSend(resumeBase, expected)))
    throw new AgentRunError("The save is incomplete or changed. Review the session and resume it explicitly before sending.");
  const { subagents, maxDepth } = resumeDelegation(resumeBase?.transcript, resume && !parsed.subagentsExplicit ? undefined : parsed.subagents, parsed.maxDepth);
  const compactionMode = resumeCompaction(resumeBase?.transcript, parsed.compaction);
  const authDirectory = modelAuthDirectory();
  const pluginProfile = process.env.OCTAVE_PLUGIN_PROFILE;
  const secrets = new Set<string>();
  let log: SessionLog | undefined;
  let session: AgentSession | undefined;
  let authStorageNotice: string | undefined;
  // API-key one-shots need no state directory; an existing OAuth grant still takes precedence.
  try {
    if (chat || serve || hasModelAuth(authDirectory)) access = createModelAccess(environment, { retry: providerRetry, ...await createModelAuth(authDirectory, values => {
      const added = values.filter(value => !secrets.has(value));
      if (!added.length) return;
      for (const value of added) secrets.add(value);
      log?.addSecrets(added);
      session?.compaction?.addSecrets(added);
    }, { oauthOnly: chatGPT }) });
  } catch (error) {
    if (!(error instanceof ModelAuthDirectoryError)) throw error;
    authStorageNotice = `${error.message} /login and /logout require HARNESS_AUTH_DIR to point to a private directory (${process.platform === "win32" ? "user-owned ACL, no reparse points" : "0700"}).`;
    if (!chat) process.stderr.write(`${authStorageNotice}\n`);
  }
  await access.initialize();
  // Préférences enregistrées depuis une interface : elles ne valent que pour une session neuve en chat ou en moteur.
  const preferences = chat || serve ? readPreferences(authDirectory) : {};
  const sandbox = sandboxAtStartup(process.env.OCTAVE_CHILD_SANDBOX, preferences.childSandbox);
  const interval = (name: string, fallback: number) => {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 86400) throw new AgentRunError(name + " expects an integer from 1 to 86400.");
    return Number(raw);
  };
  const checkpointEvery = interval("OCTAVE_CHECKPOINT_EVERY", 1), timeoutMs = 1000 * interval("OCTAVE_SNAPSHOT_TIMEOUT", 30);
  const limits = childLimits(process.env);
  const retrySettings = modelRetrySettings(parsed, process.env, preferences);
  Object.assign(providerRetry, retrySettings.provider);
  if (Number(process.env.OCTAVE_PROVIDER_RETRIES) > 0) {
    process.stderr.write("OCTAVE_PROVIDER_RETRIES is ignored for agent calls. Use OCTAVE_MODEL_RETRIES.\n");
  }
  // Un modèle préféré disparu du catalogue ne doit pas empêcher le lancement.
  try { if (preferences.model) access.resolve(preferences.model, { requireAuth: false }); } catch { delete preferences.model; }
  const resumedModel = resumeBase?.transcript.model;
  const chatGPTChoice = [resumedModel, preferences.model].find(id => id?.match(/^openai(-codex)?\//));
  let selector = chatGPT
    ? chatGPTChoice ?? SUGGESTED_MODELS.openai
    : parsed.model || process.env.PI_MODEL?.trim() || resumeBase?.transcript.model || preferences.model || DEFAULT_MODEL;
  let effort: ModelThinkingLevel = parsed.effort ?? resumeBase?.transcript.effort ?? (EFFORT_LEVELS.find(level => level === preferences.effort) ?? REQUESTED_THINKING_LEVEL);
  let advisor = resumeBase?.transcript.advisor ?? preferences.advisor;
  let invalidModel: string | undefined;
  if (serve) {
    try { const model = access.resolve(selector, { requireAuth: false }); selector = `${model.provider}/${model.id}`; }
    catch (error) {
      // Un modèle demandé explicitement et inconnu arrête le lancement plutôt que d'en prendre un autre.
      if (!(error instanceof AgentRunError) || resumeBase || parsed.model) throw error;
      invalidModel = error.message;
      selector = DEFAULT_MODEL;
    }
  } else {
    const model = access.resolve(selector, { requireAuth: !chat });
    // Une demande ponctuelle n'a pas d'autre occasion d'attendre Ollama, donc de connaître la fenêtre et les niveaux d'effort du modèle.
    const { note } = !chat && model.provider === "ollama" ? await access.verifyAccess(model, AbortSignal.timeout(10_000)) : {};
    if (note) throw new AgentRunError(note);
  }
  const controller = new AbortController();
  let signalExitCode = 0;
  let outcome: "finished" | "error" | "cancelled" = "finished";
  const cancel = (exitCode = 130) => { signalExitCode = exitCode; log?.cancel("SIGINT"); controller.abort(); };
  const terminate = () => { signalExitCode = 143; log?.cancel("SIGTERM"); controller.abort(); };
  // Node rétablit l'action par défaut de SIGHUP à son démarrage : un nohup ne se reconnaît plus qu'à ses sorties, toutes vers un
  // fichier. Cette commande ne dépend pas de la fenêtre et continue ; un chat, ou une commande lue par un tube, finit avec elle.
  // Un moteur qui s'arrête avec son entrée a un propriétaire : lui seul en décide.
  const detached = !chat && (!!serve?.stopWithStdin || [1, 2].every(fd => { const out = fstatSync(fd); return !isatty(fd) && !out.isFIFO() && !out.isSocket(); }));
  let gone = false;
  const hangup = () => {
    if (detached || gone) return;
    gone = true;
    // Plus personne ne lit : une écriture refusée ne doit pas interrompre la sauvegarde.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
    if (controller.signal.aborted) return;
    signalExitCode = 129; log?.cancel("SIGHUP"); controller.abort();
  };
  let unsubscribe: (() => void) | undefined;
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const ui = chat ? new ChatUI({ output: process.stdout, terminal, onInterrupt: cancel,
    maskCellText: text => log?.mask(text) ?? text, models: () => access.list({ configuredOnly: true }), logins: access.logins,
    providerUsage: () => access.readProviderUsage() }) : undefined;
  for (const note of skippedResumes) {
    if (ui) ui.note(note);
    else process.stderr.write(`${note}\n`);
  }
  const interrupt = () => { if (!ui?.handleInterrupt()) cancel(); };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  process.on("SIGHUP", hangup);
  // Le shell transmet SIGHUP après la fermeture du terminal : une lecture ou une écriture refusée (EIO) l'annonce souvent avant lui.
  for (const stream of [process.stdin, process.stdout, process.stderr]) if (stream.isTTY) stream.on("error", hangup);
  // Le propriétaire du moteur a disparu : même arrêt que SIGTERM. Ses sorties sont coupées aussi, elles ne doivent pas interrompre la sauvegarde.
  const ownerGone = () => { if (!controller.signal.aborted) terminate(); };
  if (serve?.stopWithStdin) {
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
    // Un tube nommé de Windows peut signaler la fin de lecture avant de fermer sa moitié écriture.
    process.stdin.once("end", ownerGone).once("error", ownerGone).once("close", ownerGone).resume();
  }
  const diagnostic = (text: string) => { if (ui) ui.note(`[debug] ${text}`); else process.stderr.write(`${text}\n`); };
  let hub: EngineHub | undefined;
  let pythons: import("./engine/pythons.ts").EnginePythons | undefined;
  let bot: import("./bot/runtime.ts").BotRuntime | undefined;
  const createSession = async (signal: AbortSignal): Promise<AgentSession> => {
    // runChat closes the previous conversation before /new invokes this factory.
    await session?.close();
    unsubscribe?.();
    unsubscribe = undefined;
    log?.finish(signal.aborted ? "cancelled" : "finished");
    const previous = resumeBase;
    resumeBase = undefined;
    try {
      log = new SessionLog({ root: sessionRoot, mode: chat || serve ? "chat" : "one-shot", model: selector, subagents, secrets,
        resumedFrom: previous?.transcript.sessionId, savedIn: previous?.savedIn,
        onFailure: () => diagnostic("[log] Write failed. Some events may be missing.") });
    } catch { throw new AgentRunError(`Could not create the private session log. Check the HARNESS_SESSION_LOG_DIR directory (${process.platform === "win32" ? "user-owned ACL, no reparse points" : "0700"}).`); }
    const currentLog = log;
    if (serve) {
      const { EngineHub } = await import("./engine/hub.ts");
      hub = new EngineHub(undefined, currentLog, { signal, deferWakes: !!journal, currentLink: (id, association) => bot?.currentLink(id, association) ?? false });
      const { EnginePythons } = await import("./engine/pythons.ts");
      // La sauvegarde de reprise exécute une cellule dans le Python du principal juste après chaque tour.
      pythons = new EnginePythons(undefined, () => session?.waitForResumeSave() ?? Promise.resolve());
      hub.bindPythons(pythons);
    }
    // Chargé pour un bot seulement : sa base dépend du module SQLite de Node.
    bot = serve?.bot ? new (await import("./bot/runtime.ts")).BotRuntime(serve.bot, { mask: text => currentLog.mask(text), report: diagnostic }) : undefined;
    if (previous && ui) currentLog.subscribe(event => { if (event.type === "session_resumed") ui.showResume(event.data); });
    let complete = false;
    session = await AgentSession.start(access, selector, signal, { cwd: process.cwd(), resourceDiscovery: "project", subagents,
      routing: subagents === "enabled" ? projectRouter(process.cwd()) : undefined, maxDepth, childLimits: limits, effort, advisor, secrets, allowUnconfiguredModel: chat || Boolean(serve), modelRetry: retrySettings.policy,
      childKernel: await childSandbox(sandbox.session),
      budget: chat || serve ? preferences : undefined,
      compaction: interactiveCompaction(chat || Boolean(serve), currentLog.directory, compactionMode, process.env, preferences.compactAt),
      ...(chat || serve ? { resumeSave: { directory: currentLog.directory, sessionId: currentLog.identity.sessionId, checkpointEvery, timeoutMs }, resume: previous } : {}),
      // Widgets : la façade `ui` et sa consigne ne vont qu'à un moteur qui les demande ; le lanceur de la GUI le fait.
      ...(widgets ? { widgets: true } : {}),
      ...(bot ? { extension: bot } : {}),
      ...(serve && !bot && pluginProfile && isAbsolute(pluginProfile) && isAbsolute(authDirectory)
        && resolve(pluginProfile) === resolve(authDirectory) ? { pluginProfile } : {}),
      teamReminderEvery: process.env.HARNESS_TEAM_REMINDER_EVERY?.trim() ? Number(process.env.HARNESS_TEAM_REMINDER_EVERY) : undefined,
      ...(terminal && ui ? { onWorkerClosing: (agent, agentId, runtime) => ui.captureWorkerVariables(agent, agentId, runtime, signal) }
        : pythons ? { onWorkerClosing: (agent, agentId, runtime) => pythons!.capture(agentId, agent, runtime, signal) } : {}),
      onTrace(event) {
        currentLog.onTrace(event); ui?.trace(event); hub?.onTrace(event);
        if (event.type === "session_resumed") complete = Array.isArray(event.failed) && !event.failed.length
          && !event.widgetsLost && !event.widgetHandlersLost && !event.compactionArchive;
        if (event.type === "agent_created" && ((!chat && !serve) || debug)) diagnostic(`[reasoning] agent=${event.agentId} model=${event.model} requested=${event.requestedThinkingLevel} effective=${event.effectiveThinkingLevel}${event.thinkingLimitation ? ` limitation=${event.thinkingLimitation}` : ""}`);
      },
      onAgent(agent, agentId, runtime) {
        currentLog.onAgent(agent, agentId);
        ui?.attach(agent, agentId, runtime);
        hub?.onAgent(agent, agentId, runtime);
        pythons?.attach(agentId, agent, runtime);
      } });
    if (expected && !complete) throw new AgentRunError("Some saved state could not be restored. Resume explicitly to review it before sending.");
    if ((!chat && !serve) || debug) diagnostic(`[model] ${session.agent.state.model.provider}/${session.agent.state.model.id}`);
    if (!chat && !serve) session.user.connect(event => {
      process.stderr.write(terminalText(currentLog.mask(renderUserEvent(event))) + "\n");
    }, false);
    ui?.showJournal(currentLog.identity.sessionId, currentLog.directory, debug);
    if ((!chat && !serve) || debug) unsubscribe = session.agent.subscribe(event => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        const { usage } = event.message;
        diagnostic(`[usage] model=${event.message.model} input=${usage.input} output=${usage.output} cacheRead=${usage.cacheRead}`);
      }
      if (event.type === "tool_execution_start") diagnostic(`[tool] ${event.toolName} id=${event.toolCallId}`);
      if (event.type === "tool_execution_end") diagnostic(`[tool finished] id=${event.toolCallId} error=${event.isError}`);
    });
    return session;
  };
  let stopServer: ((reason: string) => Promise<void>) | undefined;
  try {
    session = await createSession(controller.signal);
    if (chat) await runChat(session, { input: process.stdin, output: process.stdout, diagnostics: process.stderr,
      terminal, signal: controller.signal, onInterrupt: cancel, ui, createSession, modelAccess: access, authStorageNotice,
      verifyAccess: terminal ? access.verifyAccess : undefined,
      initialChatGPT: chatGPT && !resumedModel && !preferences.model,
      onConfigurationChange(current) { selector = `${current.agent.state.model.provider}/${current.agent.state.model.id}`; effort = current.thinking.requestedThinkingLevel; advisor = current.advisor; } });
    else if (serve) {
      const engineLog = log!;
      diagnostic("Checking access…");
      const check = invalidModel ? { state: "missing" as const, note: invalidModel }
        : await access.verifyAccess(session.agent.state.model, controller.signal);
      diagnostic({ verified: "Ready", unverified: "Ready (access unverified)", denied: "Access denied", missing: "Access not configured" }[check.state]);
      if (check.note) diagnostic(engineLog.mask(check.note));
      // Ollama connecté mais éteint : sa raison dit quoi faire, une nouvelle connexion n'y changerait rien.
      const unavailableReason = check.state === "missing" || check.state === "denied"
        ? selector.startsWith("ollama/") && check.note ? check.note : "Model access unavailable. Connect a provider with /login or in the web settings." : undefined;
      const { startEngineServer } = await import("./engine/server.ts");
      controller.signal.throwIfAborted();
      bot?.unavailable(unavailableReason && `${engineLog.mask(check.note ?? "Model access unavailable.")} Fix it in the settings, then restart this bot.`);
      hub!.bindSession(session, unavailableReason);
      const { createEngineControl } = await import("./engine/control.ts");
      const coordinated = session;
      hub!.bindCoordination(() => coordinated.coordination());
      hub!.bindContext(() => coordinated.context());
      hub!.bindProviderUsage(() => access.readProviderUsage());
      hub!.bindBranches(coordinated);
      hub!.bindControl(createEngineControl({ access, sandbox, routingHome: homedir(), session: () => session, authDirectory, authStorageNotice, signal: controller.signal,
        defaultSelector: parsed.model || process.env.PI_MODEL?.trim() || resumedModel, check }));
      const server = await startEngineServer(hub!, engineLog, serve).catch(error => {
        const code = (error as NodeJS.ErrnoException).code;
        throw new AgentRunError(`Could not start the engine${code && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : ""}.`);
      });
      stopServer = server.close;
      process.stdout.write(`Engine listening on ${server.url}\nConnection file: ${server.path}\n`);
      // Sans Python, un bot reste ouvert et n'entend plus rien. Sorti, le service le relance avec sa conversation.
      const listening = hub!, deaf = bot && setInterval(() => { if (coordinated.closed) void listening.waitForTurn().then(() => { controller.abort(); }); }, 1000);
      if (!controller.signal.aborted) await once(controller.signal, "abort");
      clearInterval(deaf);
    } else {
      const answer = await session.run(prompt, controller.signal);
      if (!controller.signal.aborted) process.stdout.write(`${answer}\n`);
    }
  } catch (error) {
    outcome = controller.signal.aborted ? "cancelled" : "error";
    if (!serve || !controller.signal.aborted) {
      log?.error((error instanceof AgentRunError || error instanceof SessionLogError) ? error.message : "Run failed (raw diagnostic omitted).");
      throw error;
    }
  } finally {
    try {
      unsubscribe?.();
      try { await session?.close(); } finally { if (hub) await hub.waitForTurn(); }
    } catch (error) {
      outcome = "error";
      log?.error("Could not close the session.");
      throw error;
    } finally {
      try { log?.finish(outcome === "error" ? "error" : controller.signal.aborted ? "cancelled" : outcome); }
      finally {
        try {
          if (stopServer) await stopServer("Engine shutting down.");
          else hub?.close("Engine shutting down.");
        }
        finally {
          ui?.close();
          process.off("SIGINT", interrupt);
          process.off("SIGTERM", terminate);
          if (serve?.stopWithStdin) process.stdin.off("end", ownerGone).off("close", ownerGone).destroy();
          if (signalExitCode) process.exitCode = signalExitCode;
        }
      }
    }
  }
}

try { await main(); }
catch (error) {
  if (!(process.argv.includes("--chat") && [129, 130, 143].includes(Number(process.exitCode)))) process.stderr.write(`[error] ${(error instanceof AgentRunError || error instanceof SessionLogError) ? error.message : "Run failed. Check your configuration and network."}\n`);
  process.exitCode ||= 1;
}
