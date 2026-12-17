import { useLayoutEffect, useState } from "preact/hooks";
import { formatRoute, parseRoute } from "./route.ts";
import type { Route } from "./route.ts";

const current = () => parseRoute(location.pathname, location.search);
const changed = "octave:navigation";

export function useRoute(): Route {
  const [route, setRoute] = useState(current);
  useLayoutEffect(() => {
    const read = () => setRoute(current());
    addEventListener("popstate", read);
    addEventListener(changed, read);
    return () => {
      removeEventListener("popstate", read);
      removeEventListener(changed, read);
    };
  }, []);
  return route;
}

export function navigate(route: Route, { replace = false } = {}): void {
  const address = formatRoute(route);
  if (address === location.pathname + location.search) return;
  if (replace) history.replaceState(history.state, "", address);
  else history.pushState(null, "", address);
  // Seul le parcours de l'historique déclenche popstate.
  dispatchEvent(new Event(changed));
}
