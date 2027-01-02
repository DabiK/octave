import { publicValue } from "../../../src/public-value.ts";
import { stepTitle } from "../../../src/step-title.ts";
import { hasProse } from "./steps.ts";
// Réduit les trames du moteur en état d'affichage. Fonction pure du couple (état, trame) : elle modifie l'état reçu
// et le rend, sans horloge ni accès au navigateur. Les durées viennent du champ `at` du journal.
import { withinWindow } from "../lib/context.ts";
import { contextGauge, isFields } from "../protocol/frames.ts";
import type { Fields, Frame, JournalEvent, ProviderAccess, TaskResult, UserEvent, WidgetFrame } from "../protocol/frames.ts";
import { initialState } from "./state.ts";
import type { AgentInfo, AgentStatus, AppState, Cell, ThreadItem } from "./state.ts";

const str = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
const excerpt = (value: unknown): { text: string; truncated: boolean } | undefined =>
  isFields(value) && typeof value.text === "string" ? { text: value.text, truncated: value.truncated === true } : undefined;
const key = (state: AppState, prefix: string) => `${prefix}${++state.nextKey}`;
const pair = (agentId: string, id: string) => `${agentId}\u0000${id}`;

/** Corps lisible d'une réponse : celui de la remise structurée quand il y en a une, comme le fait la TUI. */
export function answerText(text: string, task?: TaskResult): string {
  if (!task) return text;
  const artifact = task.artifact;
  const body = isFields(artifact) ? artifact.answer ?? artifact.source ?? artifact : artifact;
  if (typeof body === "string") return body;
  try { return JSON.stringify(body, null, 2) ?? text; } catch { return text; }
}

/** Étiquette d'une cellule : son premier commentaire, sinon sa première instruction. */
export function cellLabel(code: string | undefined): string {
  if (!code) return "";
  const comment = /^[ \t]*#[ \t]*(\S[^\r\n]*)/m.exec(code)?.[1];
  const instruction = code.split(/\r?\n/).find(line => line.trim() && !line.trimStart().startsWith("#"));
  const label = (comment ?? instruction ?? "").replace(/\s+/g, " ").trim();
  return label.length > 72 ? `${label.slice(0, 71).trimEnd()}…` : label;
}

function agent(state: AppState, id: string): AgentInfo {
  let info = state.agents[id];
  if (!info) {
    info = { id, name: id === "main" ? "session" : id, parentId: id === "main" ? null : "main", kind: id === "main" ? "main" : "spawn",
      model: "", depth: id === "main" ? 0 : 1, status: "running", objective: "", cells: 0 };
    state.agents[id] = info;
    state.agentOrder.push(id);
  }
  return info;
}

/** Fil où écrire pour un agent : celui du principal, ou la conversation du sous-agent. */
function lineOf(state: AppState, agentId: string): ThreadItem[] {
  if (agentId === "main") return state.thread;
  return state.conversations[agentId] ??= [];
}

/** Réflexion lisible d'un message relayé en direct : blocs non masqués et non vides, joints par un saut de paragraphe. */
function liveThinking(message: unknown): string {
  if (!isFields(message) || message.role !== "assistant" || !Array.isArray(message.content)) return "";
  return message.content.flatMap(block => isFields(block) && block.type === "thinking" && block.redacted !== true
    && typeof block.thinking === "string" && block.thinking.trim() ? [block.thinking] : []).join("\n\n");
}

/**
 * Suit la réflexion du message en cours d'un agent. Une section par message, placée où le message a commencé :
 * le journal peut publier la réponse avant que le direct ne livre la fin du message.
 */
function thinkingFrame(state: AppState, agentId: string, type: string, message: unknown): void {
  if (type === "message_start") {
    if (isFields(message) && message.role !== "assistant") return;
    endThinking(state, agentId);
    state.thinking[agentId] = { at: (agentId === "main" ? state.thread : state.conversations[agentId])?.length ?? 0 };
  }
  const text = liveThinking(message);
  const current = state.thinking[agentId];
  if (text) {
    const line = lineOf(state, agentId);
    const item = current?.item, title = stepTitle(text);
    if (item) { item.text = text; item.title = title; item.live = true; item.partial = false; }
    else {
      const section: ThreadItem = { kind: "thinking", key: key(state, "t"), text, title, live: true };
      const at = Math.min(current?.at ?? line.length, line.length);
      line.splice(at, 0, section);
      state.thinking[agentId] = { at, item: section };
    }
  }
  if (type !== "message_end") return;
  endThinking(state, agentId);
  // Le journal vient d'inscrire la fin de ce message : son titre, rendu après une coupure, serait un doublon.
  state.named[agentId] = state.lastSeq;
}

/**
 * Étape dont la page n'a pas vu la fin du message : son nom arrive seul, là où ce message a commencé. Une section figée par la coupure
 * le reçoit à la place de son titre inachevé, et garde la prose déjà lue. Un titre nul marque une étape sans nom, pour que ses cellules
 * ne se rangent pas sous la précédente. Un message encore en cours continue en direct ; s'il n'a rien donné à lire, sa place est retenue.
 */
