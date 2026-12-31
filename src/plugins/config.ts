// Import purement descriptif : pas d'accès aux fichiers, à process.env ou au réseau.
import { isAbsolute } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { addSecretVariants, maskCredentialPatterns } from "../secrets.ts";
import { alias } from "./schema.ts";
import type { PluginReview } from "./types.ts";

export interface Draft {
  id: string; label: string;
  /** Document original complet, seulement en mémoire privée du service, jamais dans la vue. */
  document: string;
  review: Omit<PluginReview, "revision" | "tools">;
  values: Record<string, string>;
  blocked?: string;
}
const bad = (reason: string): never => { throw new AgentRunError(reason); };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (v: unknown): v is string => typeof v === "string" && v.length <= 2048 && !/[\p{Cc}\p{Cf}]/u.test(v);
const publicText = (v: unknown): v is string => clean(v) && !v.includes("${") && maskCredentialPatterns(v) === v;
const ref = /\$\{((?:input:|env:)?[a-zA-Z_][\w.-]{0,63})\}/g;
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

export function parseConfig(json: string): Draft[] {
  const root = document(json), servers = root.mcpServers ?? root.servers;
  if (Object.hasOwn(root, "mcpServers") === Object.hasOwn(root, "servers") || !record(servers) || !Object.keys(servers).length || Object.keys(servers).length > 12)
    return bad("Provide one mcpServers or servers object with 1–12 entries.");
  const inputs = new Set<string>();
  let issue = fields(root, ["mcpServers", "servers", "inputs"]) ? undefined : "Unsupported top-level option. No server can run.";
  if (root.inputs !== undefined) {
    if (!Array.isArray(root.inputs) || !root.inputs.every(input => {
      if (!record(input) || !fields(input, ["id", "type", "description", "password"]) || input.type !== "promptString" ||
          typeof input.id !== "string" || !/^[a-zA-Z_][\w.-]{0,63}$/.test(input.id) || inputs.has(input.id) ||
          input.password !== undefined && typeof input.password !== "boolean" || input.description !== undefined && !clean(input.description)) return false;
      inputs.add(input.id); return true;
    })) issue = "Only promptString inputs are supported. Commands and defaults are never evaluated.";
  }
  return Object.entries(servers).map(([label, item]) => {
    if (!publicText(label) || !/^[\w.-]{1,48}$/.test(label)) return bad("Use public server names with letters, digits, dots, dashes or underscores.");
    const draft: Draft = { id: alias(label), label, document: json, review: { transport: "unsupported", args: [], keys: [], sources: [], inputs: [], timeoutMs: 10000 }, values: {} };
    const blocked = (reason: string) => ({ ...draft, blocked: reason });
    if (issue) return blocked(issue);
    if (!record(item)) return blocked("Expected a server object.");
    if ("oauth" in item || "auth" in item) return blocked("OAuth and custom auth flows are not supported. Use headers with secret references.");
    if ("type" in item && "transport" in item) return blocked("Use either type or transport, not both.");
    const mode = "type" in item ? item.type : "transport" in item ? item.transport : "command" in item ? "stdio" : "http";
    const stdio = mode === "stdio";
    if (!stdio && !same(mode, ["http", "streamable-http", "streamableHttp", "streamableHTTP"])) return blocked("Only stdio and Streamable HTTP are supported. No SSE fallback.");
    const view = draft.review;
    view.transport = stdio ? "stdio" : "http";
    if (!fields(item, ["type", "transport", "disabled", "enabled", "timeoutMs", "timeout", "allowedTools", ...(stdio ? ["command", "cwd", "args", "env"] : ["url", "headers"])]))
      return blocked("Unsupported server option. Use the documented fields only; automatic approval is never allowed.");
    if ("disabled" in item && "enabled" in item || "disabled" in item && typeof item.disabled !== "boolean" || "enabled" in item && typeof item.enabled !== "boolean") return blocked("Invalid enabled/disabled option.");
    if (item.disabled === true || item.enabled === false) return blocked("Disabled in the file. Edit to request access.");
    if ("timeoutMs" in item && "timeout" in item) return blocked("Specify a single timeout.");
    const timeout = "timeoutMs" in item ? item.timeoutMs : "timeout" in item ? item.timeout : view.timeoutMs;
    if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 500 || timeout > 30000) return blocked("Use a timeout of 500–30000 milliseconds.");
    view.timeoutMs = timeout;
    if (item.allowedTools !== undefined) {
      if (!Array.isArray(item.allowedTools) || !item.allowedTools.length || !item.allowedTools.every(name => typeof name === "string" && /^[\w.-]{1,64}$/.test(name) && publicText(name))) return blocked("Use a nonempty allowedTools list of exact names.");
      view.allowedTools = item.allowedTools;
    }
    if (stdio) {
      if (!publicText(item.command) || !isAbsolute(item.command) || process.platform === "win32") return blocked("Use an absolute executable path on macOS or Linux. No shell or PATH lookup.");
      if (item.cwd !== undefined && (!publicText(item.cwd) || !isAbsolute(item.cwd))) return blocked("Use an absolute working directory.");
      if (item.args !== undefined && (!Array.isArray(item.args) || item.args.length > 64 || !item.args.every(arg => publicText(arg) && !/(?:token|password|secret|api[-_]?key|authorization)(?:=|$)/i.test(arg)))) return blocked("Use separate public arguments. Put secrets and references in env, never in arguments.");
      view.command = item.command; view.args = item.args ?? []; view.cwd = item.cwd ?? "/";
    } else {
      try {
        if (!publicText(item.url) || /[?#@\\\s]/.test(item.url)) throw new Error();
        const url = new URL(item.url);
        if (url.username || url.password || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) throw new Error();
        view.url = url.href;
      } catch { return blocked("Use HTTPS or loopback HTTP without user info, query, variables or fragment."); }
    }
    const key = stdio ? "env" : "headers", map = key in item ? item[key] : {};
    if (!record(map) || Object.keys(map).length > 32) return blocked("Use a short key/value object for env or headers.");
    const required = new Set<string>();
    for (const [k, v] of Object.entries(map)) {
      if (!clean(v) || !v || !(stdio ? /^[a-zA-Z_][\w]{0,79}$/.test(k) : /^[a-zA-Z][\w-]{0,79}$/.test(k)) || view.keys.some(name => name.toLowerCase() === k.toLowerCase()) ||
          (!stdio && /^(host|connection|content-.*|accept|transfer-encoding|upgrade|cookie|origin|referer|proxy-.*|mcp-.*|sec-.*|trailer|te)$/i.test(k))) return blocked("Invalid, duplicate or reserved header or environment key.");
      if (v.replace(ref, "").includes("${")) return blocked("Unsupported variable reference. Command inputs cannot run.");
      if (stdio && /^(?:LD_|DYLD_|NODE_|PYTHON|RUBY|PERL|JAVA_|_JAVA|JDK_|BASH|ZDOTDIR|GIT_|NPM_|VSCODE_|OCTAVE_|HARNESS_|PATH$|HOME$|ENV$|SHELL$|LOGNAME$|USER$|TERM$)/i.test(k))
        return blocked("Environment settings that can change startup or load code are not supported.");
      const references = [...v.matchAll(ref)];
      if (stdio && references.length && (references.length !== 1 || references[0]![0] !== v)) return blocked("Use a single reference for each environment variable.");
      const prompt = stdio && !references.length;
      const source = prompt ? `env:${k} (enter again; file value not used)` : references.map(m => m[1]).join(", ") || "literal (hidden)";
      view.sources.push(`${k} ← ${source}`);
      if (prompt) required.add(`env:${k}`);
      for (const found of references) {
        const name = found[1]!;
        if (name.startsWith("input:") && !inputs.has(name.slice(6))) return blocked("Declare input references in inputs as promptString.");
        required.add(name);
      }
      view.keys.push(k); draft.values[k] = prompt ? "${env:" + k + "}" : v;
    }
    view.inputs = [...required];
    return draft;
  });
}

export function bind(draft: Draft, bindings: unknown) {
  if (draft.blocked || !record(bindings) || !fields(bindings, draft.review.inputs) || !draft.review.inputs.every(k => clean(bindings[k]) && bindings[k]))
    return bad("Fill in each requested value.");
  const values = Object.fromEntries(Object.entries(draft.values).map(([k, v]) => [k, v.replace(ref, (_, id: string) => bindings[id] as string)]));
  if (draft.review.transport === "http" && Object.values(values).some(v => !v.trim() || v.trim() !== v || /[^\x20-\x7e]/.test(v)))
    return bad("Use printable ASCII header values without leading or trailing whitespace.");
  const secrets = addSecretVariants([], [...Object.values(bindings) as string[], ...Object.values(values)].flatMap(v => [v, v.trim(), v.replace(/^\S+\s+/, "").trim()]));
  return { values, secrets };
}
