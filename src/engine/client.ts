import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { terminalText } from "../chat-cells.ts";
import { parseAnswer, renderUserEvent } from "../user-channel.ts";
import { renderChatAnswer } from "../chat-answer.ts";
import { openEngineConnection } from "./connection.ts";
import type { EngineInfo } from "./discovery.ts";
import type { EngineActivity, EngineCommand, EngineMessage } from "./protocol.ts";

export function runEngineClient(info: EngineInfo): Promise<number> {
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal });
  const note = (text: string) => process.stderr.write(`${terminalText(text)}\n`);
  const queued: string[] = [];
  const answers: EngineCommand[] = [], pendingAnswers = new Set<string>();
  // Un refus n'empêche pas les lignes suivantes de partir, mais leur succès ne doit pas masquer l'échec au script.
  let failed = false, inputRefused = false;
  const fail = (reason: string) => { failed = true; note(reason); };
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
      while (answers.length) {
        const answer = answers.shift()!;
        pendingAnswers.add(answer.id);
        send(answer);
      }
      // Un autre client peut avoir lancé un tour qui attend toujours sa réponse. Si notre dernière ligne est
      // refusée, ne pas attendre indéfiniment ce tour et surtout ne pas l’interrompre.
      if (inputRefused && eof && !pendingAnswers.size && !pendingId && !queued.length) return finish(1);
      if (pendingId || activity === "turn") return;
      const text = queued.shift();
      if (text !== undefined) {
        if (unconfirmed?.text !== text) unconfirmed = { id: randomUUID(), text };
        pendingId = unconfirmed.id;
        send({ type: "send", id: pendingId, text });
      } else if (eof && !pendingAnswers.size) finish(failed ? 1 : 0);
    }
    function interrupt(): void {
      if (activity !== "turn" && !pendingId) {
        const now = performance.now();
        if (idleInterrupt && now - idleInterrupt < 2000) { finish(130); return; }
        idleInterrupt = now;
        note("Press Ctrl+C again to quit.");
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
            fail(message.reason);
            if (message.id === pendingId) pendingId = undefined;
          }
          if (pendingAnswers.delete(message.id)) inputRefused = !message.ok;
          pump();
          break;
        case "result":
          // Une reprise au seq d'ancrage renvoie le dernier result : il ne s'affiche qu'une fois.
          if (!shown.has(message.turnId)) {
            shown.add(message.turnId);
            if (message.ok) process.stdout.write(`${terminalText(renderChatAnswer(message.text, message.task))}\n`);
            // Une erreur ancienne rejouée à l'attache n'est pas celle du script en cours.
            else if (live) fail(message.reason);
            else note(message.reason);
          }
          if (live) {
            if (activity !== "closed") activity = "idle";
            pendingId = undefined;
            pump();
          }
          break;
        case "error": fail(message.reason); break;
        case "closing":
          note(message.reason);
          finish(failed || pendingId || pendingAnswers.size || queued.length || answers.length ? 1 : 0);
          break;
      }
    }
    lines.on("line", line => {
      if (/^\/answer(?:\s|$)/.test(line)) {
        try {
          const answer = parseAnswer(line);
          answers.push({ type: "answer", id: String(++nextId), ...answer });
          pump();
        } catch (error) { inputRefused = true; fail((error as Error).message); }
      } else if (/^\/steer(?:\s|$)/.test(line)) {
        inputRefused = true;
        fail("Redirected input runs sequentially. Use the TUI or engine protocol to steer a turn.");
      } else { queued.push(line); idleInterrupt = 0; pump(); }
    });
    lines.on("close", () => { eof = true; pump(); });
    lines.on("SIGINT", interrupt);
    process.on("SIGINT", interrupt);
    connection = openEngineConnection(info, { receive, note, failed: () => finish(1),
      disconnected() {
        live = false;
        if (pendingAnswers.size) { inputRefused = true; fail("Connection interrupted. Check the answers before resending them."); pendingAnswers.clear(); }
        if (pendingId) fail(`Connection interrupted. Check the result of request ${pendingId} before resending it.`);
        pendingId = undefined;
      } });
  });
}