function missedStep(state: AppState, { agentId, seq, title, open: running }: Extract<Frame, { type: "step_title" }>): void {
  const open = running === true;
  if (title === undefined) { state.thinking[agentId] ??= { at: (agentId === "main" ? state.thread : state.conversations[agentId])?.length ?? 0 }; return; }
  if (!open) {
    if (seq <= (state.named[agentId] ?? 0)) return;
    state.named[agentId] = seq;
  }
  const line = lineOf(state, agentId), current = state.thinking[agentId], at = Math.min(current?.at ?? line.length, line.length);
  const item: Extract<ThreadItem, { kind: "thinking" }> = current?.item ?? { kind: "thinking", key: key(state, "t"), text: "", live: open };
  if (!current?.item) line.splice(at, 0, item);
  const seen = item.text.replace(/(^|\n)\*\*[^*\n]*\*?$/, "$1").trimEnd();
  item.text = title === null || stepTitle(seen) === title ? seen : [seen, `**${title}**`].filter(Boolean).join("\n\n");
  item.title = title ?? undefined;
  item.live = open;
  item.partial = hasProse(item);
  if (open) state.thinking[agentId] = { at, item };
  else delete state.thinking[agentId];
}

/** Clôt la section en cours d'un agent : fin de son message, de son travail ou du tour. */
function endThinking(state: AppState, agentId: string): void {
  const current = state.thinking[agentId];
  delete state.thinking[agentId];
  if (current?.item) current.item.live = false;
}

/** `host` : cellule lancée par l'hôte hors de tout appel d'outil (amorçage du runtime). Elle reste hors du fil. */
function newCell(state: AppState, event: JournalEvent, agentId: string, host = false): Cell {
  // Seules les cellules écrites par un agent sont numérotées : le numéro suit ce que l'utilisateur voit dans le fil.
  const cell: Cell = { key: key(state, "c"), number: host ? 0 : ++state.cellCount, agentId, turnId: event.turnId, host, label: "", codeTruncated: false,
    status: "running", startedAt: event.at, output: "unseen", outputs: {}, outputTruncated: false, received: {} };
  state.cells[cell.key] = cell;
  state.cellOrder.push(cell.key);
  state.running.add(cell);
  // Le compteur d'un agent suit le même décompte que l'onglet Cellules : sans les cellules d'amorçage.
  if (!host) agent(state, agentId).cells++;
  if (!host) lineOf(state, agentId).push({ kind: "cell", key: key(state, "t"), cell: cell.key });
  return cell;
}
function setCode(cell: Cell, value: unknown): void {
  const code = excerpt(value);
  if (!code || cell.code !== undefined) return;
  cell.code = code.text;
  cell.codeTruncated = code.truncated;
  cell.label = cellLabel(code.text);
}
function byTool(state: AppState, agentId: string, data: Fields): Cell | undefined {
  const id = str(data.toolCallId);
  return id === undefined ? undefined : state.cells[state.byTool[pair(agentId, id)] ?? ""];
}
function byCell(state: AppState, agentId: string, cellId: unknown): Cell | undefined {
  return typeof cellId === "string" ? state.cells[state.byCell[pair(agentId, cellId)] ?? ""] : undefined;
}
/** Le widget se place sous la cellule qui l'a créé, après les widgets déjà rangés là ; sans cellule connue, en fin de fil. */
function placeWidget(state: AppState, id: string, agentId: string, cellId: unknown): void {
  const line = lineOf(state, agentId);
  if (line.some(item => item.kind === "widget" && item.id === id)) return;
  const item: ThreadItem = { kind: "widget", key: key(state, "t"), id };
  const cell = byCell(state, agentId, cellId);
  let index = cell ? line.findIndex(entry => entry.kind === "cell" && entry.cell === cell.key) : -1;
  if (index < 0) { line.push(item); return; }
  while (line[index + 1]?.kind === "widget") index++;
  line.splice(index + 1, 0, item);
}

function widgetFrame(state: AppState, frame: WidgetFrame): void {
  if (frame.op === "open") {
    const { widget } = frame, before = state.widgets[widget.id];
    // Renvoyé après une coupure, un widget garde l'épinglage choisi dans la page, sauf si l'agent a changé le sien entre-temps.
    const pinned = before?.enginePinned === widget.pinned ? before.pinned : widget.pinned;
    state.widgets[widget.id] = { id: widget.id, agentId: widget.agentId, cellId: widget.cellId, title: widget.title, html: widget.html, data: widget.data,
      version: widget.version, pinned, enginePinned: widget.pinned, phase: "open" };
    placeWidget(state, widget.id, widget.agentId, widget.cellId);
    return;
  }
  const widget = state.widgets[frame.id];
  if (!widget) return;
  if (frame.op === "data") { if (frame.version > widget.version) { widget.data = frame.data; widget.version = frame.version; } }
  else if (frame.op === "pin") widget.pinned = widget.enginePinned = frame.pinned;
  else { widget.phase = "closed"; widget.html = ""; widget.data = null; widget.pinned = false; }
}

