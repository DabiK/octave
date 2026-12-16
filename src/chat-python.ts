import { randomUUID } from "node:crypto";
import type { AgentSession } from "./session.ts";

export interface PythonVariable { name: string; type: string; preview: string }
export interface PythonVariables { variables: PythonVariable[]; omitted: number }
export interface PythonValueRequest { name: string; path: number[]; offset: number }
export interface PythonValue extends PythonValueRequest {
  type: string; preview: string; total: number; omitted: number; next: number | null; text?: string;
  children: { index: number; label: string; type: string; preview: string; expandable: boolean }[];
}

/** `internal` : la cellule d'inspection n'est ni numérotée, ni tracée, ni journalisée. Les interfaces détachées s'en servent. */
export interface InspectOptions {
  internal?: boolean;
  /** Entre deux cellules d'un tour : l'agent travaille encore, mais son outil tient le Python libre le temps de la lecture. */
  betweenCells?: boolean;
}
const run = (session: Pick<AgentSession, "runtime">, code: string, signal: AbortSignal, options: InspectOptions) =>
  session.runtime.execute(code, signal, options.internal ? { internal: true, numbered: false } : {});

export async function inspectPythonValue(session: Pick<AgentSession, "runtime" | "agent">, request: PythonValueRequest, signal: AbortSignal, options: InspectOptions = {}): Promise<PythonValue> {
  if (!session.runtime.usable) throw new Error("Kernel fermé ; contenu de variable non récupérable.");
  if (session.runtime.activeCellId || session.agent.state.isStreaming) throw new Error("Python occupé ; réessayer après la réponse.");
  if (typeof request.name !== "string" || request.name.length > 1024 || request.name.startsWith("_") || !Array.isArray(request.path) || request.path.length > 8
    || !request.path.every(i => Number.isSafeInteger(i) && i >= 0 && i < 10000) || !Number.isSafeInteger(request.offset) || request.offset < 0 || request.offset > 10000) throw new Error("Demande d’inspection invalide.");
  const alias = `__harness_tui_${randomUUID().replaceAll("-", "")}`;
  const code = `# Inspection locale TUI /vars (détail, aucun appel modèle)\nimport harness_tui as ${alias}\ntry:\n    ${alias}.emit_detail(${JSON.stringify(request.name)}, ${JSON.stringify(JSON.stringify(request.path))}, ${request.offset})\nfinally:\n    del ${alias}`;
  const cell = await run(session, code, signal, options);
  if (cell.status !== "ok" || cell.truncated) throw new Error("Inspection de variable échouée ; son contenu a pu changer.");
  let value: unknown;
  try { value = JSON.parse(cell.stdout); } catch { throw new Error("Inspection de variable : réponse non reconnue."); }
  const d = value as PythonValue | null;
  if (!d || d.name !== request.name || !Array.isArray(d.path) || JSON.stringify(d.path) !== JSON.stringify(request.path) || d.offset !== request.offset
    || typeof d.type !== "string" || typeof d.preview !== "string" || !Number.isSafeInteger(d.total) || d.total < 0 || !Number.isSafeInteger(d.omitted) || d.omitted < 0
    || !(d.next === null || Number.isSafeInteger(d.next) && d.next > d.offset && d.next <= 10000) || !(d.text === undefined || typeof d.text === "string")
    || !Array.isArray(d.children) || d.children.length > 25 || !d.children.every(c => c && Number.isSafeInteger(c.index) && c.index >= 0 && c.index < 10000
      && typeof c.label === "string" && typeof c.type === "string" && typeof c.preview === "string" && typeof c.expandable === "boolean")) throw new Error("Inspection de variable : réponse non reconnue.");
  return d;
}

/** One local inspection cell, at an idle boundary. Never used to read cell history. */
export async function inspectPython(session: Pick<AgentSession, "runtime" | "agent">, signal: AbortSignal, options: InspectOptions = {}): Promise<PythonVariables> {
  if (!session.runtime.usable) throw new Error("Python indisponible ; variables non récupérables.");
  if (session.runtime.activeCellId || (session.agent.state.isStreaming && !options.betweenCells)) throw new Error("Python occupé ; inspection disponible après la réponse.");
  const alias = `__harness_tui_${randomUUID().replaceAll("-", "")}`;
  const code = `# Inspection locale TUI /vars (aucun appel modèle)\nimport harness_tui as ${alias}\ntry:\n    ${alias}.emit()\nfinally:\n    del ${alias}`;
  const cell = await run(session, code, signal, options);
  if (cell.status !== "ok" || cell.truncated) throw new Error("Inspection Python échouée ou tronquée ; aucune liste fiable disponible.");
  let value: unknown;
  try { value = JSON.parse(cell.stdout); } catch { throw new Error("Inspection Python : réponse non reconnue."); }
  const data = value as PythonVariables | null;
  if (!data || !Array.isArray(data.variables) || data.variables.length > 64 || !Number.isSafeInteger(data.omitted) || data.omitted < 0
    || !data.variables.every(row => row && typeof row.name === "string" && typeof row.type === "string" && typeof row.preview === "string")) {
    throw new Error("Inspection Python : réponse non reconnue.");
  }
  return data;
}
