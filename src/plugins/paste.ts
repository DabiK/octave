// Ce que les éditeurs donnent à copier : adresse, commande, `claude mcp add …` ou mcp.json. Lecture seule, partagée par la page et le terminal.
import { argument, hidden, masked, placeholder, plainAddress, plainCommand, privateSegment, shownAddress } from "./private.ts";

export interface Pasted { name: string; /** mcp.json équivalent, que le service valide. */ json: string; kind: "url" | "program"; /** Adresse ou commande, sans valeur privée. */ detail: string; /** Ce que le fichier règle en plus : dossier, variables ou en-têtes, par leur nom. */ also?: string }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const runners = /^(?:npx|uvx|docker|podman|bunx|node|deno|python[\d.]*|uv|pnpm|pipx)$/;
const generic = new Set(["mcp", "api", "www", "server", "servers", "com", "app", "dev", "io", "ai", "org", "net", "co", "v1", "v2", "sse", "http", "localhost", "latest",
  // `plugins.propose` cacherait un plugin de ce nom.
  "propose"]);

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
  return parts.slice(0, 3).join("-").slice(0, 40).replace(/-+$/, "") || "server";
}

function fromAddress(address: string): string {
  const { hostname, pathname } = new URL(address);
  // Certains services mettent leur clé dans l'adresse : le nom, lui, est montré partout et lu par le modèle.
  const host = hostname.split(".").filter(part => !generic.has(part) && !/^\d+$/.test(part) && !privateSegment(part));
  // learn.microsoft.com : le nom de l'éditeur est le plus à droite, le service juste avant.
  return named(host.length ? host.slice(-2).reverse().join("-") : pathname.split("/").filter(part => !privateSegment(part)).join("-"));
}

/** Un script local porte le nom de son dossier : `weather/build/index.js` est `weather`. */
function fromPath(path: string): string {
  const filler = /^(?:\.*|~|index|main|dist|build|src|bin|out|lib|run|start|server|cli|app)$/i;
  return named(path.replace(/\.\w+$/, "").split("/").findLast(part => !filler.test(part) && !privateSegment(part)) ?? "");
}

/** Ce qui démarre vraiment. `rest` : ce qu'il reçoit. */
export interface Started { kind: "package" | "image" | "module" | "program"; spec: string; rest: string[] }
type Launcher = { kind: Started["kind"]; /** L'option qui nomme le paquet. */ named?: string[]; /** Options suivies d'une valeur. */ valued?: string[]; alone?: RegExp };
const uv = { valued: ["-p", "--python", "--prerelease", "--resolution", "--exclude-newer", "--color", "-P", "--upgrade-package", "--refresh-package"],
  alone: /^(?:-q|--quiet|-v|--verbose|--isolated|-n|--no-cache|--refresh|-U|--upgrade|--reinstall|--offline|--native-tls|--no-config|--no-progress|--managed-python|--no-managed-python|--no-python-downloads|--frozen|--locked|--no-sync|--no-project)$/ };
