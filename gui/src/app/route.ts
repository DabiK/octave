import { SESSION_ID } from "../../session-id.ts";

export type Section = "setup" | "providers" | "model" | "workers" | "discovery" | "sandbox" | "appearance" | "updates";
export type View = "thread" | "panel" | "btw" | "agents" | "cells" | "variables" | "lots" | "branches" | "workflows" | "files";
export type SessionRoute = { page: "session"; sessionId: string; view: View; agentId?: string; cell?: number; threadId?: string };
export type Route =
  | { page: "root"; engine?: string }
  | { page: "home" }
  | { page: "settings"; section?: Section }
  | { page: "introduction"; agents?: true }
  | SessionRoute
  | { page: "unknown"; address: string };

export function parseRoute(pathname: string, search: string): Route {
  const unknown: Route = { page: "unknown", address: pathname + search };
  const query = new URLSearchParams(search);
  if (pathname === "/") return { page: "root", engine: query.get("moteur") ?? undefined };
  if (pathname === "/sessions/new") return { page: "home" };
  const [start, group, id, view, detail, extra] = pathname.split("/");
  if (start !== "" || extra !== undefined) return unknown;
  if (group === "settings" && view === undefined) {
    if (id === undefined || id === "setup" || id === "providers" || id === "model" || id === "workers" || id === "discovery" || id === "sandbox" || id === "appearance" || id === "updates")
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
    case "introduction": return route.agents ? "/introduction/agents" : "/introduction";
    case "unknown": return route.address;
    case "session": {
      const base = `/sessions/${route.sessionId}`;
      if (route.view === "agents" || route.view === "thread") return route.agentId ? `${base}/agents/${encodeURIComponent(route.agentId)}` : route.view === "agents" ? `${base}/agents` : base;
      const cell = route.view === "cells" && route.cell !== undefined ? `/${route.cell}` : "";
      const filter = (route.view === "cells" || route.view === "variables") && route.agentId !== undefined
        ? `?agent=${encodeURIComponent(route.agentId)}` : "";
      const thread = route.threadId ? `${filter ? "&" : "?"}thread=${encodeURIComponent(route.threadId)}` : "";
      return `${base}/${route.view}${cell}${filter}${thread}`;
    }
  }
}
