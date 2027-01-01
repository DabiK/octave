// Ce que les éditeurs donnent à copier : adresse, commande, `claude mcp add …` ou mcp.json. Lecture seule, partagée par la page et le terminal.
import { argument, hidden, masked, plainAddress, plainCommand, privateSegment } from "./private.ts";

export interface Pasted { name: string; /** mcp.json équivalent, que le service valide. */ json: string; kind: "url" | "program"; /** Adresse ou commande, sans valeur privée. */ detail: string; /** Ce que le fichier règle en plus : dossier, variables ou en-têtes, par leur nom. */ also?: string }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const runners = /^(?:npx|uvx|docker|bunx|node|deno|python[\d.]*|uv|pnpm|pipx)$/;
const generic = new Set(["mcp", "api", "www", "server", "servers", "com", "app", "dev", "io", "ai", "org", "net", "co", "v1", "v2", "sse", "http", "localhost", "latest"]);

const options = {
  npx: { named: ["-p", "--package"], valued: ["--registry", "--cache", "--loglevel", "--userconfig", "--prefix", "-w", "--workspace"],
    alone: ["-y", "--yes", "-q", "--quiet", "-s", "--silent", "--no", "--no-install", "--offline", "--prefer-offline", "--prefer-online", "--ignore-existing"] },
  uvx: { named: ["--from"], valued: ["-p", "--python", "-w", "--with", "--with-editable", "--with-requirements", "--index", "--index-url", "-i", "--default-index", "--extra-index-url", "-f", "--find-links", "--index-strategy", "--keyring-provider",
    "--refresh-package", "-P", "--upgrade-package", "--reinstall-package", "--prerelease", "--resolution", "--exclude-newer", "--link-mode", "-c", "--constraints", "--overrides", "-b", "--build-constraints", "--env-file", "--cache-dir",
    "--directory", "--project", "--config-file", "--color", "--allow-insecure-host", "--python-platform"],
    alone: ["-q", "--quiet", "-v", "--verbose", "--isolated", "-n", "--no-cache", "--refresh", "-U", "--upgrade", "--reinstall", "--offline", "--native-tls", "--no-config", "--no-progress", "--managed-python", "--no-managed-python", "--no-python-downloads"] },
};
/** Position du paquet dans les arguments de npx ou uvx. Une option inconnue suivie d'un mot laisse un doute, et ce mot peut être une clé : ne rien nommer. */
export function packageAt(kind: "npx" | "uvx", args: readonly string[]): { index: number; prefix: string; spec: string } | undefined {
  const { named, valued, alone } = options[kind], at = (index: number, prefix = "") => args[index] === undefined ? undefined : { index, prefix, spec: args[index].slice(prefix.length) };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!, flag = named.find(name => arg.startsWith(`${name}=`));
    if (flag) return at(index, `${flag}=`);
    if (arg === "--" || named.includes(arg)) return at(index + 1);
    if (valued.includes(arg)) index++;
    else if (!arg.startsWith("-")) return at(index);
    else if (!alone.includes(arg) && !arg.includes("=") && args[index + 1]?.startsWith("-") === false) return undefined;
  }
  return undefined;
}

