import { SESSION_ID } from "../../session-id.ts";

export type Section = "setup" | "providers" | "model" | "workers" | "discovery" | "sandbox" | "servers" | "appearance" | "updates";
export type View = "thread" | "panel" | "btw" | "agents" | "cells" | "variables" | "lots" | "branches" | "workflows" | "files" | "bot";
/** Vues du panneau d'un bot, dans l'ordre des onglets. « connections », les canaux, s'ouvre depuis les réglages, sans onglet. */
export const BOT_VIEWS = ["memory", "passes", "goals", "sessions", "automations", "activity", "connections", "settings"] as const;
export type BotView = typeof BOT_VIEWS[number];
/** Ce que montre le panneau d'un bot. `item` : le souvenir, le passage, l'objectif ou l'automatisation ouverte. */
export type BotPanel = { view: BotView; item?: string; subject?: string };
/** `bot` : le panneau, quand `view` vaut « bot ». La session dit elle-même de quel bot il s'agit. */
export type SessionRoute = { page: "session"; sessionId: string; view: View; agentId?: string; cell?: number; threadId?: string; bot?: BotPanel };
export type Route =
  | { page: "root"; engine?: string }
  | { page: "home" }
  | { page: "settings"; section?: Section }
  /** `botSession` vient uniquement d’une ancienne adresse du panneau ; ce n’est jamais une session à autoriser. */
  | { page: "plugins"; bot?: string; botSession?: string }
  | { page: "introduction"; agents?: true }
  | SessionRoute
  /** `bot` : il vient d'être créé, il reste à lui proposer un canal. */
  | { page: "new-bot"; bot?: string }
  /** Bot dont la conversation n'est pas ouverte : il démarre, il est arrêté ou il n'a pas pu démarrer. */
  | { page: "bot"; bot: string; panel?: BotPanel }
  | { page: "unknown"; address: string };

const BOT_ID = /^[\w-]{1,64}$/;

/** `memory/fait?subject=chemin`, commun aux deux adresses d'un bot. Faux si l'adresse ne se lit pas. */
function parsePanel(view: string | undefined, item: string | undefined, query: URLSearchParams): BotPanel | false {
  const known = BOT_VIEWS.find(name => name === view);
  if (!known) return false;
  const subject = query.get("subject");
  try { return { view: known, ...(item ? { item: decodeURIComponent(item) } : {}), ...(subject && known === "memory" ? { subject } : {}) }; } catch { return false; }
}
const formatPanel = ({ view, item, subject }: BotPanel) => `/${view}${item ? `/${encodeURIComponent(item)}` : ""}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;

export function parseRoute(pathname: string, search: string): Route {
  const unknown: Route = { page: "unknown", address: pathname + search };
  const query = new URLSearchParams(search);
  if (pathname === "/") return { page: "root", engine: query.get("moteur") ?? undefined };
  if (pathname === "/sessions/new") return { page: "home" };
  if (pathname === "/plugins") {
    const bot = query.get("bot");
    return bot === null ? { page: "plugins" } : BOT_ID.test(bot) ? { page: "plugins", bot } : unknown;
  }
  if (pathname === "/bots/new") {
    const bot = query.get("bot");
    return bot === null ? { page: "new-bot" } : BOT_ID.test(bot) ? { page: "new-bot", bot } : unknown;
  }
  const [start, group, id, view, detail, item, extra] = pathname.split("/");
  if (start !== "" || extra !== undefined) return unknown;
  if (group === "bots" && id && BOT_ID.test(id) && item === undefined) {
    if (view === "plugins") return { page: "plugins", bot: id };
    const panel = view === undefined ? undefined : parsePanel(view, detail, query);
    return panel === false ? unknown : { page: "bot", bot: id, ...(panel ? { panel } : {}) };
  }
  if (group === "sessions" && id && SESSION_ID.test(id) && view === "bot") {
    if (detail === "plugins") return { page: "plugins", botSession: id };
    const bot = parsePanel(detail, item, query);
    return bot ? { page: "session", sessionId: id, view, bot } : unknown;
  }
  if (item !== undefined) return unknown;
  if (group === "settings" && view === undefined) {
    if (id === undefined || id === "setup" || id === "providers" || id === "model" || id === "workers" || id === "discovery" || id === "sandbox" || id === "servers" || id === "appearance" || id === "updates")
      return { page: "settings", section: id };
    return unknown;
  }
  if (group === "introduction" && view === undefined && (id === undefined || id === "agents"))
    return id ? { page: "introduction", agents: true } : { page: "introduction" };
  if (group !== "sessions" || !id || !SESSION_ID.test(id)) return unknown;
  const session = { page: "session", sessionId: id } as const;
  if (view === undefined) return { ...session, view: "thread" };
  if (view === "agents" && detail === undefined) return { ...session, view };
  if (view === "agents" && detail) {
    try {
      const agentId = decodeURIComponent(detail);
      return agentId === "main" ? { ...session, view: "thread" } : { ...session, view, agentId };
    }
    catch { return unknown; }
  }
  // Le fil à côté du panneau est indépendant du filtre de ses cellules ou variables.
  const threadId = query.get("thread");
  const panel = threadId ? { ...session, threadId } : session;
  const agentId = query.get("agent") ?? undefined;
  if (view === "cells") {
    if (detail === undefined) return { ...panel, view, agentId };
    if (/^[1-9]\d*$/.test(detail) && Number.isSafeInteger(Number(detail))) return { ...panel, view, agentId, cell: Number(detail) };
  }
  if (detail === undefined && view === "variables") return { ...panel, view, agentId };
  if (detail === undefined && (view === "panel" || view === "btw" || view === "files" || view === "lots" || view === "branches" || view === "workflows")) return { ...panel, view };
  return unknown;
}

export function formatRoute(route: Route): string {
  switch (route.page) {
    case "root": return route.engine === undefined ? "/" : `/?moteur=${encodeURIComponent(route.engine)}`;
    case "home": return "/sessions/new";
    case "settings": return route.section ? `/settings/${route.section}` : "/settings";
    case "plugins": return route.bot ? `/plugins?bot=${encodeURIComponent(route.bot)}` : route.botSession ? `/sessions/${route.botSession}/bot/plugins` : "/plugins";
    case "introduction": return route.agents ? "/introduction/agents" : "/introduction";
    case "new-bot": return route.bot ? `/bots/new?bot=${encodeURIComponent(route.bot)}` : "/bots/new";
    case "bot": return `/bots/${route.bot}${route.panel ? formatPanel(route.panel) : ""}`;
    case "unknown": return route.address;
    case "session": {
      const base = `/sessions/${route.sessionId}`;
      if (route.view === "bot") return route.bot ? `${base}/bot${formatPanel(route.bot)}` : base;
      if (route.view === "agents" || route.view === "thread") return route.agentId ? `${base}/agents/${encodeURIComponent(route.agentId)}` : route.view === "agents" ? `${base}/agents` : base;
      const cell = route.view === "cells" && route.cell !== undefined ? `/${route.cell}` : "";
      const filter = (route.view === "cells" || route.view === "variables") && route.agentId !== undefined
        ? `?agent=${encodeURIComponent(route.agentId)}` : "";
      const thread = route.threadId ? `${filter ? "&" : "?"}thread=${encodeURIComponent(route.threadId)}` : "";
      return `${base}/${route.view}${cell}${filter}${thread}`;
    }
  }
}
