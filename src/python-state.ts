import { randomUUID } from "node:crypto";
import type { CellResult, PythonRuntime } from "./python-runtime.ts";

export interface PythonNames { names: string[]; omitted: number }
export const MAX_PYTHON_STATE_NOTICE_CHARS = 4608;
export const MAX_WORKER_VARIABLE_NAMES = 200;
const STARTED = "application/vnd.octave.started+json";
/** Ligne par laquelle une cellule interne annonce à l'hôte que son tour est venu. L'agent peut avoir redéfini `__import__`. */
export const announceStart = `import rlm as _harness_rlm; _harness_rlm.emit({"${STARTED}": True}); del _harness_rlm`;

/**
 * Cellule par laquelle l'hôte lit Python. `internal` : ni numérotée, ni tracée, sans sortie gardée. Son attente est bornée,
 * jamais son exécution : interrompre un Python sain qu'une tâche de fond retient le ferait tuer (INTERRUPT_GRACE_MS).
 * Passé `waitMs`, elle rend la main avec le statut `running` et finit seule quand Python se libère. Un arrêt fait de même,
 * sauf si elle a commencé : il l'interrompt alors.
 */
export async function readPython(runtime: PythonRuntime, code: string, signal: AbortSignal | undefined,
  { waitMs, internal = true, onDisplay }: { waitMs: number; internal?: boolean; onDisplay?: (data: Record<string, unknown>) => void }): Promise<CellResult> {
  signal?.throwIfAborted();
  // Abandonnée, la lecture n'écoute plus l'arrêt.
  const stop = new AbortController();
  let started = false;
  const reading = runtime.execute(`${announceStart}\n${code}`, stop.signal, { internal, numbered: !internal, yieldMs: waitMs,
    onDisplay(data) { if (data[STARTED]) started = true; else onDisplay?.(data); } });
  const id = runtime.activeCellId!, abort = () => { if (started) stop.abort(signal?.reason); else runtime.background(id); };
  signal?.addEventListener("abort", abort, { once: true });
  try { return await reading; } finally { signal?.removeEventListener("abort", abort); }
}

/** One names-only cell at idle; never called from a host request. */
export async function inspectPythonNames(runtime: PythonRuntime, signal?: AbortSignal, { limit = 64, internal = false, waitMs = 5_000 } = {}): Promise<PythonNames> {
  signal?.throwIfAborted();
  if (!runtime.usable) throw new Error("Python is unavailable. Cannot retrieve variable names.");
  if (runtime.activeCellId || runtime.hasActiveHostRequest) throw new Error("Python is busy. Variable name snapshot unavailable.");
  const alias = `__harness_python_state_${randomUUID().replaceAll("-", "")}`;
  const cell = await readPython(runtime, `import harness_python_state as ${alias}\ntry:\n    ${alias}.emit(${limit === 64 ? "" : limit})\nfinally:\n    del ${alias}`, signal, { waitMs, internal });
  signal?.throwIfAborted();
  if (cell.status !== "ok" || cell.truncated || cell.stdout.length > 4097) throw new Error("Python snapshot unavailable or truncated.");
  let value: unknown;
  try { value = JSON.parse(cell.stdout); } catch { throw new Error("Unrecognized Python snapshot."); }
  const data = value as PythonNames | null;
  if (!data || !Array.isArray(data.names) || data.names.length > limit || !Number.isSafeInteger(data.omitted) || data.omitted < 0
    || !data.names.every(name => typeof name === "string" && !name.startsWith("_")) || new Set(data.names).size !== data.names.length) {
    throw new Error("Unrecognized Python snapshot.");
  }
  return { names: data.names, omitted: data.omitted };
}
