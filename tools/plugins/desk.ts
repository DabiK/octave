// Ce que fait la page, sans la page : un profil jetable et les demandes du service.
import type { TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import type { BotReply, BotRequest } from "../../gui/bot-contract.ts";
import { askBots } from "../../gui/server/service-client.ts";
import { offlineProfile } from "./profile.ts";

export async function desk(t: TestContext) {
  const session = randomUUID(), sessions = [session], profile = await offlineProfile(undefined, () => sessions), bot = "profile" as const;
  t.after(() => profile.close());
  const gui = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => await profile.local.request(request) as BotReply<A>;
  const library = () => gui({ action: "plugins", bot });
  const find = async (id: string) => (await library()).plugins.find(plugin => plugin.id === id)!;
  const add = async (name: string, server: object) => { await gui({ action: "plugin-import", bot, json: JSON.stringify({ mcpServers: { [name]: server } }) }); return find(name.replace(/[.-]/g, "_")); };
  const connect = async (id: string, options: { bindings?: Record<string, string>; tools?: string[]; session?: string } = { session: "all" }) =>
    (await gui({ action: "plugin-connect", bot, plugin: id, revision: (await find(id)).revision!, consent: true, ...options })).plugin;
  /** Comme un noyau : par le canal des sessions, avec la révision obtenue en listant les outils. */
  const call = async (id: string, tool: string, args: Record<string, unknown> = {}, from = session) => {
    const use = { bot, session: from, plugin: id }, { tools } = await askBots(profile.info, { action: "plugin-tools", ...use }), revision = tools[0]!.revision!;
    return (await askBots(profile.info, { action: "plugin-call", ...use, tool, revision, args })).result;
  };
  const visible = async (from = session) => (await askBots(profile.info, { action: "plugins", bot, session: from })).plugins.map(plugin => plugin.id);
  return { profile, bot, session, sessions, gui, library, find, add, connect, call, visible };
}
