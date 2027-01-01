import { basename, dirname } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import type { BotStore } from "../bot/store.ts";
import type { PluginTool } from "./types.ts";

function card(id: string, tool: PluginTool) {
  const name = `plugins.${id}.${tool.name}`;
  const jira = id === "jira" && (tool.name === "get_issue" && tool.original === "getJiraIssue" ||
    tool.name === "my_open_issues" && tool.original === "searchJiraIssuesUsingJql");
  const args = tool.fields.filter(f => f.required).map(f => {
    const value = f.type === "array" ? "[]" : f.type === "object" ? "{}" : f.type === "any" ? "None" : f.type === "string" ? `'${f.choices?.[0] ?? ((f.name === "query" || jira && f.name === "key") && tool.example || "text")}'` : f.type === "boolean" ? "True" : "1";
    return `${f.name}=${value}`;
  });
  return { name, signature: tool.signature, description: tool.description, usage: `await ${name}(${args.join(", ")})`,
    fr: jira ? tool.name === "get_issue" ? "lire résumer un ticket Jira par clé" : "retrouver rechercher mes tickets Jira ouverts" : id === "gmail" ? "chercher rechercher des messages dans mes mails" : name.includes("note") ? "chercher rechercher retrouver une note dans mes notes" : "" };
}

/** Le moteur principal connaît le dossier de son propre bot. Jamais de secret du service dans le noyau. */
export async function agentPlugin(store: BotStore, session: string, exchange: number | undefined, signal: AbortSignal | undefined, request: Record<string, unknown>, allowed: (id: string) => boolean) {
  return queryPlugin(request, () => {
    const active = () => store.meta("pluginsActive") ?? store.meta("pluginsShared");
    const epoch = active(), bot = basename(store.directory);
    if (!exchange || !signal || signal.aborted || !epoch || !allowed("") || !/^b_[0-9a-f]{12}$/.test(bot)) throw new Error();
    if (store.meta("pluginExchange") !== String(exchange)) store.setMeta("pluginExchange", String(exchange));
    return { profile: dirname(dirname(store.directory)), target: { bot, scope: { session, epoch, exchange } },
      signal, allowed: id => allowed(id) && active() === epoch };
  });
}

type Access = {
  profile: string;
  target: { bot: "profile"; session: string } | { bot: string; scope: { session: string; epoch: string; exchange: number } };
  signal: AbortSignal;
  allowed: (id: string) => boolean;
};

/** Les plugins ouverts à cette session, ou rien si le service ne répond pas vite : la demande de la personne n'attend pas. */
export async function openPlugins(profile: string, session: string, signal: AbortSignal, patience = 1500): Promise<string[] | undefined> {
  const { readService, serviceDirectory, askBots } = await import("../../gui/server/service-client.ts");
  const info = readService(serviceDirectory(profile));
  if (!info) return;
  const { plugins } = await askBots(info, { action: "plugins", bot: "profile", session }, undefined, AbortSignal.any([signal, AbortSignal.timeout(patience)]));
  return plugins.filter(plugin => plugin.enabled && !plugin.blocked).map(plugin => plugin.id).sort();
}

/** Seul l’hôte fournit la cible. Le noyau ne choisit ni le profil, ni la session, ni l’échange. */
export async function queryPlugin(request: Record<string, unknown>, access: () => Access) {
  const type = typeof request.type === "string" ? request.type.replace(/^bot\./, "") : "";
  const listing = type === "plugins.list" || type === "plugins.discover";
  try {
    const { profile, target, signal, allowed } = access();
    const current = (id: string) => !signal.aborted && allowed(id);
    if (!current("")) throw new Error();
    const { readService, serviceDirectory, askBots } = await import("../../gui/server/service-client.ts");
    const info = readService(serviceDirectory(profile));
    if (!info) throw new Error();
    const tools = async (plugin: string) => (await askBots(info, { action: "plugin-tools", ...target, plugin }, undefined, signal)).tools;
    if (listing) {
      const { plugins } = await askBots(info, { action: "plugins", ...target }, undefined, signal);
      const ids = plugins.filter(p => p.enabled && !p.blocked).map(p => p.id).filter(current);
      if (type === "plugins.list") return ids;
      const cards = await Promise.all(ids.map(async id => (await tools(id)).map(t => card(id, t))));
      return cards.flatMap((rows, index) => current(ids[index]!) ? rows : []);
    }
    const { plugin, name, args, revision } = request;
    if (typeof plugin !== "string" || !current(plugin)) throw new Error();
    if (type === "plugins.tools") {
      const result = await tools(plugin);
      if (!current(plugin)) throw new Error();
      return result;
    }
    if (type !== "plugins.call" || typeof name !== "string" || typeof revision !== "string" || !args || typeof args !== "object" || Array.isArray(args)) throw new Error();
    const { result } = await askBots(info, { action: "plugin-call", ...target, plugin, tool: name, revision, args: args as Record<string, unknown> }, undefined, signal)
      // Le service n'écrit que des phrases sûres : l'agent doit savoir quoi corriger.
      .catch((error: unknown) => { throw signal.aborted || !current(plugin) ? error : new AgentRunError(error instanceof Error ? error.message.slice(0, 2500) : "Plugin call failed."); });
    if (!current(plugin)) throw new Error();
    return result;
  } catch (error) {
    if (listing) return [];
    if (error instanceof AgentRunError) throw error;
    throw new AgentRunError("Plugin unavailable, access revoked or invalid arguments. Review Plugins.");
  }
}