function endCell(state: AppState, cell: Cell | undefined, status: Cell["status"], at: string): void {
  if (!cell || cell.status !== "running") return;
  cell.status = status;
  cell.endedAt = at;
  state.running.delete(cell);
}

function readHandoff(info: AgentInfo, result: unknown) {
  if (!isFields(result)) return;
  if (typeof result.status === "string") info.resultStatus = result.status;
  if (Array.isArray(result.checks)) info.checks = result.checks.filter(item => typeof item === "string");
  if (Array.isArray(result.remaining)) info.remaining = result.remaining.filter(item => typeof item === "string");
  if (info.id !== "main" && Object.hasOwn(result, "artifact")) {
    info.artifact = result.artifact;
    delete info.resultUnavailable;
  }
}

function endRequest(state: AppState, info: AgentInfo, at: string) {
  if (info.endedAt) return;
  info.endedAt = at;
  if (!state.replaying) state.lastSettledAgent = info.id;
}

function journal(state: AppState, event: JournalEvent): void {
  if (event.seq <= state.lastSeq) return;
  state.lastSeq = event.seq;
  const { type, data, turnId } = event, agentId = event.agentId ?? "main", main = agentId === "main";
  const session = state.session;
  switch (type) {
    case "session_started":
      if (session && typeof data.cwd === "string") session.cwd = data.cwd;
      if (session && typeof data.resumedFrom === "string" && data.resumedFrom) session.resumedFrom = data.resumedFrom;
      break;
    // Le journal ne garde que le nom et la taille : la page le place, le contenu viendra du moteur s'il vit encore.
    case "widget_shown": {
      const id = str(data.widgetId);
      if (!id) break;
      state.widgets[id] ??= { id, agentId, cellId: str(data.cellId) ?? null, title: excerpt(data.title)?.text || "Widget", html: "", data: null, version: 0, pinned: false, phase: "lost" };
      placeWidget(state, id, agentId, data.cellId);
      break;
    }
    case "resume_checkpoint":
    case "resume_saved":
      if (session) session.save = `Save ${data.state === "complete" ? "complete" : "partial"} · turn ${Number(data.turns) || 0}`;
      break;
    case "resume_save_failed":
      if (session && !data.transcriptSaved) session.save = `Save failed · last saved turn ${Number(data.turns) || 0}`;
      state.thread.push(data.transcriptSaved
        ? { kind: "note", key: key(state, "t"), text: "Conversation saved. Python snapshot unavailable.", quiet: true }
        : { kind: "note", key: key(state, "t"), text: `Save failed. Last saved turn · ${Number(data.turns) || 0}.` });
      break;
    case "session_resumed": {
      if (session && typeof data.from === "string" && data.from) session.resumedFrom = data.from;
      if (typeof data.warning === "string") state.thread.push({ kind: "note", key: key(state, "t"), text: data.warning });
      // Ce que la reprise a rechargé : la conversation, puis les variables du Python relancé (`python: null` : copie absente).
      const count = (value: unknown, word: string, agreed = "") => {
        const n = Number(value) || 0;
        return `${n} ${word}${n !== 1 ? "s" : ""}${agreed ? ` ${agreed}` : ""}`;
      };
      const failed = Array.isArray(data.failed) ? data.failed.length : 0;
      const python = data.python === null ? " · Python restarted. Variables could not be restored because the last save could not copy them"
        : data.python === "python" ? ` · Python restarted, ${count(data.restored, "variable", "restored")}${failed ? `, ${failed} not restored` : ""}`
        : "";
      const widgets = typeof data.widgets === "number" && data.widgets > 0 ? `, ${count(data.widgets, "widget", "reopened")}` : "";
      state.thread.push({ kind: "note", key: key(state, "t"), text: `Session resumed · ${count(data.turns, "turn")} and ${count(data.messages, "message")} recovered${widgets}${python}.` });
      break;
    }
    case "agent_created": case "agent_configured": {
      const info = agent(state, agentId);
      if (typeof data.model === "string") info.model = data.model;
      if (main && session && typeof data.effectiveThinkingLevel === "string") session.effort = data.effectiveThinkingLevel;
      break;
    }
    case "worker_created": {
      const info = agent(state, agentId);
      info.name = str(data.name) ?? agentId;
      info.parentId = str(data.parentAgentId) ?? "main";
      info.kind = data.kind === "fork" ? "fork" : "spawn";
      info.model = str(data.model) ?? info.model;
      info.depth = typeof data.depth === "number" ? data.depth : 1;
      info.objective = excerpt(data.objective)?.text ?? "";
      info.status = "running";
      lineOf(state, info.parentId ?? "main").push({ kind: "delegation", key: key(state, "t"), agentId });
      break;
    }
    case "task_finished": {
      const info = agent(state, agentId), result = excerpt(data.result);
      info.resultStatus = str(data.status) ?? info.resultStatus;
      if (result && !result.truncated) {
        try { readHandoff(info, JSON.parse(result.text)); }
        catch { /* Un extrait illisible ne remplace pas une remise reçue en direct. */ }
      }
      if (!main && info.resultStatus) {
        if (info.artifact === undefined) info.resultUnavailable = true;
        endRequest(state, info, event.at);
      }
      break;
    }
    case "model_retry": {
      const { attempt, maxRetries, delayMs } = data, category = str(data.category);
      if (typeof attempt !== "number" || typeof maxRetries !== "number" || typeof delayMs !== "number" || !category) break;
      agent(state, agentId).retry = { attempt, maxRetries, delayMs, category, ...(typeof data.httpStatus === "number" ? { status: data.httpStatus } : {}) };
      break;
    }
    // Un nouvel appel au modèle clôt l'attente du précédent (une compaction ne se termine par aucun message d'assistant).
    // Il clôt aussi la réflexion du message précédent : rien d'un nouvel appel ne doit s'écrire dans sa section.
    case "model_started": {
      endThinking(state, agentId);
      const info = state.agents[agentId];
      if (info) delete info.retry;
      if (main) state.replied = false;
      // Un rappel peut prolonger une réponse libre sans nouvelle consigne du parent.
      if (!main && info?.status === "running" && info.endedAt && !info.resultStatus) {
        delete info.endedAt;
        if (state.lastSettledAgent === agentId) delete state.lastSettledAgent;
      }
      break;
    }
    case "agent_settled": {
      for (const cell of state.running) if (cell.agentId === agentId) endCell(state, cell, "interrupted", event.at);
      delete state.streaming[agentId];
      endThinking(state, agentId);
      if (state.agents[agentId]) delete state.agents[agentId]!.retry;
      if (main) break;
      const info = agent(state, agentId), status = str(data.status);
      const error = excerpt(data.error)?.text;
      if (error) info.error = error;
      endRequest(state, info, event.at);
      info.status = status === "error" || status === "cancelled" ? status : "done";
      if (typeof data.durationMs === "number") info.durationMs = data.durationMs;
      info.resultStatus = str(data.resultStatus) ?? info.resultStatus;
      lineOf(state, info.parentId ?? "main").push({ kind: "handoff", key: key(state, "t"), agentId });
      break;
    }
    case "turn_started":
      if (main && data.origin === "btw") state.thread.push({ kind: "wake", key: key(state, "t"), turnId, widgets: [], origin: "btw" });
      if (main && session && !state.replaying && session.activity !== "closed") session.activity = "turn";
      break;
    case "turn_settled":
      if (!main) break;
      endThinking(state, "main");
      if (state.agents.main) delete state.agents.main.retry;
      for (const cell of state.running) if (cell.agentId === "main" && (!cell.background || data.reusable === false)) endCell(state, cell, "interrupted", event.at);
      if (session && !state.replaying && data.reusable === false) session.activity = "closed";
      // Un arrêt qui a coûté la session (Python tué) n'est plus une simple interruption : la raison retenue s'affiche.
      if (data.reusable === false && turnId !== null && state.interrupted[turnId] !== undefined) {
        const reason = state.interrupted[turnId]!;
        const line = state.thread.findLast(item => item.kind === "interrupted" && item.turnId === turnId);
        if (line?.kind === "interrupted") line.lost = true;
        delete state.interrupted[turnId];
        if (reason) failure(state, turnId, reason, true);
      }
      break;
    case "turn_interrupted":
      if (!main) break;
      if (turnId !== null) state.interrupted[turnId] ??= "";
      state.thread.push({ kind: "interrupted", key: key(state, "t"), turnId });
      break;
    case "turn_failed":
      if (main) failure(state, turnId ?? `seq:${event.seq}`, excerpt(data.reason)?.text ?? "Turn failed.", false);
      break;
    case "session_finished":
      if (session) session.activity = "closed";
      for (const cell of state.running) endCell(state, cell, "interrupted", event.at);
      break;
    // Tour réveillé par des widgets : l'hôte l'a ouvert, la personne n'a rien écrit. Il ne titre pas la session.
    case "widget_wake": {
      if (!main || !Array.isArray(data.widgets)) break;
      const widgets = data.widgets.flatMap(entry => isFields(entry) && typeof entry.widgetId === "string"
        ? [{ id: entry.widgetId, events: typeof entry.events === "number" ? entry.events : 0 }] : []);
      if (widgets.length) state.thread.push({ kind: "wake", key: key(state, "t"), turnId, widgets });
      break;
    }
    // Tour ouvert par un horaire, un objectif ou une source externe : même règle.
    case "event_wake": {
      if (!main || !Array.isArray(data.events)) break;
      const events = data.events.flatMap(entry => isFields(entry) && typeof entry.eventId === "string" && typeof entry.source === "string" ? [{ id: entry.eventId, source: entry.source }] : []);
      if (events.length) state.thread.push({ kind: "wake", key: key(state, "t"), turnId, widgets: [], events });
      break;
    }
    case "user_message": {
      const message = excerpt(data.excerpt);
      if (!message) break;
      if (!main) {
        const info = state.agents[agentId], line = lineOf(state, agentId);
        // task.follow_up réutilise le même identifiant. La remise précédente reste à sa place dans le fil.
        if (info?.endedAt) {
          if (info.resultStatus) line.push({ kind: "agent-result", key: key(state, "t"), agent: { ...info, status: "done" } });
          delete info.endedAt;
          delete info.artifact;
          delete info.checks;
          delete info.remaining;
          delete info.resultStatus;
          delete info.resultUnavailable;
          if (state.lastSettledAgent === agentId) delete state.lastSettledAgent;
        }
        line.push({ kind: "user", key: key(state, "t"), turnId, text: message.text, truncated: message.truncated, steer: false });
        break;
      }
      state.lastUserMessageSeq = event.seq;
      // Un second message sous le même tour est une réorientation (`steer`), comme un message pendant un tour réveillé.
      const steer = turnId !== null && state.thread.findLast(item => item.kind === "user" || item.kind === "wake")?.turnId === turnId;
      // Le journal publie les réorientations dans l'ordre de leur lecture : la plus ancienne en attente est celle-ci.
      if (steer) settleSteer(state, message.text, message.truncated);
      state.thread.push({ kind: "user", key: key(state, "t"), turnId, text: message.text, truncated: message.truncated, steer });
      if (!state.title) {
        const line = message.text.split(/\r?\n/).find(entry => entry.trim())?.replace(/\s+/g, " ").trim() ?? "";
        state.title = line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
      }
      break;
    }
    case "assistant_message": {
      delete state.streaming[agentId];
      if (state.agents[agentId]) delete state.agents[agentId]!.retry;
      if (main) state.replied = data.stopReason === "stop";
      const message = excerpt(data.excerpt);
      if (!message?.text.trim()) break;
      if (!main) {
        lineOf(state, agentId).push({ kind: "assistant", key: key(state, "t"), turnId, text: message.text, truncated: message.truncated });
        if (data.stopReason === "stop" && state.agents[agentId]) endRequest(state, state.agents[agentId]!, event.at);
        break;
      }
      if (turnId !== null && state.results[turnId]) break;
      state.thread.push({ kind: "assistant", key: key(state, "t"), turnId, text: message.text, truncated: message.truncated });
      break;
    }
    case "context_gauge":
      if (main && session && typeof data.percent === "number") { session.contextPercent = data.percent; session.gauge = contextGauge(data); }
      break;
    case "compaction_finished": {
      if (!main) break;
      // La mesure d'après compaction vaut jusqu'au prochain appel du modèle.
      const after = contextGauge(data.after);
      if (after && session) { session.contextPercent = after.percent; session.gauge = after; }
      // Les journaux du 11 au 12 décembre écrivaient l'événement à chaque appel de synthèse, refus compris, sans déclencheur : aucune ligne.
      const trigger = str(data.trigger);
      if (trigger) state.thread.push({ kind: "compaction", key: key(state, "t"), trigger, before: contextGauge(data.before), after, instructions: data.instructions === true });
      break;
    }
    case "compaction_refused": {
      // Seul le refus d'une demande de la personne s'affiche : les essais automatiques se répètent sans rien lui demander.
      // `superseded` : une demande plus récente a pris sa place, elle aura son propre résultat.
      const reason = excerpt(data.reason)?.text;
      if (!main || data.trigger !== "user" || reason === "superseded") break;
      state.thread.push({ kind: "compaction", key: key(state, "t"), trigger: "user", refused: reason ?? "" });
      break;
    }
    case "tool_started": {
      if (data.toolName !== "python_repl") break;
      const cell = newCell(state, event, agentId), id = str(data.toolCallId);
      if (id !== undefined) { cell.toolCallId = id; state.byTool[pair(agentId, id)] = cell.key; }
      setCode(cell, data.code);
      break;
    }
    case "cell_started": {
      const cellId = str(data.cellId);
      if (cellId === undefined) break;
      const cell = byTool(state, agentId, data) ?? newCell(state, event, agentId, true);
      cell.cellId = cellId;
      cell.executionAt = event.at;
      state.byCell[pair(agentId, cellId)] = cell.key;
      break;
    }
    case "cell_backgrounded": {
      const cell = byCell(state, agentId, data.cellId);
      if (cell?.status === "running") cell.background = true;
      break;
    }
    case "cell_finished":
      endCell(state, byCell(state, agentId, data.cellId),
        data.status === "error" || data.status === "wait_interrupted" ? data.status : "ok", event.at);
      break;
    case "cell_error": case "python_error": endCell(state, byCell(state, agentId, data.cellId), "error", event.at); break;
    case "tool_error": endCell(state, byTool(state, agentId, data), "error", event.at); break;
    case "tool_finished": {
      const cell = byTool(state, agentId, data);
      if (!cell) break;
      setCode(cell, data.code);
      if (cell.background) break;
      endCell(state, cell, data.isError === true ? "error" : "ok", event.at);
      if (data.isError === true && cell.status === "ok") cell.status = "error";
      break;
    }
    case "python_activity": {
      const cell = byCell(state, agentId, data.cellId), channel = str(data.channel);
      if (cell && channel !== undefined && typeof data.receivedChars === "number")
        cell.received[channel] = (cell.received[channel] ?? 0) + data.receivedChars;
      break;
    }
  }
}

