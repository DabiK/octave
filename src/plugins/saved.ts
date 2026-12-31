import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { bind, parseConfig, type Draft } from "./config.ts";
import { alias } from "./schema.ts";

export interface Settings {
  bindings?: Record<string, string>;
  selected?: string[];
  target?: string;
  schema?: string;
  resume?: boolean;
}
export const fingerprint = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

// L'identité observable du lanceur et des fichiers arguments n'est pas celle de tout son
// arbre de dépendances. Ne jamais sonder le disque avant l'accord d'inspection.
export function target(draft: Draft, bindings: Settings["bindings"]) {
  const { command, cwd, args } = draft.review;
  const file = (path: string) => {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    const id = [realpathSync(path), String(stat.dev), String(stat.ino)];
    return stat.isDirectory() ? id : [...id, String(stat.ctimeNs), String(stat.size)];
  };
  const files = cwd ? args.map(arg => file(resolve(realpathSync(cwd), arg))) : [];
  const local = command && cwd ? [file(command), file(cwd), files,
    ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"].map(name => process.env[name])] : null;
  const { transport, url, timeoutMs, allowedTools } = draft.review;
  return fingerprint([1, draft.id, transport, url, command, cwd, args, timeoutMs, allowedTools, draft.values, bindings, local]);
}

// Ne pas deviner la sémantique de lancement de env, d'un shell, de « node . », etc.
// La seule forme stdio reprise automatiquement ici est le Node du service + script absolu.
export function automatic(draft: Draft) {
  const { transport, command, args: [script] } = draft.review;
  if (transport === "http") return true;
  if (command !== process.execPath || !script || !isAbsolute(script) || !/\.[cm]?[jt]s$/.test(script) || resolve(script) !== script) return false;
  try { return statSync(script).isFile(); } catch { return false; }
}

// Repasser par le même parseur qu'au premier import, pas par un cast vers une configuration exécutable.
export function restored(data: unknown) {
  if (!Array.isArray(data) || !data.length || data.length > 12) throw new Error();
  const ids = new Set(["notes", "gmail"]);
  return data.map((item: { draft: Draft; settings: Settings }) => {
    let { draft, settings } = item;
    if (alias(draft.label) !== draft.id || ids.has(draft.id) || !settings || typeof settings !== "object") throw new Error();
    ids.add(draft.id);
    if (draft.blocked) return { draft, settings: {} as Settings };
    const { transport, command, cwd, args, url, timeoutMs, allowedTools, inputs } = draft.review;
    const server = { type: transport, timeoutMs, allowedTools, ...(transport === "stdio"
      ? { command, cwd, args, env: draft.values } : { url, headers: draft.values }) };
    const [checked] = parseConfig(JSON.stringify({ servers: { [draft.label]: server },
      inputs: inputs.filter(id => id.startsWith("input:")).map(id => ({ id: id.slice(6), type: "promptString" })) }));
    if (!checked || checked.blocked) throw new Error();
    draft = checked;
    if (settings.bindings) bind(draft, settings.bindings);
    if (settings.selected && (!Array.isArray(settings.selected) || settings.selected.some(name => typeof name !== "string"))) throw new Error();
    return { draft, settings };
  });
}
