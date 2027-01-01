import type { Agent, AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { ChatAgentEvent } from "../chat-ui.ts";
import { clip, DEFAULT_DISPLAY_CHARS } from "../python-runtime.ts";
import type { RuntimeEvent } from "../python-runtime.ts";
import type { ReplObserver } from "../repl-tool.ts";
import type { EngineLiveMessage } from "./protocol.ts";

const intervalMs = 100;
const traceBytes = 64 * 1024;
const workerRequests = new Set(["task.run", "task.wait", "task.collect", "rlm.collect", "rlm.wait"]);
type TraceEvent = Parameters<ReplObserver>[0];
type Fields = Record<string, unknown>;
type StreamEvent = Extract<RuntimeEvent, { event: "stdout" | "stderr" | "result" | "display" }>;
interface StreamCounts {
  event: StreamEvent["event"]; cellId: string | null; receivedChars: number; fragments: number; mimeTypes?: Set<string>;
}

/** Copy data without invoking accessors or serializing host objects (processes, streams, etc.). */
export function wireCopy(value: unknown, mask: (text: string) => string, ancestors = new Set<object>()): unknown {
  if (typeof value === "string") return mask(value);
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value !== "object" || ancestors.has(value)) return undefined;
  if (value instanceof Error) {
    const message = Object.getOwnPropertyDescriptor(value, "message")?.value;
    return { message: mask(typeof message === "string" ? message : "") };
  }
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return undefined;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return Object.keys(value).filter(key => /^(0|[1-9]\d*)$/.test(key))
      .map(key => wireCopy(Object.getOwnPropertyDescriptor(value, key)?.value, mask, ancestors));
    return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(value)).flatMap(([key, { enumerable, value }]) => {
      if (!enumerable) return [];
      const copy = wireCopy(value, mask, ancestors);
      return copy === undefined ? [] : [[mask(key), copy]];
    }));
  } finally { ancestors.delete(value); }
}

function projectAgent(event: AgentEvent): ChatAgentEvent | undefined {
  switch (event.type) {
    case "agent_start": return { type: event.type };
    case "message_start": case "message_update": case "message_end": {
      if (event.message.role !== "assistant") return;
      return { type: event.type, message: liveAssistant(event.message) };
    }
    case "tool_execution_start": return { type: event.type, toolName: event.toolName };
    case "tool_execution_end": return { type: event.type, toolName: event.toolName, isError: event.isError };
  }
}

function publicAssistant(message: Extract<AgentMessage, { role: "assistant" }>) {
  const { role, usage, stopReason } = message;
  return { role, usage, stopReason,
    content: message.content.flatMap(block => block.type === "text" ? [{ type: block.type, text: block.text }] : []) };
}

/**
 * Message en cours pour les seules trames `agent` : le texte, plus la réflexion lisible que le fournisseur a rendue
 * (souvent un résumé). Jamais sa signature ni un bloc masqué. Ces trames ne passent pas par le journal.
 */
function liveAssistant(message: Extract<AgentMessage, { role: "assistant" }>) {
  const { role, usage, stopReason } = message;
  type Block = { type: "text"; text: string } | { type: "thinking"; thinking: string };
  return { role, usage, stopReason, content: message.content.flatMap((block): Block[] =>
    block.type === "text" ? [{ type: block.type, text: block.text }]
    : block.type === "thinking" && !block.redacted && block.thinking.trim() ? [{ type: block.type, thinking: block.thinking }]
    : []) };
}

function projectTrace(event: TraceEvent, runtime: RuntimeEvent | undefined, agentId: string): TraceEvent | undefined {
  if (runtime?.event === "host_request") {
    const type = runtime.data?.type;
    if (typeof type !== "string" || !workerRequests.has(type)) return;
    return { type: event.type, agentId, ...(typeof event.cellId === "string" ? { cellId: event.cellId } : {}),
      event: { event: runtime.event, data: { type } } };
  }
  if (event.type === "model_input") {
    // Le contexte complet peut contenir des pensées privées de tours précédents.
    const { context: _context, ...metadata } = event;
    return metadata;
  }
  if (event.type === "model_payload") {
    const { payload: _payload, ...metadata } = event;
    return metadata;
  }
  if (event.type === "message") {
    const message = event.message as AgentMessage | undefined;
    if (message?.role === "assistant") return { ...event, message: publicAssistant(message) };
  }
  return event;
}

