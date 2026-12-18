// Traces @observe écrites par les scénarios : lignes JSONL du format lu par le vrai lecteur.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Exécution terminée dans `.harness-state/workflows/<sessionId>/`, ou à plat sans session (archivée). */
export function writeWorkflowRun(folder: string, name: string, sessionId?: string): string {
  const directory = join(folder, ".harness-state", "workflows", ...(sessionId ? [sessionId] : []));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, randomBytes(16).toString("hex") + ".jsonl");
  const started = Date.now() / 1000 - 1;
  const lines = [
    JSON.stringify({ id: 1, parent: null, kind: "workflow", name, function: "travail", time: started }),
    JSON.stringify({ id: 1, status: "done", time: started + 0.5 }),
  ];
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  return file;
}