function failure(state: AppState, turnId: string, reason: string, complete: boolean): void {
  // Un arrêt demandé n'est pas une panne : le moteur le signale aussi comme échec du tour, la ligne d'interruption suffit.
  // La raison est retenue : elle ne s'affiche que si la session n'y survit pas (voir `turn_settled`).
  if (state.interrupted[turnId] !== undefined) { state.interrupted[turnId] = reason; return; }
  const existing = state.failures[turnId];
  if (existing) { if (complete) existing.reason = reason; return; }
  state.thread.push(state.failures[turnId] = { kind: "failure", key: key(state, "t"), turnId, reason });
}

function result(state: AppState, frame: Extract<Frame, { type: "result" }>): void {
  if (state.results[frame.turnId]) return;
  state.results[frame.turnId] = true;
  delete state.streaming.main;
  endThinking(state, "main");
  const session = state.session;
  if (session && !state.replaying && session.activity !== "closed") session.activity = "idle";
  if (!state.replaying) returnSteers(state);
  if (!frame.ok) { failure(state, frame.turnId, frame.reason, true); return; }
  const text = answerText(frame.text, frame.task);
  for (let index = state.thread.length - 1; index >= 0; index--) {
    const item = state.thread[index]!;
    if (item.kind !== "assistant" || item.turnId !== frame.turnId) continue;
    // Le journal borne ses extraits : le résultat complet remplace le dernier message s'il en est la suite.
    // Une remise structurée arrive en JSON dans `text` : c'est alors sa réponse lisible qui prolonge le message.
    if (frame.text.startsWith(item.text) || text.startsWith(item.text)) {
      item.text = text;
      item.truncated = false;
      if (frame.task) item.task = frame.task;
      return;
    }
    break;
  }
  state.thread.push({ kind: "assistant", key: key(state, "t"), turnId: frame.turnId, text, truncated: false, ...(frame.task ? { task: frame.task } : {}) });
}