/** Découpe une commande copiée, guillemets compris, sans rien exécuter ni développer. */
function words(text: string): string[] | undefined {
  const found: string[] = [];
  let word = "", open = "", started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (open) { if (c === open) open = ""; else if (c === "\\" && open === '"' && /["\\$`]/.test(text[i + 1] ?? "")) word += text[++i]; else word += c; }
    else if (c === "'" || c === '"') { open = c; started = true; }
    else if (c === "\\") { const next = text[++i]; if (next !== undefined && next !== "\n" && next !== "\r") { word += next; started = true; } }
    else if (/\s/.test(c)) { if (started) found.push(word); word = ""; started = false; }
    // Un enchaînement de commandes n'est pas un serveur.
    else if (/[;|&<>`]/.test(c)) return undefined;
    else { word += c; started = true; }
  }
  if (open) return undefined;
  if (started) found.push(word);
  return found;
}

function named(source: string): string {
  const parts = source.toLowerCase().split(/[^a-z0-9]+/).filter(part => part && !generic.has(part) && !/^\d+$/.test(part));
  return parts.slice(0, 3).join("-").slice(0, 40) || "server";
}

function fromAddress(address: string): string {
  const { hostname, pathname } = new URL(address);
  // Certains services mettent leur clé dans l'adresse : le nom, lui, est montré partout et lu par le modèle.
  const host = hostname.split(".").filter(part => !generic.has(part) && !/^\d+$/.test(part) && !privateSegment(part));
  // learn.microsoft.com : le nom de l'éditeur est le plus à droite, le service juste avant.
  return named(host.length ? host.slice(-2).reverse().join("-") : pathname.split("/").filter(part => !privateSegment(part)).join("-"));
}

function fromCommand(command: string, args: string[]): string {
  const valued = new Set(["-p", "--package", "--from", "--python", "--with", "--registry"]);
  const readable = (arg: string, i: number) => !arg.startsWith("-") && argument(arg, args[i - 1] ?? "").shown === arg;
  if (command === "docker") {
    const image = args.findLast((arg, i) => /^[\w.-]+(?:[/:][\w./:@-]+)+$/.test(arg) && readable(arg, i)) ?? args.findLast(readable) ?? command;
    return named(image.split("/").at(-1)!.split(/[:@]/)[0]!);
  }
  // Une ligne qu'Octave n'a pas su découper peut contenir une clé : aucun de ses mots ne sert de nom.
  if (/[;|&<>`"'=]|\s-/.test(command) || /\s/.test(command) && !command.startsWith("/")) return "server";
  if (!runners.test(command)) return named(command.split("/").at(-1)!);
  const found = command === "npx" || command === "uvx" ? packageAt(command, args) : undefined;
  const spec = found && !found.prefix && readable(found.spec, found.index) ? found.spec : args.find((arg, i) => readable(arg, i) && (!valued.has(args[i - 1] ?? "") || ["-p", "--package", "--from"].includes(args[i - 1]!))) ?? command;
  const [, scope, name] = /^(?:@([^/]+)\/)?([^@]+)/.exec(spec) ?? [], short = named(name ?? spec);
  return short === "server" || short === "devtools" ? named(`${scope ?? ""}-${name ?? ""}`) : short.replace(/^server-/, "");
}

const quoted = (text: string) => /^[\w@%+=:,./•-]+$/.test(text) ? text : `'${text}'`;
const shown = (command: string, args: string[]) => [plainCommand(command).split(/\s+/).map((part, i, all) => argument(part, all[i - 1] ?? "").shown).join(" "),
  ...args.map((arg, i) => quoted(argument(arg, args[i - 1] ?? command).shown))].join(" ");

/** Dossier, variables et en-têtes d'un serveur, en une ligne : ils peuvent changer ce qui tourne ou ce qui est envoyé. Jamais une valeur. */
export function settingsLine({ cwd, keys, url }: { cwd?: string; keys: readonly string[]; url?: string }): string | undefined {
  const names = keys.map(key => /^[A-Za-z_][\w-]{0,79}$/.test(key) && masked(key) === key ? key : hidden);
  return [...(cwd ? [`Works in ${masked(cwd)}.`] : []), ...(names.length ? [`${url ? "Sends" : "Sets"} ${names.join(", ")}.`] : [])].join(" ") || undefined;
}

/** `NOM=valeur` avant le programme. */
function variables(tokens: string[]): Record<string, string> {
  const found: Record<string, string> = {};
  while (tokens[0] && /^[A-Za-z_]\w*=/.test(tokens[0])) { const [key, value] = tokens.shift()!.split(/=(.*)/s); found[key!] = value ?? ""; }
  return found;
}
/** Une commande entière écrite dans le seul champ `command` est découpée avant d'être montrée. Un chemin peut contenir des espaces, pas des options. */
function split(server: Record<string, unknown>): Record<string, unknown> {
  const { command, args, env } = server;
  if (typeof command !== "string" || !/\s/.test(command.trim()) || command.startsWith("/") && !/\s-/.test(command)) return server;
  const tokens = words(command) ?? [], given = variables(tokens), [first, ...rest] = tokens;
  if (!first) return server;
  const all = { ...given, ...(object(env) ? env : {}) };
  return { ...server, command: first, args: [...rest, ...(Array.isArray(args) ? args : [])], ...(Object.keys(all).length ? { env: all } : {}) };
}

function program(tokens: string[], name?: string, env: Record<string, string> = {}): Pasted | undefined {
  const rest = [...tokens], all = { ...env, ...variables(rest) }, [command, ...args] = rest;
  if (!command || !/^[\w./+-]+$/.test(command)) return undefined;
  const label = name ?? fromCommand(command.split("/").at(-1)!, args);
  return entry(label, { command, args, ...(Object.keys(all).length ? { env: all } : {}) });
}

function entry(name: string, given: Record<string, unknown>, inputs?: unknown): Pasted | undefined {
  const server = split(given);
  const url = typeof server.url === "string" ? server.url : typeof server.serverUrl === "string" ? server.serverUrl : undefined;
  const args = Array.isArray(server.args) ? server.args.map(String) : [], { serverUrl: _, ...rest } = server;
  if (!url && typeof server.command !== "string") return undefined;
  const json = JSON.stringify({ mcpServers: { [name]: { ...rest, ...(url ? { url } : {}) } }, ...(inputs === undefined ? {} : { inputs }) });
  const set = url ? server.headers : server.env, also = settingsLine({ cwd: !url && typeof server.cwd === "string" ? server.cwd : undefined, keys: object(set) ? Object.keys(set) : [], url });
  return { name, json, ...(url ? { kind: "url", detail: plainAddress(url) } : { kind: "program", detail: shown(server.command as string, args) }), ...(also ? { also } : {}) };
}

/** `claude mcp add`, `codex mcp add`, `gemini mcp add` et `code --add-mcp` : la même information sous une autre forme. */
function client(tokens: string[]): Pasted | undefined {
  const env: Record<string, string> = {}, headers: Record<string, string> = {}, free: string[] = [];
  let http = false, i = 3;
  for (; i < tokens.length; i++) {
    const token = tokens[i]!, [flag, joined] = token.startsWith("--") ? token.split(/=(.*)/s) : [token], value = () => joined ?? tokens[++i] ?? "";
    if (token === "--") { i++; break; }
    if (flag === "-t" || flag === "--transport") http = value() !== "stdio";
    else if (flag === "-s" || flag === "--scope" || flag === "--bearer-token-env-var") value();
    else if (flag === "-e" || flag === "--env") { const [key, text] = value().split(/=(.*)/s); env[key!] = text ?? ""; }
    else if (flag === "-H" || flag === "--header") { const [key, text] = value().split(/:\s*(.*)/s); headers[key!] = text ?? ""; }
    else if (flag === "--url") { http = true; free[1] = value(); }
    else if (token.startsWith("-") && free.length < 2) return undefined;
    else { free.push(token); if (free.length === 2 && !http && !/^https?:/.test(token)) { i++; break; } }
  }
  const [name, second] = free;
  if (!name) return undefined;
  if (second && /^https?:/.test(second)) return entry(name, { type: "http", url: second, ...(Object.keys(headers).length ? { headers } : {}) });
  return program([...(second ? [second] : []), ...tokens.slice(i)], name, env);
}

function document(text: string): Pasted[] {
  let value: unknown;
  // Les extraits de documentation omettent souvent les accolades du dehors.
  for (const candidate of [text, `{${text.replace(/,\s*$/, "")}}`]) try { value = JSON.parse(candidate); break; } catch { /* Essayer l'autre forme. */ }
  if (!object(value)) return [];
  const nested = object(value.mcp) ? value.mcp : value, servers = nested.mcpServers ?? nested.servers ?? (nested.command || nested.url || nested.serverUrl ? undefined : nested);
  if (servers === undefined) {
    const { name, ...given } = nested, server = split(given), { command = "", args } = server, address = server.url ?? server.serverUrl;
    const label = typeof name === "string" && name ? name : typeof address === "string" && URL.canParse(address) ? fromAddress(address) : fromCommand(String(command), Array.isArray(args) ? args.map(String) : []);
    const one = entry(label, server); return one ? [one] : [];
  }
  return object(servers) ? Object.entries(servers).flatMap(([name, server]) => object(server) ? entry(name, server, nested.inputs) ?? [] : []) : [];
}

/** Les serveurs reconnus, chacun sous son propre identifiant, ou rien s'il s'agit d'une simple recherche. */
export const readPaste = (input: string): Pasted[] => distinct(recognized(input));

function recognized(input: string): Pasted[] {
  const text = input.trim().replace(/^```\w*\n([\s\S]*?)\n?```$/, "$1").trim();
  if (!text || text.length > 65536) return [];
  const clean = (found: (Pasted | undefined)[]) => found.flatMap(item => {
    if (!item) return [];
    const name = item.name.normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^[^A-Za-z0-9]+|-+$/g, "").slice(0, 48) || "server";
    return [name === item.name ? item : { ...item, name, json: item.json.replace(`{"mcpServers":{${JSON.stringify(item.name)}:`, () => `{"mcpServers":{${JSON.stringify(name)}:`) }];
  });
  if (/^https?:\/\/\S+$/i.test(text)) return URL.canParse(text) ? clean([entry(fromAddress(text), { url: text })]) : [];
  if (/^[{"]/.test(text)) return clean(document(text));
  const tokens = words(text.replace(/^\$\s+/, ""));
  if (!tokens || tokens.length < 2) return [];
  if (/^(?:claude|codex|gemini|cursor|qwen)$/.test(tokens[0]!) && tokens[1] === "mcp" && tokens[2] === "add") return clean([client(tokens)]);
  const first = tokens.find(token => !/^[A-Za-z_]\w*=/.test(token)) ?? "";
  return runners.test(first) || first.startsWith("/") ? clean([program(tokens)]) : [];
}

const identifier = (name: string) => name.replace(/[.-]/g, "_");
/** Un nom libre pour chacun, entre eux et parmi ceux déjà pris. */
export function distinct(items: Pasted[], taken: (id: string) => boolean = () => false): Pasted[] {
  const ids = new Set<string>();
  return items.map(item => { const one = renamed(item, id => ids.has(id) || taken(id)); ids.add(identifier(one.name)); return one; });
}
/** Un nom libre pour ce profil. Deux comptes du même service peuvent coexister. */
export function renamed(item: Pasted, taken: (id: string) => boolean): Pasted {
  let name = item.name;
  for (let n = 2; taken(identifier(name)) && n < 50; n++) name = `${item.name}-${n}`;
  return name === item.name ? item : { ...item, name, json: item.json.replace(`{"mcpServers":{${JSON.stringify(item.name)}:`, () => `{"mcpServers":{${JSON.stringify(name)}:`) };
}
