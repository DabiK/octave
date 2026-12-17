import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Home, Journal, Launcher } from "../protocol/launcher.ts";
import { navigate, useRoute } from "./history.ts";
import { formatRoute } from "./route.ts";
import type { Route } from "./route.ts";

/** La correspondance annoncée par le serveur ne concerne que l'adresse du chargement. */
export function usePageRoute(matched: boolean, sessionId?: string): Route {
  const route = useRoute();
  const initial = useRef(route);
  const canonical: Route | undefined = !sessionId ? undefined
    : route.page === "root" ? { page: "session", view: "thread", sessionId }
    : matched && route === initial.current && route.page === "session" ? { ...route, sessionId } : undefined;
  useLayoutEffect(() => {
    if (canonical) navigate(canonical, { replace: true });
  }, [route, sessionId]);
  // Dès hello, ne pas demander le journal de l'ancienne adresse pendant le remplacement.
  return canonical ?? route;
}

const REDIRECT = "octave:changement-session";
function canReload(address: string): boolean {
  try {
    if (sessionStorage.getItem(REDIRECT) === address) return false;
    sessionStorage.setItem(REDIRECT, address);
    return true;
  } catch { return false; } // Sans marqueur, ne pas risquer de boucle.
}

type Reading = { id: string; journal?: Journal; error?: string; unknown?: boolean };

/** Précédent peut viser une autre session après rechargement sur le moteur par défaut.
 * Ne jamais afficher les données de celui-ci sous l'adresse de l'autre session. */
export function useOtherSession(route: Route, sessionId: string | undefined, launcher: Launcher | undefined, home: Home | undefined, homeError?: string) {
  const id = route.page === "session" && route.sessionId !== sessionId ? route.sessionId : undefined;
  const [reading, setReading] = useState<Reading>();
  const live = !!id && home?.live.includes(id);
  const folder = live ? home?.sessions.find(item => item.id === id)?.folder : undefined;
  const address = id && (live || !launcher) ? formatRoute(route) : undefined;
  const ready = !!sessionId && (!launcher || !!home || !!homeError);

  useEffect(() => {
    if (!id) {
      setReading(undefined);
      try { sessionStorage.removeItem(REDIRECT); } catch { /* Stockage refusé. */ }
      return;
    }
    if (!ready) return;
    let active = true;
    setReading({ id });
    const read = async () => {
      let journal: Journal | undefined;
      try {
        if (address && canReload(address)) {
          if (!launcher) { location.assign(address); return; }
          // La liste des conversations récentes peut omettre un moteur toujours vivant.
          const project = folder ?? (journal = await launcher.journal(id)).session.folder;
          if (!active) return;
          try { await launcher.open(project, { resume: id, restoreView: true }); return; }
          catch { /* Si le moteur vient de disparaître, tenter la lecture du journal. */ }
        }
        if (!launcher) { setReading({ id, unknown: true }); return; }
        journal ??= await launcher.journal(id);
        if (active) setReading({ id, journal });
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : "Journal illisible.";
        if (active) setReading({ id, error, unknown: error === "Session inconnue." });
      }
    };
    void read();
    return () => { active = false; };
  }, [id, ready, address, folder, launcher]);

  return id ? reading?.id === id ? reading : { id } : undefined;
}
