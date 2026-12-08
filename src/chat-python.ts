import { randomUUID } from "node:crypto";
import type { AgentSession } from "./session.ts";

export interface PythonVariable { name: string; type: string; preview: string }
export interface PythonVariables { variables: PythonVariable[]; omitted: number }

/** One local inspection cell, at an idle boundary. Never used to read cell history. */
export async function inspectPython(session: AgentSession, signal: AbortSignal): Promise<PythonVariables> {
  if (!session.runtime.usable) throw new Error("Python indisponible ; variables non récupérables.");
  if (session.runtime.activeCellId || session.agent.state.isStreaming) throw new Error("Python occupé ; /vars est disponible après la réponse.");
  const alias = `__harness_tui_${randomUUID().replaceAll("-", "")}`;
  const code = `# Inspection locale TUI /vars (aucun appel modèle)\nimport harness_tui as ${alias}\ntry:\n    ${alias}.emit()\nfinally:\n    del ${alias}`;
  const cell = await session.runtime.execute(code, signal);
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
