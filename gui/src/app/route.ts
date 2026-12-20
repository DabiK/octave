import { SESSION_ID } from "../../session-id.ts";

export type Section = "providers" | "model" | "discovery" | "sandbox" | "appearance";
export type View = "thread" | "cells" | "variables" | "lots" | "branches";
export type SessionRoute = { page: "session"; sessionId: string; view: View; agentId?: string; cell?: number };
export type Route =
  | { page: "root"; engine?: string }
  | { page: "home" }
  | { page: "settings"; section?: Section }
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
    if (id === undefined || id === "providers" || id === "model" || id === "discovery" || id === "sandbox" || id === "appearance")
      return { page: "settings", section: id };
    return unknown;
  }
  if (group !== "sessions" || !id || !SESSION_ID.test(id)) return unknown;
  const session = { page: "session", sessionId: id } as const;
  if (view === undefined) return { ...session, view: "thread" };
  if (view === "agents" && detail) {
    try { return { ...session, view: "thread", agentId: decodeURIComponent(detail) }; }
    catch { return unknown; }
  }
  const agentId = query.get("agent") ?? undefined;
  if (view === "cells") {
    if (detail === undefined) return { ...session, view, agentId };
    if (/^[1-9]\d*$/.test(detail) && Number.isSafeInteger(Number(detail))) return { ...session, view, agentId, cell: Number(detail) };
  }
  if (detail === undefined && view === "variables") return { ...session, view, agentId };
  if (detail === undefined && (view === "lots" || view === "branches")) return { ...session, view };
  return unknown;
}

export function formatRoute(route: Route): string {
  switch (route.page) {
    case "root": return route.engine === undefined ? "/" : `/?moteur=${encodeURIComponent(route.engine)}`;
    case "home": return "/sessions/new";
    case "settings": return route.section ? `/settings/${route.section}` : "/settings";
    case "unknown": return route.address;
    case "session": {
      const base = `/sessions/${route.sessionId}`;
      if (route.view === "thread") return route.agentId ? `${base}/agents/${encodeURIComponent(route.agentId)}` : base;
      const cell = route.view === "cells" && route.cell !== undefined ? `/${route.cell}` : "";
      const filter = (route.view === "cells" || route.view === "variables") && route.agentId !== undefined
        ? `?agent=${encodeURIComponent(route.agentId)}` : "";
      return `${base}/${route.view}${cell}${filter}`;
    }
  }
}