function user(state: AppState, event: UserEvent): void {
  if (event.type === "notification") {
    const item = { kind: "notification" as const, key: key(state, "t"), text: event.text };
    state.thread.push(item);
    if (!state.replaying && item.text.trim()) state.latestUpdate = item;
    return;
  }
  const item = state.thread.findLast(entry => entry.kind === "question" && entry.id === event.id);
  if (event.type === "question") {
    if (item?.kind === "question") { if (item.state === "lost") item.state = "open"; return; }
    state.thread.push({ kind: "question", key: key(state, "t"), id: event.id, text: event.text, options: event.options, ...(event.plugin ? { plugin: event.plugin } : {}), state: "open" });
  } else if (item?.kind === "question" && (item.state === "open" || item.state === "lost")) item.state = event.type;
}

/** Texte public d'un message d'assistant relayé en direct. */
function liveText(message: unknown): string | undefined {
  if (!isFields(message) || message.role !== "assistant" || !Array.isArray(message.content)) return;
  return message.content.map(block => isFields(block) && block.type === "text" && typeof block.text === "string" ? block.text : "").join("");
}

const CHANNELS = ["stdout", "stderr", "result"] as const;
function trace(state: AppState, event: Fields & { type: string }): void {
  const agentId = str(event.agentId) ?? "main";
  // La trace en direct peut compléter une enveloppe trop longue pour l’extrait du journal.
  if (event.type === "task_finished" && agentId !== "main") {
    const info = state.agents[agentId];
    if (info && info.artifact === undefined) readHandoff(info, publicValue(event.result));
    return;
  }
  const cell = byCell(state, agentId, event.cellId);
  if (event.omitted === true) {
    if (cell && cell.output === "unseen") { cell.output = "omitted"; cell.omittedBytes = typeof event.bytes === "number" ? event.bytes : undefined; }
    return;
  }
  if (!cell) return; // Jamais de cellule inventée à partir d'une trace : le journal fait foi.
  if (event.type === "cell_start" && typeof event.code === "string") {
    setCode(cell, { text: event.code, truncated: event.code.endsWith("[… code truncated]") || event.code.endsWith("[… code tronqué]") });
  } else if (event.type === "cell_end" && isFields(event.result)) {
    const outcome = event.result, error = isFields(outcome.error) ? outcome.error : {};
    const outputs: Record<string, string> = {};
    for (const channel of CHANNELS) { const text = outcome[channel]; if (typeof text === "string" && text) outputs[channel] = text; }
    const failureText = [str(outcome.errorType) ?? str(error.ename), str(error.evalue)].filter(Boolean).join(": ");
    const traceback = Array.isArray(error.traceback) ? error.traceback.filter(line => typeof line === "string").join("") : "";
    if (failureText || traceback) outputs.erreur = [failureText, traceback].filter(Boolean).join("\n");
    cell.outputs = outputs;
    cell.output = "observed";
    cell.outputTruncated = outcome.truncated === true || event.outputTruncated === true;
  } else if (event.type === "cell_failure") {
    cell.outputs = { erreur: (isFields(event.error) ? str(event.error.message) : undefined) ?? "Python runtime failed." };
    cell.output = "observed";
    cell.outputTruncated = event.outputTruncated === true;
  }
}

