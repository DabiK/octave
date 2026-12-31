import { basename, dirname } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import type { BotStore } from "../bot/store.ts";
import type { PluginTool } from "./types.ts";

function card(id: string, tool: PluginTool) {
  const name = `plugins.${id}.${tool.name}`;
  const args = tool.fields.filter(f => f.required).map(f => {
    const value = f.type === "string" ? `'${f.choices?.[0] ?? (f.name === "query" && tool.example || "text")}'` : f.type === "boolean" ? "True" : "1";
    return `${f.name}=${value}`;
  });
  return { name, signature: tool.signature, description: tool.description, usage: `await ${name}(${args.join(", ")})`,
    fr: id === "gmail" ? "chercher rechercher des messages dans mes mails" : name.includes("note") ? "chercher rechercher retrouver une note dans mes notes" : "" };
}

/** Le moteur principal connaît le dossier de son propre bot. Jamais de secret du service dans le noyau. */
export async function agentPlugin(store: BotStore, session: string, exchange: number | undefined, signal: AbortSignal | undefined, request: Record<string, unknown>, allowed: (id: string) => boolean) {
  const listing = request.type === "bot.plugins.list" || request.type === "bot.plugins.discover";
  try {
    const epoch = store.meta("pluginsActive"), bot = basename(store.directory);
    if (!exchange || !signal || signal.aborted || !epoch || !allowed("") || !/^b_[0-9a-f]{12}$/.test(bot)) throw new Error();
    if (store.meta("pluginExchange") !== String(exchange)) store.setMeta("pluginExchange", String(exchange));
    const { readService, serviceDirectory, askBots } = await import("../../gui/server/service-client.ts");
    const info = readService(serviceDirectory(dirname(dirname(store.directory))));
    if (!info) throw new Error();
    const scope = { session, epoch, exchange }, current = (id: string) => allowed(id) && store.meta("pluginsActive") === epoch;
    const tools = async (plugin: string) => (await askBots(info, { action: "plugin-tools", bot, scope, plugin }, undefined, signal)).tools;
    if (listing) {
      const { plugins } = await askBots(info, { action: "plugins", bot, scope }, undefined, signal);
      const ids = plugins.map(p => p.id).filter(current);
      if (request.type === "bot.plugins.list") return ids;
      const cards = await Promise.all(ids.map(async id => (await tools(id)).map(t => card(id, t))));
      return cards.flatMap((rows, index) => current(ids[index]!) ? rows : []);
    }
    const { plugin, name, args, revision } = request;
    if (typeof plugin !== "string" || !current(plugin)) throw new Error();
    if (request.type === "bot.plugins.tools") {
      const result = await tools(plugin);
      if (!current(plugin)) throw new Error();
      return result;
    }
    if (request.type !== "bot.plugins.call" || typeof name !== "string" || typeof revision !== "string" || !args || typeof args !== "object" || Array.isArray(args)) throw new Error();
    const { result } = await askBots(info, { action: "plugin-call", bot, scope, plugin, tool: name, revision, args: args as Record<string, unknown> }, undefined, signal);
    if (!current(plugin)) throw new Error();
    return result;
  } catch {
    if (listing) return [];
    throw new AgentRunError("Plugin unavailable, access revoked or invalid arguments. Review Plugins.");
  }
}