const launchers: Record<string, Launcher> = {
  npx: { kind: "package", named: ["-p", "--package"], valued: ["--loglevel"], alone: /^(?:-y|--yes|-q|--quiet|-s|--silent|--no-install|--offline|--prefer-offline|--prefer-online|--ignore-existing)$/ },
  bunx: { kind: "package", named: ["-p", "--package"], alone: /^(?:-y|--bun|--silent|--verbose)$/ },
  "pnpm dlx": { kind: "package", named: ["--package"], alone: /^(?:-s|--silent)$/ },
  "pipx run": { kind: "package", named: ["--spec"], valued: ["--python"], alone: /^(?:-q|--quiet|--no-cache)$/ },
  uvx: { kind: "package", named: ["--from"], ...uv }, "uv tool run": { kind: "package", named: ["--from"], ...uv }, "uv run": { kind: "program", ...uv, valued: [...uv.valued, "-w", "--with"] },
  "deno run": { kind: "program", alone: /^(?:-[ANRWESq]+|--quiet|--allow-[a-z]+(?:=\S*)?|--no-prompt|--no-lock)$/ },
  node: { kind: "program", alone: /^--(?:no-warnings|enable-source-maps|experimental-strip-types)$/ }, python: { kind: "program", alone: /^-u$/ },
  "docker run": { kind: "image", alone: /^(?:-(?:i|t|d|it|ti)|--rm|--interactive|--tty|--detach|--init|--privileged|--read-only|--no-healthcheck)$/,
    valued: ["-e", "--env", "--env-file", "-v", "--volume", "-p", "--publish", "--name", "--network", "--net", "-w", "--workdir", "-u", "--user", "--mount", "--platform", "-l", "--label", "-m", "--memory", "--cpus", "--gpus", "--pull",
      "--add-host", "-h", "--hostname", "--security-opt", "--cap-add", "--cap-drop", "--tmpfs", "--shm-size", "--device", "--dns", "--ipc", "--ulimit", "--restart", "--log-driver", "--log-opt", "--stop-timeout", "--stop-signal"] },
};
const baseName = (command: string) => command.split("/").at(-1)!.replace(/^python[\d.]+$/, "python").replace(/^podman$/, "docker");
const within = (folder: string, path: string) => path.startsWith("/") ? path : `${folder.replace(/\/+$/, "")}/${path.replace(/^(?:\.\/)+/, "")}`;
/** `https://connu.example@autre.example` mène au second site, et un autre protocole ne se lit pas comme une adresse. */
function clearSite(spec: string): boolean {
  const text = spec.replace(/^git\+/, "");
  if (!/^https?:\/\/[^\s\\]+$/.test(text) || !URL.canParse(text)) return false;
  const { username, password } = new URL(text);
  return !username && !password;
}
/** Ce que la personne lit, sans la version : le paquet, l'image ou le chemin en entier. */
export function inWords({ kind, spec }: Started): string {
  if (/^(?:git\+)?https?:\/\//.test(spec)) { const { host, pathname } = new URL(spec.replace(/^git\+/, "")); return host + pathname.replace(/(?:\.git)?(?:@[^/]*)?\/?$/, ""); }
  return kind === "image" ? spec.replace(/@sha256:[\da-f]+$/, "") : kind === "package" ? spec.replace(/(?<=[\w\]])(?:@|==)[\w.+-]+$/, "") : spec;
}
/** Rien au moindre doute, comme une option inconnue, une autre source ou deux paquets : un mot voisin peut porter n'importe quel nom. `cwd` : là où un script est cherché. */
export function launched(command: string, given: readonly string[], cwd?: string): Started | undefined {
  const base = baseName(command), args = [...given];
  if (!runners.test(base)) return { kind: "program", spec: command, rest: args };
  let folder = cwd, moved = false;
  const place = () => { if (base === "uv" && (args[0] === "--directory" || args[0] === "--project") && args[1]) { if (args[0] === "--directory") folder = within(folder ?? ".", args[1]); moved = true; args.splice(0, 2); return true; } return false; };
  while (place());
  const lead = launchers[base] ? [] : args[0] === "tool" ? args.splice(0, 2) : args.splice(0, 1), rules = launchers[[base, ...lead].join(" ")];
  if (!rules) return undefined;
  const { kind, named: naming = [], valued = [], alone = /^$/ } = rules, found: string[] = [];
  // Un Python désigné par son chemin est un autre programme que celui annoncé.
  const odd = (name: string, value = "") => kind !== "image" && (name === "-p" || name === "--python") && !/^(?:c?python|pypy)?-?[<>=~!,\d.]+$/i.test(value);
  let word: string | undefined;
  for (;;) {
    if (place()) continue;
    const arg = args.shift(), joined = /^(--[\w-]+)=(.+)$/s.exec(arg ?? "");
    if (arg === undefined) break;
    if (base === "python" && arg === "-m") return args[0] && !args[0].includes("://") && cwd === undefined ? { kind: "module", spec: args[0], rest: args.slice(1) } : undefined;
    if (naming.includes(arg)) { const next = args.shift(); if (!next) return undefined; found.push(next); }
    else if (joined && naming.includes(joined[1]!)) found.push(joined[2]!);
    else if (valued.includes(arg)) { if (odd(arg, args.shift())) return undefined; }
    else if (joined && valued.includes(joined[1]!)) { if (odd(joined[1]!, joined[2])) return undefined; }
    else if (alone.test(arg)) continue;
    else if (arg !== "--" && arg.startsWith("-")) return undefined;
    else { word = arg === "--" ? args.shift() : arg; break; }
  }
  if (!word || found.length > 1) return undefined;
  if (kind === "image") return word.includes("://") ? undefined : { kind, spec: word, rest: args };
  if ((base === "deno" || base === "uv" && kind === "program") && word.includes("://")) return clearSite(word) ? { kind, spec: word, rest: args } : undefined;
  if (kind === "program" && !(base === "deno" && /^(?:npm|jsr):/.test(word))) {
    // `uv run python serveur.py` : c'est le script qui compte. Un autre lanceur peut venir du projet ou d'un paquet ajouté, sous le même nom.
    if (base === "uv" && runners.test(baseName(word))) return /^python[\d.]*$/.test(word) ? launched(word, args, folder) : undefined;
    // Sans chemin ni `.py`, `uv run` lance une commande du projet et non un fichier.
    return { kind, spec: base === "uv" && !/\/|\.py$/.test(word) ? word : within(folder ?? ".", word), rest: args };
  }
  const [spec = word] = found, started: Started = { kind: "package", spec, rest: args };
  // `paquet@npm:autre` et `paquet@https://…` lancent autre chose que ce paquet, comme un dossier donné à uv.
  if (moved || spec.includes("://") && !clearSite(spec) || /^(?:npm:|jsr:)?(?:@[\w.-]+\/)?[\w.-]+(?:\[[^\]]*\])?\s*@\s*\S*[:/]/.test(spec)) return undefined;
  // Après `--package` ou `--from`, c'est ce mot qui démarre : seul celui du paquet lui-même laisse son nom dire vrai.
  const own = (text: string) => text.toLowerCase().replace(/[-_.]+/g, "-");
  return !found.length || !runners.test(baseName(word)) && own(word.replace(/\.exe$/, "")) === own(inWords(started).split("/").at(-1)!.replace(/\[.*$/, "")) ? started : undefined;
}
/** `mcp-remote` ne fait que joindre sa première adresse : c'est elle qui compte. */
export function remoteAddress(started: Started | undefined): string | undefined {
  if (started?.kind !== "package" || !/^(?:npm:)?mcp-remote(?:@[\w.-]+)?$/.test(started.spec)) return undefined;
  const rest = [...started.rest];
  for (let at; (at = rest.indexOf("--header")) >= 0;) rest.splice(at, 2);
  return /^https?:\/\//.test(rest[0] ?? "") && URL.canParse(rest[0]!) ? rest[0] : undefined;
}
function fromSpec({ kind, spec }: Started): string {
  if (kind === "image") return named(spec.split("/").at(-1)!.split(/[:@]/)[0]!);
  if (/^(?:git\+)?https?:\/\//.test(spec)) return named(spec.replace(/(?:\.git)?(?:@[^/]*)?$/, "").split("/").at(-1)!);
  if (/^(?:\.{0,2}|~)\/|\.(?:[cm]?[jt]s|py)$/.test(spec)) return fromPath(spec);
  const [, scope, name] = /^(?:npm:|jsr:)?(?:@([^/]+)\/)?([^@=]+)/.exec(spec) ?? [], short = named(name ?? spec);
  return short === "server" || short === "devtools" ? named(`${scope ?? ""}-${name ?? ""}`) : short.replace(/^server-/, "");
}

/** Le nom d'un serveur d'après ce qu'il joint ou lance, quel que soit celui qu'un fichier lui donne. */
export function targetName({ url, command = "", args }: { url?: string; command?: string; args: string[] }): string {
  const address = url ?? (/^[\w./+-]+$/.test(command) ? remoteAddress(launched(command, args)) : undefined);
  if (address) return URL.canParse(address) ? fromAddress(address) : "server";
  const started = /^[\w./+-]+$/.test(command) ? launched(command, args) : undefined;
  return started && argument(started.spec, "").shown === started.spec ? fromSpec(started) : fromCommand(command.startsWith("/") ? command.split("/").at(-1)! : command, args);
}

/** Quand rien ne dit avec certitude ce qui démarre : le premier mot lisible qui peut être un paquet. */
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
  return fromSpec({ kind: "package", spec, rest: [] });
}