function apply(state: AppState, frame: Frame): void {
  switch (frame.type) {
    case "btw_delivery": {
      const { noteId, text, status } = frame;
      const row = state.thread.find(item => item.kind === "btw" && item.noteId === noteId);
      if (row?.kind === "btw") row.status = status;
      else state.thread.push({ kind: "btw", key: key(state, "t"), noteId, text, status });
      const side = state.btw?.items.find(item => item.noteId === noteId);
      if (side) side.status = status;
      break;
    }
    case "btw": {
      if (frame.chat === null) { state.btw = undefined; break; }
      if (state.btw?.id !== frame.chat) state.btw = { id: frame.chat, busy: frame.busy, items: [] };
      state.btw.busy = frame.busy;
      if (frame.item) state.btw.items.push(frame.item);
      break;
    }
    case "hello": {
      state.btw = undefined;
      const previous = state.session;
      // Les variables lues appartiennent au Python d'une session : une autre session repart de rien.
      if (previous && previous.id !== frame.sessionId) { state.pendingSteers = []; state.returnedSteers = []; state.variables = {}; state.liveVariables = {}; state.variable = undefined; state.coordination = undefined; state.context = undefined; state.providerUsage = undefined; state.branches = undefined; state.diff = undefined; state.thinking = {}; }
      state.session = { cwd: "", effort: "", ...(previous?.id === frame.sessionId ? previous : {}), id: frame.sessionId, model: frame.model, activity: frame.activity };
      state.replaying = true;
      state.streaming = {};
      // Coupure : les sections en cours se figent, incomplètes. Si leur message continue, sa prochaine trame les reprend ;
      // s'il s'est terminé pendant la coupure, le `model_started` de l'appel suivant, relu dans le journal, les clôt.
      for (const { item } of Object.values(state.thinking)) {
        if (item?.live) { item.live = false; item.partial = true; }
      }
      agent(state, "main").model = frame.model;
      // Les questions sont éphémères : le moteur renvoie après `live` celles qui restent ouvertes.
      for (const item of state.thread) if (item.kind === "question" && item.state === "open") item.state = "lost";
      for (const widget of Object.values(state.widgets)) if (widget.phase === "open") widget.phase = "lost";
      // Une connexion par navigateur suivie avant la coupure n'est plus observable : son issue arrivera avec les réglages.
      state.auth = {};
      state.preparation = undefined;
      state.testing = undefined;
      state.sandboxTest = undefined;
      break;
    }
    case "event": journal(state, frame.event); break;
    // Fin de relecture : un tour fini pendant la coupure n'a pas lu les réorientations encore en attente.
    case "live": state.replaying = false; if (state.session?.activity !== "turn") returnSteers(state); break;
    // Les repères d'un tour ne valent plus au suivant.
    case "result": result(state, frame); state.liveVariables = {}; break;
    case "user": user(state, frame.event); break;
    case "widget": widgetFrame(state, frame); break;
    case "agent": {
      const { event, agentId } = frame;
      if (event.type === "message_start" || event.type === "message_update" || event.type === "message_end") thinkingFrame(state, agentId, event.type, event.message);
      if (event.type === "message_end") {
        delete state.streaming[agentId];
        // Le journal vient de publier l'extrait de ce message. Le tour peut rester ouvert longtemps après une réponse.
        const text = liveText(event.message), item = lineOf(state, agentId).findLast(entry => entry.kind === "assistant");
        if (item?.kind === "assistant" && item.truncated && text?.startsWith(item.text)) { item.text = text; item.truncated = false; }
      } else if (event.type === "message_start" || event.type === "message_update") {
        const text = liveText(event.message);
        if (text !== undefined) state.streaming[agentId] = text;
      }
      break;
    }
    case "step_title": missedStep(state, frame); break;
    case "cell_image": {
      // Après une coupure, le moteur peut rendre une image déjà reçue.
      const { id, name, src } = frame, cell = byCell(state, frame.agentId, frame.cellId);
      if (cell && !cell.images?.some(image => image.id === id)) cell.images = [...cell.images ?? [], { id, name, src }];
      break;
    }
    case "trace": trace(state, frame.event); break;
    case "error": state.thread.push({ kind: "note", key: key(state, "t"), text: frame.reason }); break;
    case "closing": state.btw = undefined; if (state.session) state.session.activity = "closed"; for (const id of Object.keys(state.thinking)) endThinking(state, id); break;
    case "settings": {
      state.settings = frame.settings;
      // Recaler les anciennes mesures une seule fois, sans écraser une jauge plus récente lors du rendu.
      const window = frame.settings.budget?.window;
      if (window) {
        if (state.session?.gauge) state.session.gauge = withinWindow(state.session.gauge, window);
        state.context = withinWindow(state.context, window);
      }
      // Ces réglages montrent la connexion aboutie : son étape ne doit pas revenir après une déconnexion.
      for (const [provider, step] of Object.entries(state.auth)) if (step.state === "done") delete state.auth[provider];
      if (state.session) { state.session.model = frame.settings.model; state.session.effort = frame.settings.effectiveEffort; }
      agent(state, "main").model = frame.settings.model;
      break;
    }
    case "sandbox_progress":
      state.preparation = frame;
      break;
    case "sandbox_testing":
      state.testing = frame;
      state.sandboxTest = undefined;
      break;
    case "sandbox_result":
      if (!state.testing || state.testing.request === frame.request) {
        state.testing = undefined;
        state.sandboxTest = frame;
      }
      break;
    case "auth": {
      const { type: _type, provider, ...step } = frame;
      const previous = state.auth[provider], running = previous && previous.state !== "done" && previous.state !== "failed" && step.state !== "done" && step.state !== "failed";
      state.auth[provider] = { ...(running && previous.url ? { url: previous.url } : {}), ...(running && previous.code ? { code: previous.code } : {}), ...step };
      break;
    }
    case "variables": {
      const previous = state.variables[frame.agentId];
      state.variables[frame.agentId] = frame.snapshot;
      if (frame.live) {
        // Poussé à la fin d'une cellule : repère ce qui est nouveau ou a changé de type ou d'aperçu. Le détail ouvert reste lisible.
        const before = new Map(previous?.variables.map(row => [row.name, row]));
        state.liveVariables[frame.agentId] = { changed: previous ? frame.snapshot.variables.filter(row => {
          const old = before.get(row.name);
          return !old || old.type !== row.type || old.preview !== row.preview;
        }).map(row => row.name) : [] };
        break;
      }
      delete state.liveVariables[frame.agentId];
      if (state.variable?.agentId === frame.agentId) state.variable = undefined;
      break;
    }
    case "variable": state.variable = { agentId: frame.agentId, value: frame.value }; break;
    case "coordination": state.coordination = frame.coordination; break;
    case "context": state.context = frame.context; break;
    case "provider_usage": state.providerUsage = frame.usage; break;
    case "branches":
      state.branches = frame.branches;
      // Le diff d'une branche intégrée ou abandonnée ne décrit plus rien.
      if (state.diff && !frame.branches.some(branch => branch.id === state.diff!.agentId)) state.diff = undefined;
      break;
    case "branch_diff": state.diff = { agentId: frame.agentId, patch: frame.patch, truncated: frame.truncated }; break;
    case "ack": break;
  }
}

