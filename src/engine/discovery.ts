import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRunError } from "../agent-run.ts";

export interface EngineInfo { pid: number; sessionId: string; url: string; token: string; startedAt: string }
const filename = "engine.json";

export function publishEngine(directory: string, info: EngineInfo): string {
  const path = join(directory, filename), temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(info) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
  return path;
}

function readEngine(directory: string): EngineInfo {
  try {
    const info = JSON.parse(readFileSync(join(directory, filename), "utf8")) as Partial<EngineInfo>;
    const port = typeof info?.url === "string" ? /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/$/.exec(info.url)?.[1] : undefined;
    if (typeof info.pid === "number" && Number.isSafeInteger(info.pid) && info.pid > 0 && info.pid <= 2_147_483_647 &&
      typeof info.sessionId === "string" && typeof info.startedAt === "string" && Number.isFinite(Date.parse(info.startedAt)) &&
      typeof info.token === "string" && /^[0-9a-f]{64}$/.test(info.token) &&
      port !== undefined && Number(port) <= 65535) return info as EngineInfo;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
  }
  throw new AgentRunError("Fichier engine.json invalide.");
}

export function findEngine(root: string, directory?: string): EngineInfo {
  let info: EngineInfo | undefined;
  try {
    if (directory !== undefined) info = readEngine(directory);
    else for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let candidate: EngineInfo;
      try { candidate = readEngine(join(root, entry.name)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      if (!info || Date.parse(candidate.startedAt) > Date.parse(info.startedAt)) info = candidate;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!info) throw new AgentRunError(directory === undefined ? "Aucune session avec un fichier engine.json." : "Fichier engine.json introuvable dans ce dossier.");
  try { process.kill(info.pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") throw new AgentRunError("Le moteur n’est plus en cours d’exécution (fichier engine.json périmé).");
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw new AgentRunError("Impossible de vérifier le processus du moteur.");
  }
  return info;
}