const quoted = (text: string) => /^[\w@%+=:,./•-]+$/.test(text) ? text : text.includes("'") ? `"${text.replace(/["\\]/g, "\\$&")}"` : `'${text}'`;
const shown = (command: string, args: string[]) => [plainCommand(command).split(/\s+/).map((part, i, all) => argument(part, all[i - 1] ?? "").shown).join(" "),
  ...args.map((arg, i) => quoted(argument(arg, args[i - 1] ?? command).shown))].join(" ");

/** Dossier, variables et en-têtes d'un serveur, en une ligne : ils peuvent changer ce qui tourne ou ce qui est envoyé. Jamais une valeur, sauf celles de `plain`, déjà jugées publiques. */
export function settingsLine({ cwd, keys, url }: { cwd?: string; keys: readonly string[]; url?: string }, plain: Record<string, string> = {}): string | undefined {
  const names = keys.map(key => /^[A-Za-z_][\w-]{0,79}$/.test(key) && masked(key) === key ? Object.hasOwn(plain, key) ? `${key}=${JSON.stringify(plain[key])}` : key : hidden);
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
  // La forme Windows de la même commande.
  if (typeof command === "string" && /^cmd(?:\.exe)?$/i.test(command) && Array.isArray(args) && /^\/c$/i.test(String(args[0])) && typeof args[1] === "string") return split({ ...server, command: args[1], args: args.slice(2) });
  if (typeof command !== "string" || !/\s/.test(command.trim()) || command.startsWith("/") && !/\s-/.test(command)) return server;
  const tokens = words(command) ?? [], given = variables(tokens), [first, ...rest] = tokens;
  if (!first) return server;
  const all = { ...given, ...(object(env) ? env : {}) };
  return { ...server, command: first, args: [...rest, ...(Array.isArray(args) ? args : [])], ...(Object.keys(all).length ? { env: all } : {}) };
}