function isStream(runtime: RuntimeEvent | undefined): runtime is StreamEvent {
  return runtime?.event === "stdout" || runtime?.event === "stderr" || runtime?.event === "result" || runtime?.event === "display";
}

function boundTrace(event: TraceEvent): void {
  if ((event.type === "cell_start" || event.type === "repl_start") && typeof event.code === "string" && event.code.length > DEFAULT_DISPLAY_CHARS) {
    const notice = "\n[… code truncated]";
    event.code = event.code.slice(0, DEFAULT_DISPLAY_CHARS - notice.length) + notice;
  }
  const fields: { owner: Fields; key: string; text: string }[] = [];
  const add = (owner: Fields | undefined, ...keys: string[]) => {
    for (const key of keys) {
      const text = owner?.[key];
      if (owner && typeof text === "string" && text.length) fields.push({ owner, key, text });
    }
  };
  const walk = (owner: unknown): void => {
    if (owner === null || typeof owner !== "object") return;
    for (const [key, value] of Object.entries(owner)) {
      if (typeof value === "string") add(owner as Fields, key);
      else walk(value);
    }
  };
  const addError = (error: Fields | undefined) => {
    add(error, "ename", "evalue");
    if (!error || !Array.isArray(error.traceback)) return;
    // One text, not one per frame: a tight limit keeps the first frames and the final error, not a piece of each.
    error.traceback = [error.traceback.join("")];
    walk(error.traceback);
  };
  if (event.type === "cell_end") {
    const result = event.result as Fields | undefined;
    add(result, "stdout", "stderr", "result", "errorType");
    addError(result?.error as Fields | undefined);
  } else if (event.type === "runtime_event") {
    addError(event.event as Fields | undefined);
  } else if (event.type === "repl_end") {
    walk((event.output as Fields | undefined)?.content);
  } else if (event.type === "tool_execution_end") {
    walk((event.result as Fields | undefined)?.content);
  } else if (event.type === "message") {
    const message = event.message as Fields | undefined;
    if (message?.role === "toolResult") walk(message.content);
  } else if (event.type === "cell_failure" || event.type === "repl_failure") {
    add(event.error as Fields | undefined, "message");
  }
  if (fields.reduce((length, field) => length + field.text.length, 0) <= DEFAULT_DISPLAY_CHARS) return;
  event.outputTruncated = true;
  let remaining = DEFAULT_DISPLAY_CHARS;
  // Les petits canaux passent d'abord pour qu'un stdout bavard ne masque pas l'erreur.
  fields.sort((a, b) => a.text.length - b.text.length).forEach(({ owner, key, text }, index) => {
    const bounded = clip(text, Math.floor(remaining / (fields.length - index)), "not sent").text;
    owner[key] = bounded;
    remaining -= bounded.length;
  });
}

function traceFrame(event: TraceEvent, mask: (text: string) => string): EngineLiveMessage {
  const copy = wireCopy(event, mask) as TraceEvent;
  boundTrace(copy);
  const message = { type: "trace", event: copy } as const;
  const bytes = Buffer.byteLength(JSON.stringify(message));
  if (bytes <= traceBytes) return message;
  return { type: "trace", event: { type: copy.type.slice(0, 2048),
    agentId: typeof copy.agentId === "string" ? copy.agentId.slice(0, 2048) : "main",
    ...(typeof copy.cellId === "string" ? { cellId: copy.cellId.slice(0, 2048) } : {}), omitted: true, bytes } };
}

/** Un état courant par agent, au premier signal puis au plus une fois par intervalle. */
class LatestByAgent {
  private readonly slots = new Map<string, { sentAt: number; timer?: ReturnType<typeof setTimeout>; next?: () => void }>();

  push(id: string, send: () => void): void {
    const now = performance.now();
    const slot = this.slots.get(id) ?? { sentAt: -Infinity };
    this.slots.set(id, slot);
    const delay = slot.sentAt + intervalMs - now;
    if (delay <= 0) {
      this.cancel(id);
      slot.sentAt = now;
      send();
      return;
    }
    slot.next = send;
    slot.timer ??= setTimeout(() => {
      const next = slot.next;
      this.cancel(id);
      if (next) this.push(id, next);
    }, Math.ceil(delay));
    slot.timer.unref();
  }

  cancel(id: string): void {
    const slot = this.slots.get(id);
    clearTimeout(slot?.timer);
    if (slot) { slot.timer = undefined; slot.next = undefined; }
  }

