import { projectPython } from "../../src/infra/platform.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("./read-workflows.py", import.meta.url));
const python = projectPython(fileURLToPath(new URL("../../", import.meta.url)));
const run = promisify(execFile);
const pending = new Map<string, Promise<unknown>>();

/** Un lecteur fourni par le lanceur, aucune commande ni chemin choisi par la page. */
export async function readWorkflows(folder: string, sessionIds: readonly string[]): Promise<unknown> {
  if (!["workflows", "factory"].some(name => existsSync(join(folder, ".harness-state", name)))) return { runs: [], ignored: 0, archived: 0 };
  const key = JSON.stringify([folder, sessionIds]);
  const existing = pending.get(key);
  if (existing) return existing;
  const result = run(python, ["-ISB", "-X", "utf8", script, folder, ...sessionIds], { timeout: 3500, maxBuffer: 2_000_000, windowsHide: true, env: { SYSTEMROOT: process.env.SYSTEMROOT } })
    .then(({ stdout }) => JSON.parse(stdout) as unknown)
    .catch(() => { throw new Error("Could not read workflows."); })
    .finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}
