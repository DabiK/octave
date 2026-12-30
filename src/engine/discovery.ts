import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { privateEntry } from "../private-entry.ts";
import { sameProcess } from "../session-log.ts";

export interface EngineInfo { pid: number; sessionId: string; url: string; token: string; startedAt: string }
const filename = "engine.json";

export function publishEngine(directory: string, info: EngineInfo): string {
  if (process.platform === "win32") privateEntry(directory, true);
  const path = join(directory, filename), temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(info) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
  return path;
}

function readEngine(directory: string): EngineInfo {
  if (process.platform === "win32") {
    privateEntry(directory, true);
    privateEntry(join(directory, filename), false, true);
    privateEntry(join(directory, "session.json"), false, true);
  }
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
  throw new AgentRunError("Invalid engine.json file.");
}

/** Le moteur publié dans ce dossier de session, si son processus vit encore. */
function liveEngine(directory: string): EngineInfo {
  const info = readEngine(directory);
  let started: { processStarted?: string | null; processStartedUtc?: string | null } | undefined;
  try { started = JSON.parse(readFileSync(join(directory, "session.json"), "utf8")); } catch { /* Sans départ connu, seul le PID compte. */ }
  if (sameProcess(info.pid, started?.processStarted ?? null, started?.processStartedUtc) === false) throw new AgentRunError("The engine is no longer running (stale engine.json file).");
  return info;
}

/** Le moteur du dossier demandé, sinon le plus récent des moteurs vivants : un moteur tué laisse son fichier, qui ne doit pas cacher les autres. */
export function findEngine(root: string, directory?: string): EngineInfo {
  let info: EngineInfo | undefined, problem: unknown;
  const consider = (path: string) => {
    try {
      const candidate = liveEngine(path);
      if (!info || Date.parse(candidate.startedAt) > Date.parse(info.startedAt)) info = candidate;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") problem ??= error; }
  };
  if (directory !== undefined) consider(directory);
  else if (existsSync(root)) for (const entry of readdirSync(root, { withFileTypes: true })) if (entry.isDirectory()) consider(join(root, entry.name));
  if (info) return info;
  throw problem ?? new AgentRunError(directory === undefined ? "No session has an engine.json file." : "No engine.json file in this directory.");
}