function program(tokens: string[], name?: string, env: Record<string, string> = {}): Pasted | undefined {
  const rest = [...tokens], all = { ...env, ...variables(rest) }, [command, ...args] = rest;
  if (!command || !/^[\w./+-]+$/.test(command)) return undefined;
  const label = name ?? targetName({ command, args });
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

const only = (json: string) => Object.entries(JSON.parse(json).mcpServers)[0] as [string, Record<string, unknown>];
/** Les variables ou en-têtes écrits avec leur valeur, et non laissés à remplir. */
export function literals(json: string): { keys: string[]; cwd?: string; plain: Record<string, string>; allowedTools?: string[]; timeout?: number } {
  const [, server] = only(json), set = server.url ? server.headers : server.env, keys = object(set) ? set : {};
  const asked = (value: string) => { const rest = value.replace(/^(?:Bearer|Basic|Token)\s+/i, "").trim(); return /^\$\{[^${}]+\}$/.test(rest) || !rest.includes("${") && placeholder.test(rest); };
  const plain = Object.fromEntries(Object.entries(keys).filter(([, value]) => !asked(String(value))).map(([key, value]) => [key, String(value)]));
  const { cwd, allowedTools, timeoutMs, timeout = timeoutMs } = server;
  return { keys: Object.keys(keys), plain, ...(typeof cwd === "string" ? { cwd } : {}), ...(Array.isArray(allowedTools) ? { allowedTools } : {}), ...(typeof timeout === "number" ? { timeout } : {}) };
}
/** Un serveur déjà vérifié sans clé, avec toutes ses valeurs : ce que l'agent a écrit, la personne le lit en entier. Ce qu'elle remplira reste un simple nom. */
export function inFull(item: Pasted): Pasted {
  const [, { url }] = only(item.json), { plain, allowedTools, timeout, ...set } = literals(item.json), { also: _, ...rest } = item;
  const also = [settingsLine({ ...set, url: url as string | undefined }, plain), allowedTools && `Limited to ${allowedTools.join(", ")}.`, timeout !== undefined && `Waits up to ${timeout / 1000} s.`].filter(Boolean).join(" ");
  return { ...rest, ...(typeof url === "string" ? { detail: shownAddress(url) } : {}), ...(also ? { also } : {}) };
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
    const label = typeof name === "string" && name ? name : targetName({ url: typeof address === "string" ? address : undefined, command: String(command), args: Array.isArray(args) ? args.map(String) : [] });
    const one = entry(label, server); return one ? [one] : [];
  }
  return object(servers) ? Object.entries(servers).flatMap(([name, server]) => object(server) ? entry(name, server, nested.inputs) ?? [] : []) : [];
}

/** La commande qui ajoute ce serveur depuis un terminal : la forme courte quand elle suffit, sinon tout le mcp.json. Un shell n'y remplace aucune variable. */
export function addCommand(json: string): string {
  const quote = (text: string) => /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
  // L'ordre des réglages et le type, toujours le même pour une adresse, ne changent rien.
  const same = (text: string) => { const [name, { type: _, url, command, args = [], ...more }] = only(text); return JSON.stringify([name, url, command, args, more]); };
  const [, { url, command, args }] = only(json), short = typeof url === "string" ? quote(url) : [command, ...(Array.isArray(args) ? args : [])].map(word => quote(String(word))).join(" ");
  const [back] = readPaste(typeof url === "string" ? url : short);
  return `octave plugins add ${back && same(back.json) === same(json) ? short : quote(json)}`;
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
