import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Home, Launcher } from "../protocol/launcher.ts";
import type { SavedServer } from "../protocol/servers.ts";
import { otherHosts, readSessionHome } from "../store/session-sources.ts";
import type { SessionHome } from "../store/sessions.ts";

interface Listing extends SessionHome { error?: string }

/** Un suivi indépendant par environnement visible. Une écriture pendant une lecture demande une nouvelle
 * lecture complète ; une réponse après changement de lanceur ou de filtre n'alimente jamais la nouvelle vue. */
function watch(page: Launcher, host: string, show: (value: Listing) => void) {
  let stopped = false, busy = false, dirty = true;
  let last: Home | undefined, timer: ReturnType<typeof setTimeout>;
  const poll = async () => {
    clearTimeout(timer);
    if (stopped || busy || document.hidden) return;
    busy = true;
    let delay = 3000;
    const known = dirty ? undefined : last;
    dirty = false;
    try {
      const home = await readSessionHome(page, host, known);
      if (!stopped && !dirty && home !== known) show({ host, home });
      last = home;
    } catch (cause) {
      if (!stopped && !dirty) show({ host, error: cause instanceof Error ? cause.message : "Could not refresh sessions." });
      last = undefined;
      delay = 12000;
    } finally {
      busy = false;
      if (!stopped) timer = setTimeout(poll, dirty ? 0 : delay);
    }
  };
  document.addEventListener("visibilitychange", poll);
  void poll();
  return {
    refresh() { dirty = true; void poll(); },
    stop() { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", poll); },
  };
}

export function useSessionHomes(launcher: Launcher | undefined, recent: Home | undefined, servers: SavedServer[], filter: string | undefined, collapsed: boolean) {
  const current = launcher?.host ?? "";
  const hosts = launcher && !collapsed ? otherHosts(servers, current, filter) : [];
  const scope = useMemo(() => ({ launcher, hosts }), [launcher, JSON.stringify(hosts)]);
  const watchers = useRef(new Map<string, ReturnType<typeof watch>>());
  const [list, setList] = useState<Map<string, Listing>>(new Map());
  useLayoutEffect(() => {
    if (!scope.launcher || !scope.hosts.length) return;
    const active = watchers.current;
    for (const host of scope.hosts) {
      active.set(host, watch(scope.launcher, host, value => setList(before => new Map(before).set(host, value))));
    }
    return () => {
      for (const watcher of active.values()) watcher.stop();
      active.clear();
      setList(new Map());
    };
  }, [scope]);
  const showCurrent = filter === undefined || filter === current;
  const homes = useMemo(() => {
    const visible: Listing[] = scope.hosts.map(host => list.get(host) ?? { host });
    if (showCurrent) visible.unshift({ host: current, home: recent });
    return visible;
  }, [scope, list, showCurrent, current, recent]);
  return { homes, showCurrent, refresh: (host: string) => watchers.current.get(host)?.refresh() };
}
