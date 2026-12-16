import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { terminalText } from "../chat-cells.ts";
import { parseAnswer, renderUserEvent } from "../user-channel.ts";
import { renderChatAnswer } from "../chat.ts";
import { openEngineConnection } from "./connection.ts";
import type { EngineInfo } from "./discovery.ts";
import type { EngineActivity, EngineCommand, EngineMessage } from "./protocol.ts";

export function runEngineClient(info: EngineInfo): Promise<number> {
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal });
  const note = (text: string) => process.stderr.write(`${terminalText(text)}\n`);
  const queued: string[] = [];
  const answers: EngineCommand[] = [];
  let connection: ReturnType<typeof openEngineConnection> | undefined;
  let nextId = 0, idleInterrupt = 0;
  let live = false, eof = false, finished = false, pendingId: string | undefined;
  let activity: EngineActivity = "idle";
  const shown = new Set<string>();
  let unconfirmed: { id: string; text: string } | undefined;

  return new Promise(resolve => {
    function finish(code: number): void {
      if (finished) return;
      finished = true;
      process.off("SIGINT", interrupt);
      lines.close();
      process.stdin.pause();
      connection?.close();
      resolve(code);
    }
    function send(command: EngineCommand): void { connection?.send(command); }

    function pump(): void {
      if (!live || !connection?.open || finished) return;
      while (answers.length) send(answers.shift()!);
      if (pendingId || activity === "turn") return;
      const text = queued.shift();
      if (text !== undefined) {
        if (unconfirmed?.text !== text) unconfirmed = { id: randomUUID(), text };
        pendingId = unconfirmed.id;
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
      if (live) send({ type: "interrupt", id: String(++nextId) });
    }
    function receive(message: EngineMessage): void {
      switch (message.type) {
        case "user": note(renderUserEvent(message.event)); break;
        case "hello":
          activity = message.activity;
          note(`Session ${message.sessionId} · ${message.model}`);
          break;
        case "event":
          if (message.event.type === "request_accepted" && unconfirmed?.id === message.event.data.requestId) unconfirmed = undefined;
          if (live && message.event.type === "turn_started") activity = "turn";
          if (live && message.event.type === "turn_settled" && message.event.data.reusable === false) activity = "closed";
          break;
        case "live":
          live = true;
          pump();
          break;
        case "ack":
          if (message.id === unconfirmed?.id) unconfirmed = undefined;
          if (!message.ok) {
            note(message.reason);
            if (message.id === pendingId) { pendingId = undefined; pump(); }
          }
          break;
        case "result":
          // Une reprise au seq d'ancrage renvoie le dernier result : il ne s'affiche qu'une fois.
          if (!shown.has(message.turnId)) {
            shown.add(message.turnId);
            if (message.ok) process.stdout.write(`${terminalText(renderChatAnswer(message.text, message.task))}\n`);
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
    lines.on("line", line => {
      if (/^\/answer(?:\s|$)/.test(line)) {
        try {
          const answer = parseAnswer(line);
          answers.push({ type: "answer", id: String(++nextId), ...answer });
          pump();
        } catch (error) { note((error as Error).message); }
      } else if (/^\/steer(?:\s|$)/.test(line)) {
        note("Entrée redirigée séquentielle. Utilisez la TUI ou le protocole moteur pour réorienter un tour.");
      } else { queued.push(line); idleInterrupt = 0; pump(); }
    });
    lines.on("close", () => { eof = true; pump(); });
    lines.on("SIGINT", interrupt);
    process.on("SIGINT", interrupt);
    connection = openEngineConnection(info, { receive, note, failed: () => finish(1),
      disconnected() {
        live = false;
        if (pendingId) note(`Connexion interrompue. Vérifiez le résultat de la demande ${pendingId} avant de la renvoyer.`);
        pendingId = undefined;
      } });
  });
}
