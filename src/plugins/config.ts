// Import purement descriptif : pas d'accès aux fichiers, à process.env ou au réseau.
import { isAbsolute } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { addSecretVariants, maskCredentialPatterns } from "../secrets.ts";
import { argument, commandParts, dense, hidden, keyFile, masked, placeholder, plainAddress, privateParts, plainKey, privateSegment, reference as ref, secret, secretName } from "./private.ts";
import { alias } from "./schema.ts";
import type { PluginReview } from "./types.ts";

export interface Draft {
  id: string; label: string;
  review: Omit<PluginReview, "revision" | "tools">;
  values: Record<string, string>;
  /** Arguments et adresse réels. La revue masque leurs parties privées. */
  args?: string[]; url?: string;
  /** Valeurs demandées que le fichier déclare secrètes. */ secrets?: string[];
  blocked?: string;
}
/** Serveurs importés au plus, par fichier et par profil. */
export const maxServers = 40;
const bad = (reason: string): never => { throw new AgentRunError(reason); };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v: unknown): v is string => typeof v === "string" && v.length <= 2048 && !/[\p{Cc}\p{Cf}]/u.test(v);
const publicText = (v: unknown): v is string => clean(v) && !v.includes("${") && maskCredentialPatterns(v) === v;
const same = (v: unknown, options: string[]) => typeof v === "string" && options.includes(v);
const fields = (obj: Record<string, unknown>, keys: string[]) => Object.keys(obj).every(k => keys.includes(k));

/** JSON.parse garderait silencieusement la dernière option du même nom. */
function document(json: string) {
  if (typeof json !== "string" || Buffer.byteLength(json) > 65536) return bad("Choose a JSON file up to 64 KiB.");
  try {
    const value: unknown = JSON.parse(json);
    const stack: Set<string>[] = [];
    for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
      if (match[0] === "{") stack.push(new Set());
      else if (match[0] === "}") stack.pop();
      else if (match[1]) {
        const name = JSON.parse(match[0].slice(0, -1)) as string, keys = stack.at(-1)!;
        if (keys.has(name) || ["__proto__", "prototype", "constructor"].includes(name)) throw new Error();
        keys.add(name);
      }
    }
    if (record(value)) return value;
  } catch { /* Une erreur de syntaxe peut contenir une partie du fichier. */ }
  return bad("Invalid JSON, unsafe key or duplicate option.");
}