  delete(id: string): void { this.cancel(id); this.slots.delete(id); }
  deleteAfterSend(id: string): void {
    const slot = this.slots.get(id);
    const next = slot?.next;
    if (!slot || !next) { this.delete(id); return; }
    slot.next = () => { this.delete(id); next(); };
  }
  clear(): void { for (const id of this.slots.keys()) this.delete(id); }
}

export class EngineLiveRelay {
  private readonly text = new LatestByAgent();
  private readonly output = new LatestByAgent();
  private readonly streams = new Map<string, Map<string, StreamCounts>>();
  private readonly subscriptions = new Map<string, () => void>();
  private readonly mask: (text: string) => string;
  private readonly delivery: () => ((value: EngineLiveMessage) => void) | undefined;
  private readonly observe?: (event: AgentEvent, agentId: string) => void;

  /** `observe` reçoit chaque événement d'agent, même sans client connecté. */
  constructor(mask: (text: string) => string, delivery: EngineLiveRelay["delivery"], observe?: EngineLiveRelay["observe"]) {
    this.mask = mask;
    this.delivery = delivery;
    this.observe = observe;
  }

  readonly onAgent = (agent: Agent, agentId: string): void => {
    this.subscriptions.get(agentId)?.();
    let sentText = false;
    this.subscriptions.set(agentId, agent.subscribe(event => {
      this.observe?.(event, agentId);
      // La fin contient le texte complet et remplace toute mise à jour encore en attente.
      if (event.type === "message_start" || event.type === "message_end") {
        this.text.cancel(agentId);
        sentText = false;
      }
      const deliver = this.delivery();
      if (!deliver) return;
      // Une ouverture de bloc vide ou la réflexion peut avoir pris le créneau du premier texte.
      // Remplacer l’état en attente et recaler les envois suivants sur ce premier texte.
      if (!sentText && (event.type === "message_start" || event.type === "message_update") && event.message.role === "assistant"
        && event.message.content.some(block => block.type === "text" && /\S/.test(block.text))) {
        sentText = true;
        if (event.type === "message_update") this.text.delete(agentId);
      }
      const send = () => {
        const projected = projectAgent(event);
        if (projected) deliver(wireCopy({ type: "agent", agentId, event: projected }, this.mask) as EngineLiveMessage);
      };
      if (event.type === "message_update") {
        if (event.message.role === "assistant") this.text.push(agentId, send);
        return;
      }
      send();
    }));
  };

  readonly onTrace: ReplObserver = event => {
    const id = typeof event.agentId === "string" ? event.agentId : "main";
    if (event.type === "agent_settled") {
      this.output.deleteAfterSend(id);
      this.text.delete(id);
      this.subscriptions.get(id)?.();
      this.subscriptions.delete(id);
    }
    const deliver = this.delivery();
    if (!deliver) return;
    const runtime = event.type === "runtime_event" ? event.event as RuntimeEvent | undefined : undefined;
    if (isStream(runtime)) this.collectStream(id, typeof event.cellId === "string" ? event.cellId : null, runtime, deliver);
    else {
      const projected = projectTrace(event, runtime, id);
      if (projected) deliver(traceFrame(projected, this.mask));
    }
  };

  private collectStream(id: string, cellId: string | null, runtime: StreamEvent, deliver: (message: EngineLiveMessage) => void): void {
    const counts = this.streams.get(id) ?? new Map<string, StreamCounts>();
    this.streams.set(id, counts);
    const key = JSON.stringify([cellId, runtime.event]);
    const stream = counts.get(key) ?? { event: runtime.event, cellId, receivedChars: 0, fragments: 0 };
    counts.set(key, stream);
    stream.fragments++;
    if (runtime.event === "display") {
      const mimeTypes = stream.mimeTypes ??= new Set();
      for (const mime of Object.keys(runtime.data ?? {})) mimeTypes.add(mime);
    } else stream.receivedChars += runtime.text.length;
    this.output.push(id, () => {
      this.streams.delete(id);
      const streams = [...counts.values()].map(({ mimeTypes, ...stream }) =>
        mimeTypes ? { ...stream, mimeTypes: [...mimeTypes] } : stream);
      const base = { type: "runtime_event", agentId: id };
      if (streams.length === 1) {
        const { cellId, ...metadata } = streams[0]!;
        deliver(traceFrame({ ...base, cellId, event: metadata }, this.mask));
      } else deliver(traceFrame({ ...base, event: { event: "streams", streams } }, this.mask));
    });
  }

  close(): void {
    this.text.clear();
    this.output.clear();
    this.streams.clear();
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
  }
}
