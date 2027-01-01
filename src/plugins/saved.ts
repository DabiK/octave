import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { bind, maxServers, parseConfig, type Draft } from "./config.ts";
import { findProgram, type Pinned } from "./launcher.ts";
import { alias } from "./schema.ts";
import { savedAccess, type Access } from "./signin.ts";

export interface Settings {
  bindings?: Record<string, string>;
  selected?: string[];
  target?: string;
  /** Écrit par une version précédente, à la place de `shapes`. */ schema?: string;
  resume?: boolean;
  /** Empreinte de chaque outil accepté, sans sa légende. */
  shapes?: Record<string, string>;
  /** Version installée avec l'accord de la personne. Une autre version demande un nouvel accord. */
  pinned?: Pinned;
  /** Compte ou clé de la personne pour ce serveur. */
  access?: Access;
}
export const fingerprint = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

const file = (path: string) => {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  const id = [realpathSync(path), String(stat.dev), String(stat.ino)];
  return stat.isDirectory() ? id : [...id, String(stat.ctimeNs), String(stat.size)];
};
/** La même cible, telle que la version précédente l'écrivait. Sert une seule fois, à la première reprise après la mise à jour. */
export function previousTarget(draft: Draft, { bindings }: Settings) {
  const { transport, command, cwd, timeoutMs, allowedTools } = draft.review, args = draft.args ?? draft.review.args;
  const local = command && cwd ? [file(command), file(cwd), args.map(arg => file(resolve(realpathSync(cwd), arg))), ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"].map(name => process.env[name])] : null;
  return fingerprint([1, draft.id, transport, draft.url ?? draft.review.url, command, cwd, args, timeoutMs, allowedTools, draft.values, bindings, local]);
}

// L'identité observable du lanceur et des fichiers arguments n'est pas celle de tout son
// arbre de dépendances. Ne jamais sonder le disque avant l'accord d'inspection.
export function target(draft: Draft, settings: Settings) {
  const { command, cwd = "/" } = draft.review, { bindings, pinned } = settings;
  const args = draft.args ?? draft.review.args, { transport, timeoutMs, allowedTools } = draft.review, url = draft.url ?? draft.review.url;
  // Un paquet figé est identifié par sa version : mettre à jour npx ne change pas ce qui tourne.
  const local = pinned ? pinned.args : command && [file(findProgram(command)), file(cwd), args.map(arg => file(resolve(realpathSync(cwd), arg))),
    ["HOME", "LOGNAME", "SHELL", "TERM", "USER"].map(name => process.env[name])];
  return fingerprint([2, draft.id, transport, url, command, cwd, args, timeoutMs, allowedTools, draft.values, bindings, local ?? null, settings.access?.id ?? null]);
}

// Ces programmes en lancent un autre, choisi par leurs arguments : leur propre empreinte ne dit rien de ce qui tournera.
const indirect = /^(?:env|sudo|doas|nice|time|timeout|arch|caffeinate|setsid|stdbuf|script|command|exec|xargs|nohup|(?:ba|z|k|da|fi|tc)?sh|node|deno|bun|bunx|npm|npx|pnpm|pnpx|yarn|python[\d.]*|uv|uvx|pipx|poetry|ruby|perl|php|java|make)$/;
/** Un argument qui nomme un autre programme : un lanceur inconnu peut le démarrer. Un chemin est vérifié par l'empreinte, et `mcp/time` est une image de conteneur. */
const calls = (args: string[]) => args.some(arg => (isAbsolute(arg) || !arg.includes("/")) && indirect.test(basename(arg))) ||
  args.filter(arg => !arg.startsWith("-")).slice(0, 1).some(arg => { try { return !arg.includes("/") && !!findProgram(arg); } catch { return false; } });
/** Peut repartir avec Octave : serveur distant, paquet figé, conteneur nommé, script ou programme vérifié. */
export function automatic(draft: Draft, settings: Settings) {
  const { transport, command } = draft.review, args = draft.args ?? draft.review.args, script = args[0];
  if (transport === "http" || settings.pinned) return true;
  if (!command) return false;
  try {
    const program = findProgram(command), names = [basename(command), basename(realpathSync(program))];
    if (names.some(name => /^(?:node|python[\d.]*)$/.test(name))) return !!script && isAbsolute(script) && resolve(script) === script && /\.(?:[cm]?[jt]s|py)$/.test(script) && statSync(script).isFile();
    return !names.some(name => indirect.test(name)) && !calls(args);
  } catch { return false; }
}

// Repasser par le même parseur qu'au premier import, pas par un cast vers une configuration exécutable.
export function reread({ label, review, values, secrets, args = review.args, url = review.url }: Draft): Draft {
  const { transport, command, cwd, timeoutMs, allowedTools, inputs } = review;
  const server = { type: transport, timeoutMs, allowedTools, ...(transport === "stdio" ? { command, cwd, args, env: values } : { url, headers: values }) };
  const [draft] = parseConfig(JSON.stringify({ servers: { [label]: server },
    inputs: inputs.filter(id => id.startsWith("input:")).map(id => ({ id: id.slice(6), type: "promptString", ...(secrets?.includes(id) ? { password: true } : {}) })) }), false);
  if (!draft || draft.blocked) throw new Error();
  return draft;
}

export interface Restored { draft: Draft; settings: Settings; /** L'entrée que cette version ne lit pas en entier, à réécrire telle quelle : une autre saura peut-être. */ raw?: unknown; /** Un réglage a été laissé de côté. */ partial?: boolean }
/** Chaque entrée compte pour elle seule : ce qui ne se relit pas n'éteint que ce plugin. */
export function restored(data: unknown): Restored[] {
  if (!Array.isArray(data) || data.length > maxServers) throw new Error();
  const ids = new Set(["notes", "gmail"]);
  const unique = (label: string) => { if (ids.has(alias(label))) throw new Error(); ids.add(alias(label)); return label; };
  return data.map((raw: { draft: Draft; settings: Settings }, index) => {
    const named = (() => { try { const { id, label } = raw.draft; return alias(label) === id ? unique(label) : undefined; } catch { return undefined; } })();
    const label = named ?? unique(`unreadable-${index + 1}`);
    try {
      if (!named) throw new Error();
      if (raw.draft.blocked) return { draft: raw.draft, settings: {} };
      const draft = reread(raw.draft), { settings, partial } = usable(draft, raw.settings);
      return { draft, settings, partial, ...(partial ? { raw } : {}) };
    } catch {
      return { raw, settings: {}, draft: { id: alias(label), label, values: {}, blocked: "Octave could not read these settings. Remove it, then add it again.",
        review: { transport: "unsupported", args: [], keys: [], sources: [], inputs: [], timeoutMs: 60_000 } } };
    }
  });
}

/** Garder chaque réglage valable. Sans l'un d'eux, le plugin attend la personne au lieu de repartir. */
function usable(draft: Draft, saved: Settings): { settings: Settings; partial: boolean } {
  const known = !!saved && typeof saved === "object" && !Array.isArray(saved), settings: Settings = known ? { ...saved } : {};
  const { bindings, selected, access, pinned } = settings, before = Object.keys(settings).length;
  if (bindings !== undefined) try { bind(draft, bindings); } catch { delete settings.bindings; }
  if (selected !== undefined && !(Array.isArray(selected) && selected.every(name => typeof name === "string"))) delete settings.selected;
  if (access !== undefined && !savedAccess(access)) delete settings.access;
  if (pinned && !(Array.isArray(pinned.args) && pinned.args.every(arg => typeof arg === "string") && typeof pinned.package === "string" && typeof pinned.version === "string")) delete settings.pinned;
  const partial = !known || Object.keys(settings).length < before;
  if (partial) settings.resume = false;
  return { settings, partial };
}