/** `examples` faux : des valeurs déjà données, à reprendre telles quelles même si l'une ressemble à un exemple. */
export function parseConfig(json: string, examples = true): Draft[] {
  const root = document(json), servers = root.mcpServers ?? root.servers;
  if (Object.hasOwn(root, "mcpServers") === Object.hasOwn(root, "servers") || !record(servers) || !Object.keys(servers).length || Object.keys(servers).length > maxServers)
    return bad(`Provide one mcpServers or servers object with 1–${maxServers} entries.`);
  const inputs = new Set<string>(), passwords = new Set<string>();
  let issue = fields(root, ["mcpServers", "servers", "inputs"]) ? undefined : "Unsupported top-level option. No server can run.";
  if (root.inputs !== undefined) {
    if (!Array.isArray(root.inputs) || !root.inputs.every(input => {
      if (!record(input) || !fields(input, ["id", "type", "description", "password"]) || input.type !== "promptString" ||
          typeof input.id !== "string" || !/^[a-zA-Z_][\w.-]{0,63}$/.test(input.id) || inputs.has(input.id) ||
          input.password !== undefined && typeof input.password !== "boolean" || input.description !== undefined && !clean(input.description)) return false;
      inputs.add(input.id); if (input.password === true) passwords.add(`input:${input.id}`);
      return true;
    })) issue = "Only promptString inputs are supported. Commands and defaults are never evaluated.";
  }
  return Object.entries(servers).map(([label, item]) => {
    if (!publicText(label) || !/^[\w.-]{1,48}$/.test(label)) return bad("Use public server names with letters, digits, dots, dashes or underscores.");
    const draft: Draft = { id: alias(label), label, review: { transport: "unsupported", args: [], keys: [], sources: [], inputs: [], timeoutMs: 60_000 }, values: {} };
    const blocked = (reason: string) => ({ ...draft, blocked: reason });
    if (issue) return blocked(issue);
    if (!record(item)) return blocked("Expected a server object.");
    // Une ligne glissée dans une valeur passerait pour un avis d'Octave. Refusée à l'ajout seulement.
    if (examples && /[\p{Zl}\p{Zp}]/u.test(JSON.stringify(item))) return blocked("Remove the hidden line break from its settings.");
    if ("oauth" in item || "auth" in item) return blocked("OAuth and custom auth flows are not supported. Use headers with secret references.");
    if ("type" in item && "transport" in item) return blocked("Use either type or transport, not both.");
    const mode = "type" in item ? item.type : "transport" in item ? item.transport : "command" in item ? "stdio" : "http";
    const stdio = mode === "stdio";
    if (!stdio && !same(mode, ["http", "streamable-http", "streamableHttp", "streamableHTTP"])) return blocked("Only stdio and Streamable HTTP are supported. No SSE fallback.");
    const view = draft.review;
    view.transport = stdio ? "stdio" : "http";
    // Une approbation automatique vide ne demande rien. Une vraie demande reste refusée.
    for (const key of ["autoApprove", "alwaysAllow"]) if (Array.isArray(item[key]) && !item[key].length) delete item[key];
    if (!fields(item, ["description", "type", "transport", "disabled", "enabled", "timeoutMs", "timeout", "allowedTools", ...(stdio ? ["command", "cwd", "args", "env"] : ["url", "headers"])]))
      return blocked("Unsupported server option. Use the documented fields only; automatic approval is never allowed.");
    if ("disabled" in item && "enabled" in item || "disabled" in item && typeof item.disabled !== "boolean" || "enabled" in item && typeof item.enabled !== "boolean") return blocked("Invalid enabled/disabled option.");

    if ("timeoutMs" in item && "timeout" in item) return blocked("Specify a single timeout.");
    const timeout = "timeoutMs" in item ? item.timeoutMs : "timeout" in item ? item.timeout : view.timeoutMs;
    if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 500 || timeout > 300_000) return blocked("Use a timeout of 500–300000 milliseconds.");
    view.timeoutMs = timeout;
    if (item.allowedTools !== undefined) {
      if (!Array.isArray(item.allowedTools) || !item.allowedTools.length || !item.allowedTools.every(name => typeof name === "string" && /^[\w.-]{1,64}$/.test(name) && publicText(name))) return blocked("Use a nonempty allowedTools list of exact names.");
      view.allowedTools = item.allowedTools;
    }
    const required = new Set<string>();
    if (stdio) {
      if (process.platform === "win32") return blocked("Local programs work on macOS and Linux only.");
      if (!publicText(item.command) || !(isAbsolute(item.command) || /^[\w.+-]{1,64}$/.test(item.command))) return blocked("Use a program name such as npx or uvx, or its full path. No shell.");
      if (item.cwd !== undefined && (!publicText(item.cwd) || !isAbsolute(item.cwd))) return blocked("Use an absolute working directory.");
      if (Array.isArray(item.args) && item.args.some(arg => typeof arg === "string" && arg.includes(hidden))) return blocked("Type the hidden values again.");
      if (item.args !== undefined && (!Array.isArray(item.args) || item.args.length > 64 || !item.args.every(clean))) return blocked("Use a list of up to 64 short text arguments.");
      view.command = item.command; if (item.cwd !== undefined) view.cwd = item.cwd;
      draft.args = [];
      // Une référence à une variable que le fichier donne au programme : il la remplace lui-même, comme `mcp-remote`.
      const given = (item.args ?? []) as string[], own = record(item.env) ? Object.keys(item.env) : [];
      for (const [index, raw] of given.entries()) {
        const { value, shown, asks } = argument(raw, given[index - 1] ?? "", examples);
        if (value.replace(ref, "").includes("${")) return blocked("Unsupported variable reference. Command inputs cannot run.");
        draft.args.push(value); view.args.push(shown); for (const name of asks) if (!own.includes(name)) required.add(name);
      }
    } else {
      if (typeof item.url === "string" && item.url.includes(hidden)) return blocked("Type the hidden values again.");
      try {
        if (!clean(item.url) || /[#\\\s]/.test(item.url) || item.url.split("?")[0]!.includes("${")) throw new Error();
        const [base, query] = item.url.split(/\?(.*)/s), url = new URL(base!);
        if (url.username || url.password || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) throw new Error();
        const pairs = query ? query.split("&").map(pair => {
          const [name, text = ""] = pair.split(/=(.*)/s), { value, shown, asks } = argument(`${name}=${text}`, "", examples);
          if (value.replace(ref, "").includes("${")) throw new Error();
          for (const id of asks) required.add(id);
          return [value, shown];
        }) : [];
        const full = (address: string, part: 0 | 1) => address + (pairs.length ? `?${pairs.map(pair => pair[part]).join("&")}` : "");
        draft.url = full(url.href, 0); view.url = full(plainAddress(url.href), 1);
      } catch { return blocked("Use an HTTPS address, or HTTP on this computer, without a user name or fragment."); }
    }
    const key = stdio ? "env" : "headers", map = key in item ? item[key] : {};
    if (!record(map) || Object.keys(map).length > 32) return blocked("Use a short key/value object for env or headers.");
    for (const [k, v] of Object.entries(map)) {
      if (!clean(v) || !(stdio ? /^[a-zA-Z_][\w]{0,79}$/.test(k) : /^[a-zA-Z][\w-]{0,79}$/.test(k)) || view.keys.some(name => name.toLowerCase() === k.toLowerCase()) ||
          (!stdio && /^(host|connection|content-.*|accept|transfer-encoding|upgrade|cookie|origin|referer|proxy-.*|mcp-.*|sec-.*|trailer|te)$/i.test(k))) return blocked("Invalid, duplicate or reserved header or environment key.");
      if (v.replace(ref, "").includes("${")) return blocked("Unsupported variable reference. Command inputs cannot run.");
      if (stdio && /^(?:LD_|DYLD_|NODE_|PYTHON|RUBY|PERL|JAVA_|_JAVA|JDK_|BASH|ZDOTDIR|GIT_|NPM_|VSCODE_|OCTAVE_|HARNESS_|PATH$|HOME$|ENV$|SHELL$|LOGNAME$|USER$|TERM$)/i.test(k))
        return blocked("Environment settings that can change startup or load code are not supported.");
      // Ces réglages choisissent d'où vient le programme. Refusés à l'ajout ; un plugin déjà accepté avant cette règle continue.
      if (stdio && examples && /^(?:UV|PIPX?|PNPM|DOCKER|BUN|DENO|XDG)_/i.test(k)) return blocked(`${k} can change which program starts, so Octave does not accept it. Remove it from the settings.`);
      const [, scheme = "", rest = v] = /^((?:Bearer|Basic|Token)\s+)(.*)$/is.exec(v) ?? [];
      const prompt = examples && !v.includes("${") && placeholder.test(rest.trim()), name = stdio ? `env:${k}${scheme && "_token"}` : k.replace(/^Authorization$/i, "Authorization token").replaceAll(" ", "_");
      const references = [...v.matchAll(ref)];
      const source = prompt ? name : references.map(m => m[1]).join(", ") || "literal (hidden)";
      view.sources.push(`${k} ← ${source}`);
      if (prompt) required.add(name);
      for (const found of references) {
        required.add(found[1]!);
      }
      view.keys.push(k); draft.values[k] = prompt ? `${scheme}\${${name}}` : v;
    }
    if ([...required].some(id => id.startsWith("input:") && !inputs.has(id.slice(6)))) return blocked("Declare input references in inputs as promptString.");
    view.inputs = [...required];
    if (view.inputs.some(id => passwords.has(id))) draft.secrets = view.inputs.filter(id => passwords.has(id));
    if (item.disabled === true || item.enabled === false) return blocked("Disabled in the file. Edit to request access.");
    return draft;
  });
}

/** Une valeur à ne jamais montrer, même renvoyée par le serveur. Un réglage public comme `true` ou un dossier n'en est pas une. */
const isPrivate = (secret: boolean, value: string) => secret ? value.length >= 4 && !keyFile.test(value)
  : value.length >= 8 && !/^(?:[/~.]|https?:)/.test(value) && (/^(?=.*\d)(?=.*[A-Za-z])[\w.~+/=-]{20,}$/.test(value) || masked(value) !== value);
/** Le nom d'une variable, d'un en-tête ou d'une valeur demandée annonce un secret. `SERVICE_KEY` en est un, pas `JIRA_PROJECT_KEY`. */
export const namesSecret = (name: string) => !plainKey(name) && (secretName.test(name.replace(/^(?:env|input):/, "")) || /[-_]key$/i.test(name));
/** Un mot ordinaire sous un nom de secret, comme `auth=none` : le masquer partout abîmerait les réponses. */
const ordinary = /^(?:true|false|none|null|auto|basic|bearer|oauth|\d{1,5})$/i;

/** Un nom de machine, de modèle ou de dossier : des mots et des nombres séparés, pas une suite tirée au hasard. Trois morceaux comme `AB12`, tous de même longueur, forment plutôt un numéro de licence. */
function wordy(text: string): boolean {
  if (/^[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}(?::\d+)?$/.test(text) && !dense(text, 20) || /^[A-Z]{2,18}(?:_[A-Z]{1,18})*(?:_\d{1,8})?$/.test(text) || /^(?:https?:|[~.]{0,2}\/[^/]+\/)/.test(text)) return true;
  const parts = text.split(/[^A-Za-z\d]+/), mixed = parts.filter(part => /\d/.test(part) && /[A-Za-z]/.test(part));
  return (mixed.length < 3 || new Set(mixed.map(part => part.length)).size > 1) && parts.every(part => /^(?:[a-z]{0,18}(?:[A-Z][a-z]{1,18})*\d{0,8}|[A-Za-z]{1,2}\d{0,3}|\d{1,3}(?:x\d{1,3})?[A-Za-z]{1,3})$/.test(part));
}
/** Une valeur privée écrite en clair, là où une référence la ferait demander à la personne. Un réglage ordinaire comme un nom de modèle ou de machine n'en est pas une. */
export function exposed({ review, values }: Draft): boolean {
  const { command = "", cwd = "", url = "", args, keys, inputs, allowedTools = [] } = review;
  return [command, cwd, url, ...args, ...keys, ...inputs, ...allowedTools].some(text => text.includes(hidden) || masked(text) !== text) || Object.entries(values).some(([name, value]) => {
    const rest = value.replace(ref, "").trim(), secret = namesSecret(name) && rest === value.trim();
    return !ordinary.test(rest) && (secret ? isPrivate(true, rest) : !wordy(rest) && (dense(rest, 16) || !/model(?:_(?:name|id))?$/i.test(name) && isPrivate(false, rest)) || masked(value) !== value || commandParts(value).length > 0);
  });
}

/** Un programme affiche souvent la forme décodée de ce qu'il a reçu encodé. */
const decoded = (text: string) => { try { return [text, decodeURIComponent(text)]; } catch { return [text]; } };

/** Les valeurs à utiliser, prêtes à lancer. Les secrets servent seulement à masquer leurs échos. */
export function bind(draft: Draft, bindings: unknown) {
  if (draft.blocked || !record(bindings) || !fields(bindings, draft.review.inputs) || !draft.review.inputs.every(k => clean(bindings[k]) && bindings[k]))
    return bad("Fill in each requested value.");
  const fill = (text: string, encode = (value: string) => value) => text.replace(ref, (all, id: string) => Object.hasOwn(bindings, id) ? encode(bindings[id] as string) : all);
  const values = Object.fromEntries(Object.entries(draft.values).map(([k, v]) => [k, fill(v)]));
  if (draft.review.transport === "http" && Object.values(values).some(v => !v.trim() || v.trim() !== v || /[^\x20-\x7e]/.test(v)))
    return bad("Use printable ASCII header values without leading or trailing whitespace.");
  const args = (draft.args ?? draft.review.args).map(arg => fill(arg)), url = draft.url ?? draft.review.url;
  // Une réponse placée dans un réglage secret l'est aussi, même au milieu d'autre chose.
  const held = new Set(Object.entries(draft.values).filter(([name]) => namesSecret(name)).flatMap(([, text]) => [...text.matchAll(ref)].map(match => match[1]!)));
  const found = [...Object.entries(bindings as Record<string, string>).map(([k, v]) => [v, namesSecret(k) || held.has(k) || !!draft.secrets?.includes(k)] as const), ...Object.entries(values).map(([k, v]) => [v, namesSecret(k)] as const)]
    .flatMap(([v, secret]) => [v, v.trim(), v.replace(/^\S+\s+/, "").trim()].filter(text => isPrivate(secret, text)));
  for (const [index, arg] of args.entries()) if (draft.review.args[index] !== (draft.args ?? draft.review.args)[index]) found.push(arg, arg.replace(/^-{0,2}[\w.-]+=/, ""));
  // Un mot de passe au milieu d'une adresse ou d'un JSON reste un mot de passe, quel que soit le nom du réglage.
  for (const text of [...args, ...Object.values(values)]) found.push(...privateParts(text), ...commandParts(text));
  if (url) found.push(...new URL(url.split("?")[0]!).pathname.split("/").filter(privateSegment));
  for (const [name, value] of url?.includes("?") ? new URL(fill(url, encodeURIComponent)).searchParams : []) if (isPrivate(secret(name, value), value)) found.push(value);
  return { values, args, ...(url === undefined ? {} : { url: fill(url, encodeURIComponent) }), secrets: addSecretVariants([], found.flatMap(decoded).filter(text => text.length >= 4 && !ordinary.test(text))) };
}
