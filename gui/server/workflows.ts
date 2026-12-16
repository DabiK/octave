import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("./read-workflows.py", import.meta.url));
const python = fileURLToPath(new URL("../../.venv/bin/python", import.meta.url));
const run = promisify(execFile);
const pending = new Map<string, Promise<unknown>>();

/** Un lecteur fourni par le lanceur, aucune commande ni chemin choisi par la page. */
export async function readWorkflows(folder: string): Promise<unknown> {
  if (!["workflows", "factory"].some(name => existsSync(join(folder, ".harness-state", name)))) return { runs: [], ignored: 0 };
  const existing = pending.get(folder);
  if (existing) return existing;
  const result = run(python, ["-IS", script, folder], { timeout: 3500, maxBuffer: 2_000_000, env: {} })
    .then(({ stdout }) => JSON.parse(stdout) as unknown)
    .catch(() => { throw new Error("Lecture des workflows indisponible."); })
    .finally(() => pending.delete(folder));
  pending.set(folder, result);
  return result;
}
