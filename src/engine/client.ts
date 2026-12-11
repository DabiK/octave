import { createInterface } from "node:readline";
import { terminalText } from "../chat-cells.ts";
import type { EngineInfo } from "./discovery.ts";
import { ENGINE_PROTOCOL } from "./protocol.ts";
import type { EngineActivity, EngineCommand, EngineMessage } from "./protocol.ts";

const reconnectAttempts = 3;

export function runEngineClient(info: EngineInfo): Promise<number> {
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal });
  const note = (text: string) => process.stderr.write(`${terminalText(text)}\n`);
  const queued: string[] = [];
  let ws: WebSocket | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0, nextId = 0, attempts = 0, idleInterrupt = 0;
  let live = false, eof = false, finished = false, pendingId: string | undefined;
  let activity: EngineActivity = "idle";
  const shown = new Set<string>();

  return new Promise(resolve => {
    function finish(code: number): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.off("SIGINT", interrupt);
      lines.close();
      process.stdin.pause();
      ws?.close();
      resolve(code);
    }
    function send(command: EngineCommand): void { ws!.send(JSON.stringify(command)); }

    function pump(): void {
      if (!live || ws?.readyState !== WebSocket.OPEN || pendingId || activity === "turn" || finished) return;
      const text = queued.shift();
      if (text !== undefined) {
        pendingId = String(++nextId);
        send({ type: "send", id: pendingId, text });
      } else if (eof) finish(0);
    }
    function interrupt(): void {
      if (activity !== "turn" && !pendingId) {
        const now = performance.now();
        if (idleInterrupt && now - idleInterrupt < 2000) { finish(130); return; }
        idleInterrupt = now;
        note("Ctrl+C encore pour quitter.");
      } else idleInterrupt = 0;
      if (live && ws?.readyState === WebSocket.OPEN) send({ type: "interrupt", id: String(++nextId) });
    }
    function receive(message: EngineMessage): void {
      switch (message.type) {
        case "hello":
          if (message.protocol !== ENGINE_PROTOCOL || message.schemaVersion !== 1) {
            note("Version du protocole du moteur incompatible.");
            finish(1);
            return;
          }
          activity = message.activity;
          note(`Session ${message.sessionId} · ${message.model}`);
          break;
        case "event":
          seq = message.event.seq;
          if (live && message.event.type === "turn_started") activity = "turn";
          if (live && message.event.type === "turn_settled" && message.event.data.reusable === false) activity = "closed";
          break;
        case "live":
          attempts = 0;
          live = true;
          pump();
          break;
        case "ack":
          if (!message.ok) {
            note(message.reason);
            if (message.id === pendingId) { pendingId = undefined; pump(); }
          }
          break;
        case "result":
          // Une reprise au seq d'ancrage renvoie le dernier result : il ne s'affiche qu'une fois.
          if (!shown.has(message.turnId)) {
            shown.add(message.turnId);
            if (message.ok) process.stdout.write(`${terminalText(message.text)}\n`);
            else note(message.reason);
          }
          if (live) {
            if (activity !== "closed") activity = "idle";
            pendingId = undefined;
            pump();
          }
          break;
        case "error": note(message.reason); break;
        case "closing": note(message.reason); finish(0); break;
      }
    }
    function connect(): void {
      const url = new URL(info.url);
      url.searchParams.set("token", info.token);
      if (seq) url.searchParams.set("since", String(seq));
      const socket = ws = new WebSocket(url);
      timer = setTimeout(() => socket.close(), 5000);
      socket.addEventListener("open", () => { if (socket === ws) clearTimeout(timer); }, { once: true });
      socket.addEventListener("message", event => {
        if (finished || socket !== ws) return;
        try { receive(JSON.parse(String(event.data)) as EngineMessage); }
        catch { note("Message du moteur illisible."); finish(1); }
      });
      socket.addEventListener("close", () => {
        if (finished || socket !== ws) return;
        clearTimeout(timer);
        live = false;
        pendingId = undefined;
        if (attempts === reconnectAttempts) { note("Connexion au moteur impossible après trois tentatives de reconnexion."); finish(1); return; }
        note(`Connexion perdue · reconnexion ${++attempts}/${reconnectAttempts}…`);
        timer = setTimeout(connect, attempts * 250);
      });
    }
    lines.on("line", line => { queued.push(line); idleInterrupt = 0; pump(); });
    lines.on("close", () => { eof = true; pump(); });
    lines.on("SIGINT", interrupt);
    process.on("SIGINT", interrupt);
    connect();
  });
}
