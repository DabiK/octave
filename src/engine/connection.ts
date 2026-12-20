import type { EngineInfo } from "./discovery.ts";
import { ENGINE_PROTOCOL } from "./protocol.ts";
import type { EngineCommand, EngineMessage } from "./protocol.ts";

const reconnectAttempts = 3;
export type EngineSocketFactory = (url: URL) => Pick<WebSocket, "addEventListener" | "readyState" | "send" | "close">;

export function openEngineConnection(info: EngineInfo, options: {
  receive(message: EngineMessage): void;
  disconnected(): void;
  note(text: string): void;
  failed(): void;
  createSocket?: EngineSocketFactory;
}) {
  const createSocket = options.createSocket ?? (url => new WebSocket(url));
  let ws: ReturnType<EngineSocketFactory> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0, attempts = 0, finished = false;

  function connect(): void {
    const url = new URL(info.url);
    url.searchParams.set("token", info.token);
    if (seq) url.searchParams.set("since", String(seq));
    const socket = ws = createSocket(url);
    timer = setTimeout(() => socket.close(), 5000);
    socket.addEventListener("open", () => { if (socket === ws) clearTimeout(timer); }, { once: true });
    socket.addEventListener("message", event => {
      if (finished || socket !== ws) return;
      try {
        const message = JSON.parse(String(event.data)) as EngineMessage;
        if (message.type === "hello" && (message.protocol !== ENGINE_PROTOCOL || message.schemaVersion !== 1)) {
          options.note("Incompatible engine protocol version.");
          options.failed();
          return;
        }
        if (message.type === "event") seq = message.event.seq;
        if (message.type === "live") attempts = 0;
        options.receive(message);
      } catch {
        options.note("Could not read the engine message.");
        options.failed();
      }
    });
    socket.addEventListener("close", () => {
      if (finished || socket !== ws) return;
      clearTimeout(timer);
      options.disconnected();
      if (attempts === reconnectAttempts) {
        options.note("Could not reconnect to the engine after three attempts.");
        options.failed();
        return;
      }
      options.note(`Connection lost · reconnecting ${++attempts}/${reconnectAttempts}…`);
      timer = setTimeout(connect, attempts * 250);
    });
  }

  connect();
  return {
    get open(): boolean { return !finished && ws?.readyState === WebSocket.OPEN; },
    send(command: EngineCommand): boolean {
      if (finished || ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(command));
      return true;
    },
    close(): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
