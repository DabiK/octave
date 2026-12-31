// Un seul processus SSH transporte les requêtes et les sockets de toutes les pages d'un serveur.
import type { Readable, Writable } from "node:stream";
import { SESSION_ID } from "../session-id.ts";

const paths = new Set(["/api/home", "/api/start", "/api/changes", "/api/manage-sessions", "/api/rename", "/api/close",
  "/api/journal", "/api/workflows", "/api/project", "/api/bots", "/api/attach"]);
export const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
export const sessionId = (value: unknown): value is string => typeof value === "string" && (value === "" || SESSION_ID.test(value));
export const engineId = (value: unknown): value is string => typeof value === "string" && /^(principal|[mb]\d{1,12})$/.test(value);
export const secret = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** Même contrôle aux deux extrémités, avant toute ouverture de page ou de socket. */
export function allowed(path: string, body: Record<string, unknown>, session: string): boolean {
  return paths.has(path) && record(body) && !(path === "/api/bots" && /^plugins?$|^plugin-/.test(String(body.action))) && !("launcher" in body) && sessionId(session) && (path !== "/api/attach" || !session);
}
export const opens = (path: string, body: Record<string, unknown>) => path === "/api/attach" || path === "/api/start" || path === "/api/bots" && body.action === "open";

/** Adresse émise localement, avec les seuls paramètres de createEngineClient. Pas de normalisation d'URL. */
export function upgradeKey(url = "") {
  const match = /^(\/remote\/[0-9a-f]{32})\?token=([0-9a-f]{64})(?:&since=(\d+))?$/.exec(url);
  const since = Number(match?.[3] ?? 0);
  if (match && Number.isSafeInteger(since)) return { path: match[1]!, token: match[2]!, since };
}

export type Call = { type: "call"; id: number; path: string; body: Record<string, unknown>; session: string };
export type Packet = Call | { type: "reply"; id: number; value?: unknown; error?: string }
  | { type: "open"; id: number; session: string; since: number }
  | { type: "data"; id: number; text: string } | { type: "close"; id: number };

// Un message de 20 Mio (dont les pièces jointes) peut doubler lors du deuxième encodage JSON.
export const PAYLOAD = 20 * 1024 * 1024, QUEUE = 64 * 1024 * 1024;
const PREFIX = "octave-bridge-1:", LINE = 48 * 1024 * 1024;
export function send(output: Writable, packet: Packet): boolean {
  const line = PREFIX + JSON.stringify(packet) + "\n", bytes = Buffer.byteLength(line);
  if (!output.writable || bytes > LINE || output.writableLength + bytes > QUEUE) throw new Error("The remote connection is full.");
  return output.write(line);
}

/** readline accumulerait la ligne entière avant de donner la main. Une bannière du shell peut précéder les réponses. */
export async function receive(input: Readable, accept: (packet: Packet) => void): Promise<void> {
  let pending = "", size = 0, banner = 0;
  for await (const chunk of input.setEncoding("utf8")) {
    const parts = String(chunk).split("\n");
    for (const [index, part] of parts.entries()) {
      size += Buffer.byteLength(part);
      if (size > LINE) throw new Error("Remote message too large.");
      pending += part;
      if (index === parts.length - 1) break;
      if (pending.startsWith(PREFIX)) {
        const item = JSON.parse(pending.slice(PREFIX.length));
        if (!Number.isSafeInteger(item?.id) || item.id < 1) throw new Error("Invalid remote message.");
        accept(item);
      } else if ((banner += size + 1) > 65_536) throw new Error("Unexpected remote output.");
      pending = ""; size = 0;
    }
  }
}
