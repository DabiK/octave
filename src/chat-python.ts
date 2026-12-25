import { randomUUID } from "node:crypto";
import { readPython } from "./python-state.ts";
import type { AgentSession } from "./session.ts";

export interface PythonVariable { name: string; type: string; preview: string }
export interface PythonVariables { variables: PythonVariable[]; omitted: number }
export interface PythonValueRequest { name: string; path: number[]; offset: number }
export interface PythonValue extends PythonValueRequest {
  type: string; preview: string; total: number; omitted: number; next: number | null; text?: string;
  children: { index: number; label: string; type: string; preview: string; expandable: boolean }[];
}

// La fermeture d'un worker enchaîne cette lecture, celle de ses noms (2 s) et l'arrêt d'un Python qui ne répond pas (4 s).
const READ_WAIT_MS = 3_000;
async function run(session: Pick<AgentSession, "runtime">, code: string, signal?: AbortSignal) {
  const cell = await readPython(session.runtime, code, signal, { waitMs: READ_WAIT_MS });
  if (cell.status === "running") throw new Error("Python is busy with background work. Try again later.");
  return cell;
}

export async function inspectPythonValue(session: Pick<AgentSession, "runtime" | "agent">, request: PythonValueRequest, signal?: AbortSignal): Promise<PythonValue> {
  if (!session.runtime.usable) throw new Error("Kernel closed. Cannot retrieve the variable value.");
  if (session.runtime.activeCellId || session.agent.state.isStreaming) throw new Error("Python busy. Try again after the response.");
  if (typeof request.name !== "string" || request.name.length > 1024 || request.name.startsWith("_") || !Array.isArray(request.path) || request.path.length > 8
    || !request.path.every(i => Number.isSafeInteger(i) && i >= 0 && i < 10000) || !Number.isSafeInteger(request.offset) || request.offset < 0 || request.offset > 10000) throw new Error("Invalid inspection request.");
  const alias = `__harness_tui_${randomUUID().replaceAll("-", "")}`;
  const code = `# Local TUI inspection /vars (details, no model call)\nimport harness_tui as ${alias}\ntry:\n    ${alias}.emit_detail(${JSON.stringify(request.name)}, ${JSON.stringify(JSON.stringify(request.path))}, ${request.offset})\nfinally:\n    del ${alias}`;
  const cell = await run(session, code, signal);
  if (cell.status !== "ok" || cell.truncated) throw new Error("Variable inspection failed. Its value may have changed.");
  let value: unknown;
  try { value = JSON.parse(cell.stdout); } catch { throw new Error("Unrecognized variable inspection response."); }
  const d = value as PythonValue | null;
  if (!d || d.name !== request.name || !Array.isArray(d.path) || JSON.stringify(d.path) !== JSON.stringify(request.path) || d.offset !== request.offset
    || typeof d.type !== "string" || typeof d.preview !== "string" || !Number.isSafeInteger(d.total) || d.total < 0 || !Number.isSafeInteger(d.omitted) || d.omitted < 0
    || !(d.next === null || Number.isSafeInteger(d.next) && d.next > d.offset && d.next <= 10000) || !(d.text === undefined || typeof d.text === "string")
    || !Array.isArray(d.children) || d.children.length > 25 || !d.children.every(c => c && Number.isSafeInteger(c.index) && c.index >= 0 && c.index < 10000
      && typeof c.label === "string" && typeof c.type === "string" && typeof c.preview === "string" && typeof c.expandable === "boolean")) throw new Error("Unrecognized variable inspection response.");
  return d;
}

/**
 * One local inspection cell, at an idle boundary. Never used to read cell history.
 * `betweenCells` : l'agent travaille encore, mais son outil tient le Python libre le temps de la lecture.
 */
export async function inspectPython(session: Pick<AgentSession, "runtime" | "agent">, signal?: AbortSignal, betweenCells = false): Promise<PythonVariables> {
  if (!session.runtime.usable) throw new Error("Python unavailable. Cannot retrieve variables.");
  if (session.runtime.activeCellId || (session.agent.state.isStreaming && !betweenCells)) throw new Error("Python busy. Inspection will be available after the response.");
  const alias = `__harness_tui_${randomUUID().replaceAll("-", "")}`;
  const code = `# Local TUI inspection /vars (no model call)\nimport harness_tui as ${alias}\ntry:\n    ${alias}.emit()\nfinally:\n    del ${alias}`;
  const cell = await run(session, code, signal);
  if (cell.status !== "ok" || cell.truncated) throw new Error("Python inspection failed or was truncated. No reliable list available.");
  let value: unknown;
  try { value = JSON.parse(cell.stdout); } catch { throw new Error("Unrecognized Python inspection response."); }
  const data = value as PythonVariables | null;
  if (!data || !Array.isArray(data.variables) || data.variables.length > 64 || !Number.isSafeInteger(data.omitted) || data.omitted < 0
    || !data.variables.every(row => row && typeof row.name === "string" && typeof row.type === "string" && typeof row.preview === "string")) {
    throw new Error("Unrecognized Python inspection response.");
  }
  return data;
}