/** Applique une trame. Une trame qui ferait lever est écartée et comptée : l'état reste utilisable. */
export function reduce(state: AppState, frame: Frame): AppState {
  try { apply(state, frame); } catch { state.dropped++; }
  return state;
}

/** `HF_TOKEN` sert souvent à télécharger des modèles : le trouver dans l'environnement n'est pas un choix de fournisseur. */
export const isIncidental = ({ id, connection }: Pick<ProviderAccess, "id" | "connection">) => id === "huggingface" && connection === "environment";

/** Vrai quand le moteur annonce ses réglages et que personne n'a donné d'accès : la page propose alors la connexion. */
export function needsConnection(state: AppState): boolean {
  const providers = state.settings?.providers ?? [], chosen = [state.settings?.model, state.settings?.defaults?.model];
  return providers.length > 0 && providers.every(provider => provider.connection === "none" || (isIncidental(provider) && !chosen.some(model => model?.startsWith(`${provider.id}/`))));
}

export { initialState };
export type { ThreadItem };
export const agentStatusLabel: Record<AgentStatus, string> = { running: "running", done: "finished", error: "failed", cancelled: "cancelled" };

/** Une réorientation publiée par le journal quitte l'attente : celle dont le texte correspond, pas la plus ancienne (un autre client peut en avoir envoyé une). */
function settleSteer(state: AppState, text: string, truncated: boolean): void {
  const index = state.pendingSteers.findIndex(item => truncated ? item.text.startsWith(text) : item.text === text);
  if (index >= 0) state.pendingSteers.splice(index, 1);
}

function returnSteers(state: AppState): void {
  if (!state.pendingSteers.length) return;
  state.returnedSteers.push(...state.pendingSteers.map(item => item.text));
  state.pendingSteers = [];
}

/** Réorientation que le moteur vient d'accepter : affichée en attente jusqu'à sa publication par le journal. */
export function queueSteer(state: AppState, text: string): void {
  if (state.session?.activity !== "turn") return;
  state.pendingSteers.push({ key: `p${state.nextKey++}`, text });
}

/** Épinglage choisi dans la page ; le moteur peut le changer à son tour (`w.pin`). */
export function pinWidget(state: AppState, id: string, pinned: boolean): void {
  const widget = state.widgets[id];
  if (widget?.phase === "open") widget.pinned = pinned;
}

/** Rend, une seule fois, les textes que les widgets ont proposés à la zone de saisie. */
export function takeDrafts(state: AppState): string[] {
  const texts = state.drafts;
  state.drafts = [];
  return texts;
}

/** Rend, une seule fois, les réorientations qu'un tour a fini sans lire. */
export function takeReturnedSteers(state: AppState): string[] {
  const texts = state.returnedSteers;
  state.returnedSteers = [];
  return texts;
}
