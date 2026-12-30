// La barre ne change jamais de page pour consulter une liste. Une action nomme toujours le lanceur de sa ligne.
import type { SessionAction } from "../../session-id.ts";
import type { Home, Launcher } from "../protocol/launcher.ts";
import type { SavedServer } from "../protocol/servers.ts";

/** `undefined` : tout ; chaîne vide : local. La page fournit déjà son propre accueil. */
export function otherHosts(servers: SavedServer[], current: string, filter?: string): string[] {
  const hosts = new Set([""]);
  for (const { host, enabled, root } of servers) if (enabled && !root && !/^root@/i.test(host)) hosts.add(host);
  return [...hosts].filter(host => host !== current && (filter === undefined || host === filter));
}

export function sessionLauncher(page: Launcher, host: string): Launcher {
  const source = host === (page.host ?? "") ? page : page.at?.(host);
  if (!source || (source.host ?? "") !== host) throw new Error(`Cannot reach ${host || "Local"}.`);
  return source;
}

export async function readSessionHome(page: Launcher, host: string, last?: Home): Promise<Home> {
  const source = sessionLauncher(page, host);
  if (last?.changes !== undefined && await source.changes() === last.changes) return last;
  return source.home();
}

export type SessionTarget = string | { live: string } | { past: string };
export async function launchSession(page: Launcher, host: string, target: SessionTarget): Promise<void> {
  const source = sessionLauncher(page, host);
  if (typeof target === "string" || "live" in target) return source.open(target);
  if (!source.past) throw new Error("Cannot open this session history.");
  return source.past(target.past);
}

/** Le service applique un lot atomiquement dans un seul environnement. La confirmation porte sur ce lot précis. */
export interface SessionSelection { host: string; titles: ReadonlyMap<string, string> }
export async function manageSelection(page: Launcher, action: SessionAction, batch: SessionSelection, confirmed?: SessionSelection): Promise<void> {
  if (action === "delete" && batch !== confirmed) throw new Error("Confirm deletion first.");
  return sessionLauncher(page, batch.host).manageSessions(action, [...batch.titles.keys()]);
}
