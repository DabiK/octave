import { randomUUID } from "node:crypto";
import type { Terminal } from "@earendil-works/pi-tui";
import type { Readable, Writable } from "node:stream";
import { parseAnswer, renderUserEvent } from "../user-channel.ts";
import { renderChatAnswer } from "../chat.ts";
import { CHAT_COMMANDS, CHAT_KEYS } from "../chat-commands.ts";
import { ChatUsage } from "../chat-usage.ts";
import { ChatUI } from "../chat-ui.ts";
import type { ChatAgent, ChatAgentEvent } from "../chat-ui.ts";
import type { SessionEvent } from "../session-log.ts";
import { openEngineConnection } from "./connection.ts";
import type { EngineSocketFactory } from "./connection.ts";
import type { EngineInfo } from "./discovery.ts";
import type { EngineActivity, EngineMessage } from "./protocol.ts";

const localCommands = new Set(["/vars", "/model", "/effort", "/advisor", "/login", "/logout", "/new", "/compact", "/skills", "/session"]);
const alternative = "Use npm run chat or restart the engine to change its configuration.";
const commands = CHAT_COMMANDS.filter(({ name }) => !localCommands.has(`/${name}`)).map(command =>
  command.name === "exit" ? { ...command, description: "Exit the TUI and leave the engine running" } : command);
const help = [...CHAT_KEYS, "Exiting the TUI leaves the engine running.", "",
  ...commands.map(({ name, description }) => `/${name} — ${description}`),
  `${[...localCommands].join(", ")} are unavailable in attached mode. ${alternative}`].join("\n");

type AgentListener = (event: ChatAgentEvent) => void;
interface SignalSource {
  on(signal: NodeJS.Signals, listener: () => void): void;
  off(signal: NodeJS.Signals, listener: () => void): void;
}

function fakeAgent(model: string) {
  const slash = model.indexOf("/");
  const state = { model: slash < 0 ? { provider: "", id: model } : { provider: model.slice(0, slash), id: model.slice(slash + 1) } };
  let listener: AgentListener | undefined;
  const agent: ChatAgent = { state, subscribe(next) { listener = next; return () => { if (listener === next) listener = undefined; }; } };
  return { agent, emit(event: ChatAgentEvent) { listener?.(event); } };
}

function journalText(value: unknown, forceExcerpt = false): string | undefined {
  const excerpt = value as { text?: unknown; truncated?: unknown } | undefined;
  if (typeof excerpt?.text !== "string") return;
  return forceExcerpt || excerpt.truncated === true ? `${excerpt.text}\n[Log excerpt]` : excerpt.text;
}

