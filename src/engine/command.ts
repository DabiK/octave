import { randomUUID } from "node:crypto";
import { AgentRunError } from "../agent-run.ts";
import type { EngineSocketFactory } from "./connection.ts";
import type { EngineCommand, EngineMessage } from "./protocol.ts";

/** Une commande sans son identifiant. */
export type EngineControl = EngineCommand extends infer C ? C extends { id: string } ? Omit<C, "id"> : never : never;

/**
 * Donne une seule commande à un moteur ouvert, puis se détache. Rend les trames reçues d'ici son accusé : ses réglages, ou la réponse
 * demandée. Un refus du moteur garde sa phrase.
 */
export function engineCommand(info: { url: string; token: string }, command: EngineControl, { timeoutMs = 30_000, createSocket = url => new WebSocket(url) }: { timeoutMs?: number; createSocket?: EngineSocketFactory } = {}): Promise<EngineMessage[]> {
  const url = new URL(info.url), id = randomUUID();
  url.searchParams.set("token", info.token);
  // Le journal ne sert à rien ici : le moteur borne ce rang au dernier événement, et ne rejoue rien.
  url.searchParams.set("since", String(Number.MAX_SAFE_INTEGER));
  return new Promise((resolve, reject) => {
    const socket = createSocket(url), frames: EngineMessage[] = [];
    const finish = (settle: () => void) => { clearTimeout(timer); settle(); socket.close(); };
    const timer = setTimeout(() => finish(() => reject(new AgentRunError("The engine did not answer in time."))), timeoutMs);
    socket.addEventListener("message", event => {
      let message: EngineMessage;
      try { message = JSON.parse(String(event.data)) as EngineMessage; } catch { return; }
      if (message.type === "live") socket.send(JSON.stringify({ ...command, id }));
      else if (message.type === "ack" && message.id === id) finish(() => message.ok ? resolve(frames) : reject(new AgentRunError(message.reason)));
      else if (message.type === "closing") finish(() => reject(new AgentRunError("The engine is closing.")));
      else frames.push(message);
    });
    socket.addEventListener("close", () => finish(() => reject(new AgentRunError("The engine closed the connection."))));
  });
}
