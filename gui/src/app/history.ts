import { useLayoutEffect, useMemo, useState } from "preact/hooks";
import { formatRoute, parseRoute } from "./route.ts";
import type { Route } from "./route.ts";

const current = () => parseRoute(location.pathname, location.search);
const changed = "octave:navigation";

let opening: AbortController | undefined;
export function cancelOpening() {
  opening?.abort();
  opening = undefined;
}
export function beginOpening(): AbortSignal {
  cancelOpening();
  opening = new AbortController();
  return opening.signal;
}

export function useRoute(): Route {
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    const read = () => refresh(value => value + 1);
    addEventListener("popstate", read);
    addEventListener(changed, read);
    return () => {
      removeEventListener("popstate", read);
      removeEventListener(changed, read);
    };
  }, []);
  // La bascule de moteur publie l'adresse et les nouvelles propriétés dans le même rendu.
  return useMemo(current, [location.pathname, location.search]);
}

export function navigate(route: Route, { replace = false, automatic = false } = {}): void {
  // Une mise à jour du panneau ne doit pas annuler le changement de session demandé par l’utilisateur.
  if (!automatic) cancelOpening();
  const address = formatRoute(route);
  if (address === location.pathname + location.search) return;
  if (replace) history.replaceState(history.state, "", address);
  else history.pushState(history.state?.host ? { host: history.state.host } : null, "", address);
  // Seul le parcours de l'historique déclenche popstate.
  dispatchEvent(new Event(changed));
}
