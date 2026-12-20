import type { SocketLike } from "./client.ts";

/** Une page déjà ouverte garde sa CSP. Le worker reçoit celle de la nouvelle session. */
export function workerSocket(session: string, url: string): SocketLike {
  const worker = new Worker(`/engine-worker.js?session=${encodeURIComponent(session)}`);
  const events = new EventTarget();
  let state: number = WebSocket.CONNECTING;
  const close = () => {
    if (state === WebSocket.CLOSED) return;
    state = WebSocket.CLOSED;
    worker.terminate();
    events.dispatchEvent(new Event("close"));
  };
  worker.onerror = close;
  worker.onmessage = ({ data }: MessageEvent<"open" | "close" | string[]>) => {
    if (state === WebSocket.CLOSED) return;
    if (data === "close") { close(); return; }
    if (data === "open") {
      state = WebSocket.OPEN;
      events.dispatchEvent(new Event("open"));
      return;
    }
    for (const text of data) events.dispatchEvent(new MessageEvent("message", { data: text }));
  };
  worker.postMessage(url);
  return {
    get readyState() { return state; },
    send: message => worker.postMessage(message),
    close,
    addEventListener(type, listener) { events.addEventListener(type, listener as EventListener); },
  };
}
