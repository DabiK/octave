import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { AgentRunError } from "./agent-run.ts";

/** L'avis de reprise est le premier bloc texte du message utilisateur, jusqu'au premier message complet du modèle. */
export const RESUME_NOTICE_PREFIX = "[Session resumed:";
const legacyPrefix = "[Reprise de session :";

/** Contenu tapé par l'utilisateur, sans l'avis de reprise que l'hôte y a rattaché. */
export function withoutResumeNotice<T extends AgentMessage["content"]>(content: T): T {
  if (Array.isArray(content) && content.length > 1 && content[0]?.type === "text"
    && (content[0].text.startsWith(RESUME_NOTICE_PREFIX) || content[0].text.startsWith(legacyPrefix))
    && content[0].text.endsWith("]\n\n")) return content.slice(1) as T;
  return content;
}

export interface WidgetRearm {
  rearmed: string[]; dead: string[]; dropped: Record<string, string[]>;
  deadHandlers?: Record<string, string[]>; droppedReasons?: Record<string, string>;
}

export function parseWidgetRearm(stdout: string): WidgetRearm {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw new AgentRunError("Could not read widget rearming data."); }
  const data = value as { rearmed?: unknown; dead?: unknown; dropped?: unknown; deadHandlers?: unknown; droppedReasons?: unknown } | null;
  const names = (item: unknown): item is string[] => Array.isArray(item) && item.every(name => typeof name === "string");
  const map = (item: unknown): item is Record<string, string[]> => !!item && typeof item === "object" && !Array.isArray(item)
    && Object.values(item as Record<string, unknown>).every(names);
  const reasons = (item: unknown): item is Record<string, string> => !!item && typeof item === "object" && !Array.isArray(item)
    && Object.values(item as Record<string, unknown>).every(reason => typeof reason === "string");
  if (!data || !names(data.rearmed) || !names(data.dead) || !map(data.dropped)
    || (data.deadHandlers !== undefined && !map(data.deadHandlers))
    || (data.droppedReasons !== undefined && !reasons(data.droppedReasons))) {
    throw new AgentRunError("Could not read widget rearming data.");
  }
  return { rearmed: data.rearmed, dead: data.dead, dropped: data.dropped,
    ...(data.deadHandlers !== undefined ? { deadHandlers: data.deadHandlers } : {}),
    ...(data.droppedReasons !== undefined ? { droppedReasons: data.droppedReasons } : {}) };
}

/** Widget ouvert, tel que `ui.list` le rend. */
export interface WidgetRow { id: string; title: string; handlers: string[] }

/** Bilan des widgets à la reprise : texte de l'avis et compteurs du journal. Sans tableau actif, `listed` est absent. */
export function widgetReport(listed: WidgetRow[] | undefined, saved: unknown[] | undefined, ignored: number,
  rearm: WidgetRearm, rearmFailed: boolean): { notice: string; handlers: number; handlersLost: number } {
  const savedHandlers = new Map<string, string[]>();
  for (const item of saved ?? []) {
    if (!item || typeof item !== "object") continue;
    const row = item as { id?: unknown; handlers?: unknown };
    if (typeof row.id !== "string" || !Array.isArray(row.handlers)) continue;
    const names = row.handlers.filter((name): name is string => typeof name === "string");
    if (names.length) savedHandlers.set(row.id, names);
  }
  let handlers = 0;
  let handlersLost = 0;
  for (const dropped of Object.values(rearm.dropped)) handlersLost += dropped.length;
  for (const dead of Object.values(rearm.deadHandlers ?? {})) handlersLost += dead.length;
  let notice = "";
  if (listed && ((saved?.length ?? 0) > 0 || listed.length > 0 || ignored > 0
    || rearm.dead.length > 0 || Object.keys(rearm.dropped).length > 0)) {
    const handlerRows = listed.filter(row => row.handlers.length > 0);
    handlers = handlerRows.reduce((total, row) => total + row.handlers.length, 0);
    const lostHandlers: { id: string; name: string }[] = [];
    if (!rearmFailed) {
      for (const row of listed) {
        const savedNames = savedHandlers.get(row.id);
        if (!savedNames) continue;
        const activeNames = new Set(row.handlers);
        const droppedNames = new Set(rearm.dropped[row.id] ?? []);
        for (const name of savedNames) if (!activeNames.has(name) && !droppedNames.has(name)) lostHandlers.push({ id: row.id, name });
      }
      handlersLost += lostHandlers.length;
    } else {
      for (const row of listed) handlersLost += (savedHandlers.get(row.id) ?? []).length;
    }
    const restoredText = listed.length ? listed.map(widget => `${widget.id} « ${widget.title} »`).join(", ") : "none";
    const rearmedText = handlerRows.length ? handlerRows.map(row => `${row.id} (${row.handlers.join(", ")})`).join(", ") : "none";
    const lost: string[] = [];
    if (ignored) lost.push(`${ignored} widget${ignored > 1 ? "s" : ""} ignored`);
    for (const id of rearm.dead) lost.push(id);
    for (const [id, dropped] of Object.entries(rearm.dropped)) for (const name of dropped) {
      lost.push(`${id} (${name}) ${rearm.droppedReasons?.[id] ?? "cannot be copied or too large"}`);
    }
    const lostParts: string[] = [];
    if (lost.length) lostParts.push(`not restored: ${lost.join(", ")}`);
    if (lostHandlers.length) {
      lostParts.push(`handlers not restored: ${lostHandlers.map(({ id, name }) => `${id} ${name} (handle not restored: not a public variable or variable not saved)`).join(", ")}`);
    }
    if (!lostParts.length) lostParts.push("not restored: none");
    const restoredLabel = listed.length === 1 ? "1 widget reopened" : `${listed.length} widgets reopened`;
    const rearmedLabel = rearmFailed ? "handlers not rearmed"
      : handlers === 1 ? `handler rearmed: ${rearmedText}` : `handlers rearmed: ${rearmedText}`;
    notice = ` ${restoredLabel} (${restoredText}); ${rearmedLabel}; ${lostParts.join("; ")}`;
  }
  return { notice, handlers, handlersLost };
}
