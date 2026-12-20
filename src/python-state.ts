import { randomUUID } from "node:crypto";
import type { PythonRuntime } from "./python-runtime.ts";

export interface PythonNames { names: string[]; omitted: number }
export const MAX_PYTHON_STATE_NOTICE_CHARS = 4608;
export const MAX_WORKER_VARIABLE_NAMES = 200;

/** One names-only cell at idle; never called from a host request. */
export async function inspectPythonNames(runtime: PythonRuntime, signal?: AbortSignal, { limit = 64, internal = false } = {}): Promise<PythonNames> {
  signal?.throwIfAborted();
  if (!runtime.usable) throw new Error("Python is unavailable. Cannot retrieve variable names.");
  if (runtime.activeCellId || runtime.hasActiveHostRequest) throw new Error("Python is busy. Variable name snapshot unavailable.");
  const alias = `__harness_python_state_${randomUUID().replaceAll("-", "")}`;
  const checkpoint = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(5000)]);
  const cell = await runtime.execute(`import harness_python_state as ${alias}\ntry:\n    ${alias}.emit(${limit === 64 ? "" : limit})\nfinally:\n    del ${alias}`, checkpoint, { internal });
  checkpoint.throwIfAborted();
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