export async function runEngineTui(info: EngineInfo, options: {
  input?: Readable; output?: Writable; terminalAdapter?: Terminal; createSocket?: EngineSocketFactory;
  signals?: SignalSource;
} = {}): Promise<number> {
  const input = options.input ?? process.stdin;
  const signals = options.signals ?? process;
  const agents = new Map<string, ReturnType<typeof fakeAgent>>();
  const models = new Map<string, string>();
  const shown = new Set<string>();
  let turn: { id: string | null; begun?: boolean; assistant?: string; failure?: string } | undefined;
  let activity: EngineActivity = "idle", initialActivity: EngineActivity = "idle";
  let live = false, rejoining = false, finished = false, exitCode = 0, nextId = 0;
  let connection: ReturnType<typeof openEngineConnection> | undefined;
  let unconfirmed: { id: string; text: string } | undefined;

  // Le journal couvre aussi le rattrapage après coupure. Les messages Pi en
  // direct servent uniquement à afficher le texte, jamais à recompter un appel.
  const journalUsage = new ChatUsage();
  const ui = new ChatUI({ journalUsage, output: options.output ?? process.stdout, terminal: true, terminalAdapter: options.terminalAdapter,
    commands, onInterrupt: finish, interruptPendingTurn() {
      if (activity !== "turn") return false;
      interrupt();
      return true;
    }, onCommand(command) {
      if (command === "/exit" || command === "/quit") finish(0);
      else if (/^\/answer(?:\s|$)/.test(command)) {
        const answer = parseAnswer(command);
        if (!live || !connection?.send({ type: "answer", id: "answer-" + ++nextId, ...answer })) throw new Error("Engine connection unavailable.");
      }
      else if (/^\/steer(?:\s|$)/.test(command)) {
        if (!live || !connection?.send({ type: "steer", id: "steer-" + ++nextId, text: command.slice(6).trim() })) ui.note("Engine connection unavailable.");
      }
      else if (command === "/help") ui.showView("Octave help · attached mode", help);
      else {
        const name = command.split(/\s+/, 1)[0]!;
        if (!localCommands.has(name)) return false;
        ui.note(`${name} is unavailable in attached mode. ${alternative}`);
      }
      return true;
    } });

  function finish(code: number): void {
    if (finished) return;
    exitCode = code; finished = true; connection?.close(); ui.endInput();
  }
  function endInput(): void { ui.endInput(); }
  function interrupt(): void {
    if (!live || !connection?.send({ type: "interrupt", id: String(++nextId) })) ui.note("Engine connection unavailable.");
  }
  function signalInterrupt(): void { ui.handleInterrupt(); }
  function signalTerminate(): void { finish(143); }
  function signalHangup(): void { finish(129); }
  function begin(prompt?: string): void {
    turn ??= { id: null };
    if (turn.begun) return;
    turn.begun = true;
    ui.beginTurn(prompt, interrupt);
  }
  function finishFromJournal(): void {
    if (!turn) return;
    const { assistant, failure, begun } = turn;
    turn = undefined;
    if (failure) ui.failTurn(failure);
    else if (assistant) ui.finishTurn(assistant);
    else if (begun) ui.failTurn("Did not receive the end of the turn.");
  }
  function agent(id: string) {
    let source = agents.get(id);
    if (!source) {
      source = fakeAgent(models.get(id) ?? "");
      agents.set(id, source);
      ui.attach(source.agent, id);
    }
    return source;
  }
  function eventReceived(event: SessionEvent): void {
    const { agentId: id, type, data, turnId } = event;
    if (id && ["agent_created", "agent_configured", "worker_created"].includes(type) && typeof data.model === "string") {
      models.set(id, data.model);
      if (!live && id === "main" && type === "agent_configured") ui.trace({ ...data, type, agentId: id });
    }
    if (type === "worker_created" && !live) {
      ui.note(`Delegation → ${data.name ?? id} · ${data.model ?? ""}\n${journalText(data.objective) ?? ""}`);
    }
    if (type === "agent_settled" && id && id !== "main" && !live) { agents.delete(id); models.delete(id); }
    if (type === "resume_saved" || type === "resume_checkpoint" || type === "resume_save_failed") {
      ui.trace({ ...data, type });
      return;
    }
    if (type === "request_accepted" && unconfirmed && data.requestId === unconfirmed.id) unconfirmed = undefined;
    if (type === "session_resumed") { ui.showResume(data); return; }
    if (type === "assistant_message") journalUsage.add(data.usage, id ?? "main", data.stopReason);
    if (id !== "main") {
      // Le bilan compte aussi les synthèses des enfants ; celles du principal passent par `ui.trace`.
      if ((type === "compaction_finished" || type === "compaction_refused") && typeof data.durationMs === "number") {
        journalUsage.add(data.usage, id ?? "main", data.usagePartial ? "error" : journalText(data.reason));
      }
      return;
    }
    if (type === "context_gauge" || type === "compaction_finished" || type === "compaction_refused") {
      ui.trace({ ...data, type, agentId: id, reason: journalText(data.reason) ?? data.reason });
      return;
    }
    if (type === "turn_started") {
      if (turn?.begun && (live || turn.id === null)) turn.id ??= turnId;
      else if (turn?.id !== turnId) { finishFromJournal(); turn = { id: turnId }; }
      journalUsage.begin();
      if (live) activity = "turn";
      if (data.origin === "btw") {
        if (live && !turn?.begun) begin();
        ui.note("Reply requested via BTW.");
      }
    } else if (type === "widget_wake") {
      // Tour ouvert par un widget que l'agent a choisi pour le réveiller : aucun message de la personne à montrer.
      if (live && !turn?.begun) begin();
      ui.note("A widget started this turn without a message from you.");
    } else if (type === "event_wake") {
      // Horaire ou source externe : l'hôte a ouvert le tour, le journal n'en donne que l'id et la source.
      if (live && !turn?.begun) begin();
      ui.note("A scheduled or external event started this turn without a message from you.");
    } else if (type === "user_message") {
      const prompt = journalText(data.excerpt);
      if (prompt === undefined) return;
      if (live && !turn?.begun) begin(prompt);
      else ui.showUserMessage(prompt);
    } else if (type === "assistant_message" && turn && (turn.id === turnId || (live && turn.begun))) {
      turn.assistant = journalText(data.excerpt, true);
    } else if (type === "turn_failed") {
      if (turn?.id !== turnId && !turn?.begun) { finishFromJournal(); turn = { id: turnId }; }
      turn ??= { id: turnId };
      turn.failure = journalText(data.reason);
    } else if (type === "turn_settled") {
      if (typeof data.durationMs === "number") journalUsage.durationMs = data.durationMs;
      if (live && data.reusable === false) activity = "closed";
    }
  }
  function receive(message: EngineMessage): void {
    switch (message.type) {
      case "user": ui.note(renderUserEvent(message.event)); break;
      case "hello":
        initialActivity = message.activity;
        models.set("main", message.model);
        agent("main");
        break;
      case "event": eventReceived(message.event); break;
      case "live":
        live = true;
        activity = initialActivity;
        if (activity === "turn") begin();
        else {
          finishFromJournal();
          ui.setReadyStatus(activity === "closed" ? "Session closed" : "Ready");
        }
        if (rejoining) { ui.note("Engine connection restored."); rejoining = false; }
        break;
      case "agent": agent(message.agentId).emit(message.event); break;
      case "trace":
        if (message.event.type === "context_gauge" || message.event.type === "compaction_finished" || message.event.type === "compaction_refused") break;
        if (message.event.omitted === true) break;
        ui.trace(message.event);
        if (message.event.type === "agent_settled" && typeof message.event.agentId === "string" && message.event.agentId !== "main") {
          agents.delete(message.event.agentId); models.delete(message.event.agentId);
        }
        break;
      case "result":
        if (shown.has(message.turnId)) break;
        shown.add(message.turnId);
        if (turn?.id && turn.id !== message.turnId && !turn.begun) finishFromJournal();
        if (message.ok) ui.finishTurn(renderChatAnswer(message.text, message.task), message.task);
        else ui.failTurn(message.reason);
        turn = undefined;
        if (live && activity !== "closed") activity = "idle";
        if (live && activity === "closed") ui.setReadyStatus("Session closed");
        break;
      case "ack":
        if (unconfirmed?.id === message.id) unconfirmed = undefined;
        if (!message.ok) ui.note(message.reason);
        else if (message.id.startsWith("steer-")) ui.note("Steering queued for the next decision.");
        break;
      case "error": ui.note(message.reason); break;
      case "closing": ui.note(message.reason); finish(0); break;
    }
  }

  ui.setReadyStatus("Connecting to engine…");
  ui.start("");
  signals.on("SIGINT", signalInterrupt);
  signals.on("SIGTERM", signalTerminate);
  signals.on("SIGHUP", signalHangup);
  input.once("end", endInput);
  input.once("close", endInput);
  if (input.readableEnded || input.destroyed) endInput();
  try {
    connection = openEngineConnection(info, { receive, note: text => ui.note(text), createSocket: options.createSocket,
      disconnected() {
        live = false;
        rejoining = true;
        if (unconfirmed) ui.note(`Send unconfirmed · ${unconfirmed.id}. Resending the same message will reuse this key.`);
        ui.resetAgentStreams();
      }, failed: () => finish(1) });
    for await (const line of ui.messages()) {
      if (finished) break;
      if (typeof line !== "string" || !line.trim()) continue;
      if (line.trimStart().startsWith("/")) ui.note("Unknown command. Type /help for help.");
      else if (!live) ui.note("Engine connection unavailable.");
      else {
        if (unconfirmed?.text !== line) unconfirmed = { id: randomUUID(), text: line };
        if (!connection.send({ type: "send", ...unconfirmed })) ui.note("Engine connection unavailable.");
      }
    }
  } finally {
    connection?.close();
    signals.off("SIGINT", signalInterrupt);
    signals.off("SIGTERM", signalTerminate);
    signals.off("SIGHUP", signalHangup);
    input.off("end", endInput); input.off("close", endInput); input.pause();
    ui.close();
  }
  return exitCode;
}
