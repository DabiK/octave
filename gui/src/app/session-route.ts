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
type Marks = Pick<Storage, "getItem" | "setItem">;

/** Retient qu'on a déjà rechargé vers `address` : un second essai vers la même adresse est refusé. Sans stockage, aucun rechargement. */
export function markReload(storage: Marks | undefined, address: string): boolean {
  try {
    if (!storage || storage.getItem(REDIRECT) === address) return false;
    storage.setItem(REDIRECT, address);
    return true;
  } catch { return false; } // Sans marqueur, ne pas risquer de boucle.
}

/**
 * Adresse d'une session que le moteur de la page ne sert pas. Le lanceur peut rejoindre le moteur sans changer de
 * document. Sans lanceur, un seul rechargement est tenté pour éviter les boucles.
 */
export function otherSessionStep(live: boolean, hasLauncher: boolean, mark: () => boolean): "open" | "assign" | "read" | "unknown" {
  if (hasLauncher) return live ? "open" : "read";
  return mark() ? "assign" : "unknown";
}

type Reading = { id: string; journal?: Journal; error?: string; unknown?: boolean };

/** Précédent peut viser une autre session après rechargement sur le moteur par défaut.
 * Ne jamais afficher les données de celui-ci sous l'adresse de l'autre session. */
export function useOtherSession(route: Route, sessionId: string | undefined, launcher: Launcher | undefined, home: Home | undefined, homeError?: string, /** La session de la page est fermée : elle se relit comme les autres. */ left = false) {
  const id = route.page === "session" && (left || route.sessionId !== sessionId) ? route.sessionId : undefined;
  const [reading, setReading] = useState<Reading>();
  const live = !!id && home?.live.includes(id);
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
      try {
        let storage: Marks | undefined;
        try { storage = sessionStorage; } catch { /* Stockage refusé : aucun rechargement. */ }
        const step = otherSessionStep(!!live, !!launcher, () => markReload(storage, formatRoute(route)));
        if (step === "assign") { location.assign(formatRoute(route)); return; }
        if (step === "unknown" || !launcher) { setReading({ id, unknown: true }); return; }
        if (step === "open") {
          try { await launcher.open({ live: id }, { restoreView: true }); return; }
          catch { /* Si le moteur vient de disparaître, tenter la lecture du journal. */ }
        }
        const journal = await launcher.journal(id);
        if (active) setReading({ id, journal });
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : "Unreadable log.";
        if (active) setReading({ id, error, unknown: error === "Unknown session." });
      }
    };
    void read();
    return () => { active = false; };
  }, [id, ready, address, launcher]);

  return id ? reading?.id === id ? reading : { id } : undefined;
}
