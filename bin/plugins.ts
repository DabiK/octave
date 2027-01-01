// Terminal de la personne, comme `octave bot`. Le REPL n'appelle jamais cette commande.
import { existsSync, readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { askBots, ensureService, managePlugins, readService, serviceDirectory, serviceStatus } from "../gui/server/service-client.ts";
import { unitCommand, unitLauncher, userUnits } from "../gui/server/boot-unit.ts";
import { terminalText as clean } from "../src/chat-cells.ts";
import { readPaste, renamed } from "../src/plugins/paste.ts";
import type { Plugin } from "../src/plugins/types.ts";
import { SESSION_ID_PATTERN } from "../src/session-log.ts";
import { secretReader } from "./bot.ts";
import { shellQuote } from "./update.ts";

const usage = `octave plugins                     List your plugins and their state
octave plugins add ADDRESS         Add a server by web address
octave plugins add npx PACKAGE     Add a local program: npx, uvx, docker or a full path
octave plugins add FILE.json       Add the servers of an mcp.json
octave plugins remove ID           Disconnect a plugin and delete its settings

To call a tool from a script, set HARNESS_AUTH_DIR and either OCTAVE_PLUGIN_SESSION (session UUID) or OCTAVE_PLUGIN_BOT (bot ID).
  octave plugins list
  octave plugins ID tools
  octave plugins ID TOOL --help
  octave plugins ID TOOL [--parameter VALUE ...]`;

/** Ce que la gestion demande au terminal, remplaçable dans les tests. */
export interface PluginTerminal {
  directory: string; terminal: boolean; say(line: string): void; ask(question: string): Promise<boolean>; secret(label: string): Promise<string>;
  /** Ctrl+C : la commande retire ce qu’elle vient d’ajouter avant de finir. */ signal?: AbortSignal;
  launch?: import("../gui/server/service-client.ts").ServiceLauncher; environment: NodeJS.ProcessEnv;
}
const count = (n: number) => `${n} ${n === 1 ? "function" : "functions"}`;
const state = (plugin: Plugin) => plugin.blocked !== undefined ? plugin.blocked : plugin.mcp?.problem ?? (plugin.enabled ? "on" : plugin.mcp?.waiting ? "not connected, Octave will try again" : "off");

/** La personne se connecte dans son navigateur, ou colle une clé quand le service n'accepte rien d'autre. Renvoie la révision à jour. */
async function authenticate(info: import("../gui/server/service-client.ts").ServiceInfo, plugin: Plugin, { host, key, server }: { host: string; key?: true; server?: string }, runtime: PluginTerminal): Promise<string> {
  const target = { action: "plugin-signin", bot: "profile", plugin: plugin.id } as const, revision = plugin.revision!;
  if (key) {
    runtime.say(clean(`${host} needs a key. Create one in your account there.`));
    await managePlugins(info, { ...target, operation: "key", revision, key: await runtime.secret("Key") });
  } else {
    if (server) runtime.say(clean(`${server} is on another site than ${host}. It will get the access you approve. Continue only if you trust both.`));
    runtime.say(clean(`Only ${host} should ask you to approve Octave. If another site does, press Ctrl+C.`));
    if (!await runtime.ask(`Sign in at ${clean(host)} in your browser?`)) throw new Error("Sign-in was not started.");
    const { attempt } = await managePlugins(info, { ...target, operation: "start", revision, consent: true, host });
    let shown = false;
    for (;;) {
      runtime.signal?.throwIfAborted();
      const { done, launch } = await managePlugins(info, { ...target, operation: "poll", attempt: attempt! }).catch(async (error: unknown): Promise<{ done?: true; launch?: string }> => {
        // Ce service refuse les applications : il reste une clé.
        const now = (await managePlugins(info, { action: "plugins", bot: "profile" })).plugins.find(p => p.id === plugin.id);
        if (!now?.mcp?.signIn?.key) throw error;
        runtime.say(clean(error instanceof Error ? error.message : ""));
        await authenticate(info, now, now.mcp.signIn, runtime);
        return { done: true };
      });
      if (done) break;
      if (launch && !shown) { shown = true; runtime.say(`Open this link on this computer, then come back here:\n${launch}`); }
      await new Promise(next => setTimeout(next, 500));
    }
  }
  const { plugins } = await managePlugins(info, { action: "plugins", bot: "profile" });
  return plugins.find(p => p.id === plugin.id)?.revision ?? revision;
}

/** Gérer ses plugins : lister, ajouter, retirer. `undefined` si la demande concerne un appel d'outil. */
export async function managePluginCommand(args: readonly string[], runtime: PluginTerminal): Promise<number | undefined> {
  const [action, ...rest] = args, say = (line: string) => runtime.say(clean(line));
  if (action !== undefined && action !== "add" && action !== "remove") return undefined;
  // Un moteur ou un noyau n'ajoute pas ses propres outils.
  if (runtime.environment.HARNESS_NETWORK_MODE !== undefined) throw new Error("Plugins are managed by a person, outside Octave sessions.");
  const service = async () => {
    const info = readService(runtime.directory);
    return info && await serviceStatus(info) ? info : (await ensureService({ directory: runtime.directory, environment: runtime.environment, launch: runtime.launch })).info;
  };
  if (action === undefined) {
    const info = readService(runtime.directory);
    if (!info || !await serviceStatus(info)) { say("Octave is not running in the background, so no plugin is on. Open Octave, or run octave service start."); return 0; }
    const { plugins, installed = [] } = await managePlugins(info, { action: "plugins", bot: "profile" }), mine = plugins.filter(p => p.mcp || installed.includes(p.id));
    if (!mine.length) say("No plugins yet. Add one with octave plugins add, followed by what its publisher gives you.");
    const wide = Math.max(8, ...mine.map(p => p.label.length));
    for (const plugin of mine) say(`${plugin.label.padEnd(wide)}  ${[state(plugin), ...(plugin.enabled && plugin.mcp?.selected ? [count(plugin.mcp.selected.length)] : [])].join("  ")}`);
    return 0;
  }
  if (!runtime.terminal) throw new Error("Run this command yourself in a terminal: it asks before it changes anything.");
  if (action === "remove") {
    const info = await service(), { plugins } = await managePlugins(info, { action: "plugins", bot: "profile" });
    const plugin = plugins.find(p => p.mcp && (p.id === rest[0] || p.label === rest[0]));
    if (rest.length !== 1 || !plugin?.revision) throw new Error(rest[0] ? `No plugin named ${rest[0]}.` : usage);
    if (!await runtime.ask(`Remove ${clean(plugin.label)} and its saved settings?`)) { say("Nothing was removed."); return 1; }
    await managePlugins(info, { action: "plugin-remove", bot: "profile", plugin: plugin.id, revision: plugin.revision, confirmed: true });
    say(`${plugin.label} is removed.`);
    return 0;
  }
  const [only] = rest, file = rest.length === 1 && only!.endsWith(".json") && existsSync(only!) && statSync(only!).size <= 65536;
  const found = readPaste(file ? readFileSync(only!, "utf8") : rest.length === 1 ? only! : rest.map(shellQuote).join(" "));
  if (!found.length) throw new Error(rest.length ? "Octave did not recognize a server here. Give a web address, a command such as npx PACKAGE, or an mcp.json file." : usage);
  const info = await service();
  let failed = 0;
  const { signal } = runtime, stopped = new Promise<never>((_, fail) => signal?.addEventListener("abort", () => fail(new Error("Interrupted.")), { once: true }));
  stopped.catch(() => { /* Rendu par la course. */ });
  const during = <T>(work: Promise<T>) => Promise.race([work, stopped]);
  for (const item of found) {
    if (signal?.aborted) break;
    const before = (await managePlugins(info, { action: "plugins", bot: "profile" })).plugins, server = renamed(item, id => before.some(p => p.id === id));
    const line = `${server.name}: ${server.detail}${server.also ? `\n${server.also}` : ""}`;
    say(server.kind === "url" ? line : `${line}\nThis installs and runs a program on your computer. It can read your files and use the network, like any app you install.`);
    say("Every Octave session on this computer will be able to use the functions that only read.");
    if (!await during(runtime.ask(server.kind === "url" ? "Connect to this server?" : "Install it?"))) { say("Nothing was added."); failed++; continue; }
    const { plugins } = await managePlugins(info, { action: "plugin-import", bot: "profile", json: server.json }), added = plugins.find(p => !before.some(old => old.id === p.id))!;
    const find = async () => (await managePlugins(info, { action: "plugins", bot: "profile" })).plugins.find(p => p.id === added.id);
    const connect = (revision: string, given: Record<string, string>) => managePlugins(info, { action: "plugin-connect", bot: "profile", plugin: added.id, revision, consent: true, bindings: given, session: "all" });
    /** La révision change si une connexion se termine au même moment : relire, puis recommencer. */
    const undo = async () => {
      failed++;
      for (let n = 0; n < 5; n++) {
        const now = await find();
        if (!now?.revision) return;
        try { await managePlugins(info, { action: "plugin-remove", bot: "profile", plugin: added.id, revision: now.revision, confirmed: true }); return; } catch { await new Promise(next => setTimeout(next, 200)); }
      }
    };
    if (added.blocked !== undefined) { say(added.blocked); await undo(); continue; }
    try {
      const bindings: Record<string, string> = {};
      for (const name of added.mcp?.missing ?? []) bindings[name] = await during(runtime.secret(name.replace(/^(?:env|input):/, "")));
      const { plugin } = await during(connect(added.revision!, bindings).catch(async error => {
        const waiting = await find();
        if (!waiting?.mcp?.signIn || !waiting.revision || signal?.aborted) throw error;
        return connect(await authenticate(info, waiting, waiting.mcp.signIn, runtime), bindings);
      }));
      const tools = plugin.mcp?.tools ?? [], writing = tools.filter(tool => tool.writes).length, { version, skipped = [] } = plugin.mcp ?? {};
      say(`${plugin.label}${version ? ` ${version}` : ""} is connected. ${count(tools.length - writing)} ready in every session.`);
      if (writing) say(`${count(writing)} can change things and stay off. Choose them in Plugins.`);
      if (skipped.length) say(`Not supported yet: ${skipped.join(", ")}.`);
    } catch (error) {
      say(error instanceof Error ? error.message : "The connection failed.");
      await undo();
      say(signal?.aborted ? "Nothing was kept." : "Nothing was kept. Fix the problem, then run the command again.");
    }
  }
  return failed ? 1 : 0;
}

async function run(args: string[]) {
  const [plugin, tool, flag] = args;
  if (!plugin || plugin === "--help") return usage;
  const { HARNESS_AUTH_DIR: profile, OCTAVE_PLUGIN_BOT: bot, OCTAVE_PLUGIN_SESSION: session } = process.env;
  if (!profile || process.env.HARNESS_NETWORK_MODE !== undefined) throw new Error(usage);
  const target = session !== undefined && bot === undefined && SESSION_ID_PATTERN.test(session) ? { bot: "profile", session }
    : bot && session === undefined && /^b_[0-9a-f]{12}$/.test(bot) ? { bot } : undefined;
  if (!target) throw new Error(usage);
  const info = readService(serviceDirectory(profile));
  if (!info) throw new Error("No service in this profile.");
  if (plugin === "list" && args.length === 1) {
    const { plugins } = await askBots(info, { action: "plugins", ...target });
    return plugins.filter(p => p.enabled && !p.blocked).map(p => p.id);
  }
  if (tool === "tools" && args.length === 2) return (await askBots(info, { action: "plugin-tools", ...target, plugin })).tools;
  if (tool) {
    const found = (await askBots(info, { action: "plugin-tools", ...target, plugin })).tools.find(t => t.name === tool);
    if (!found?.revision) throw new Error("Tool unavailable.");
    if (flag === "--help" && args.length === 3) {
      const flags = found.fields.map(f => {
        const text = `--${f.name} ${f.choices?.join("|") ?? f.type}`;
        return f.required ? text : `[${text}]`;
      });
      return `${found.description}\nplugins.${plugin}.${found.name}${found.signature}\noctave plugins ${plugin} ${found.name} ${flags.join(" ")}`;
    }
    const input: Record<string, unknown> = Object.create(null);
    for (let i = 2; i < args.length; i += 2) {
      const field = found.fields.find(f => `--${f.name}` === args[i]), value = args[i + 1];
      if (!field || value === undefined || field.name in input) throw new Error(usage);
      input[field.name] = field.type === "string" ? value : JSON.parse(value);
    }
    return (await askBots(info, { action: "plugin-call", ...target, plugin, tool, revision: found.revision, args: input })).result;
  }
  throw new Error(usage);
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const stop = new AbortController(), interrupt = () => stop.abort();
  const terminal = !!(process.stdin.isTTY && process.stdout.isTTY), secrets = secretReader(process.stdin, process.stderr, !!process.stdin.isTTY, interrupt), args = process.argv.slice(2);
  let managing = false;
  try {
    const directory = serviceDirectory(), environment = process.env;
    managing = args[0] === undefined || args[0] === "add" || args[0] === "remove";
    // Un second Ctrl+C quitte sans attendre.
    if (managing) for (const signal of ["SIGINT", "SIGHUP", "SIGTERM"] as const) process.once(signal, interrupt);
    // Une fenêtre fermée ne lit plus rien : continuer jusqu'au retrait de l'ajout.
    if (managing) for (const stream of [process.stdin, process.stdout, process.stderr]) stream.on("error", () => {});
    const code = await managePluginCommand(args, { directory, terminal, environment, secret: secrets.read, signal: stop.signal,
      launch: unitLauncher(userUnits(), unitCommand({ home: dirname(import.meta.dirname), node: process.execPath, environment, directory })),
      say: line => { process.stdout.write(`${line}\n`); },
      async ask(question) {
        const reader = createInterface({ input: process.stdin, output: process.stderr });
        reader.once("SIGINT", () => { reader.close(); interrupt(); });
        try { return /^y(es)?$/i.test((await reader.question(`${question} [y/N] `, { signal: stop.signal })).trim()); } finally { reader.close(); }
      } });
    if (code !== undefined) process.exitCode = stop.signal.aborted ? 130 : code;
    else {
      const result = await run(args);
      console.log(typeof result === "string" ? result : JSON.stringify(result));
    }
  } catch (error) {
    const message = stop.signal.aborted ? "Interrupted." : error instanceof Error ? error.message : "";
    console.error(message === usage ? usage : managing ? clean(message) || "Plugin command failed." : "Plugin command failed. Check the profile, access and arguments.");
    process.exitCode = stop.signal.aborted ? 130 : 1;
  } finally { secrets.close(); }
}
