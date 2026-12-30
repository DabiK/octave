import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { BotSummary } from "../protocol/bots.ts";
import type { ConnectionStatus } from "../protocol/client.ts";
import type { Launcher } from "../protocol/launcher.ts";
import type { BotsStore } from "../store/bots.ts";
import { navigate } from "./history.ts";
import type { BotPanel, Route } from "./route.ts";

/** Le bot que l'adresse désigne, et la vue de son panneau. */
export function botOf(route: Route, sessions: Record<string, string>): { id?: string; panel?: BotPanel } {
  if (route.page === "bot") return { id: route.bot, panel: route.panel };
  if (route.page === "session") return { id: sessions[route.sessionId], panel: route.view === "bot" ? route.bot : undefined };
  return {};
}

/** Adresse de la conversation d'un bot, panneau ouvert ou non. */
export const talkRoute = (sessionId: string, panel?: BotPanel): Route => panel ? { page: "session", sessionId, view: "bot", bot: panel } : { page: "session", sessionId, view: "thread" };
export const doorRoute = (bot: string, panel?: BotPanel): Route => ({ page: "bot", bot, ...(panel ? { panel } : {}) });

/** Temps laissé au service pour dire si un moteur qui se ferme a été arrêté ou relancé. */
const SETTLE_MS = 1200;

/**
 * Passe de l'adresse d'un bot à sa conversation. Une conversation dont le moteur a disparu revient à cette adresse, puis se rouvre :
 * changer de modèle ou de dossier relance le bot. Un bot arrêté attend un geste. Un moteur tombé attend que le service le relance :
 * le rouvrir d'ici passerait outre ses délais.
 */
export function useBotDoor(route: Route, bots: BotsStore, launcher: Launcher | undefined, sessionId: string | undefined, phase: ConnectionStatus["phase"]) {
  const { id, panel } = botOf(route, bots.state.sessions), bot = bots.state.bots.find(item => item.id === id);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ bot: string; text: string }>();
  const attempt = useRef(0), opening = useRef<string | undefined>(undefined), closed = useRef(false), fell = useRef(false);
  /** Session montrée que le service a déjà dite en cours : une autre à sa place signale un moteur relancé, même sans adieu du premier. */
  const known = useRef<string | undefined>(undefined);
  const shown = route.page === "session" ? route.sessionId : undefined;
  if (shown && bot?.sessionId === shown) known.current = shown;
  const replaced = !!shown && known.current === shown && !!bot?.sessionId && bot.sessionId !== shown;
  // Connexion coupée et bot qui ne tourne pas : ce n'est pas le réseau, son moteur est tombé.
  const dropped = phase === "offline" && (bot?.state === "stopped" || bot?.state === "error" || bot?.state === "starting");
  const lost = !!shown && !!bot && !!launcher && (shown !== sessionId || phase === "stopped" || replaced || dropped);
  const stray = route.page === "session" && route.view === "bot" && !id && bots.state.phase !== "loading";
  useLayoutEffect(() => {
    if (lost) { closed.current = phase === "stopped"; fell.current = shown === sessionId; known.current = undefined; navigate(doorRoute(id!, panel), { replace: true, automatic: true }); }
    else if (stray && route.page === "session") navigate(talkRoute(route.sessionId), { replace: true, automatic: true });
  }, [lost, stray]);

  const open = async (target: string, asked: boolean) => {
    if (!launcher) return;
    const current = ++attempt.current, mine = () => attempt.current === current;
    opening.current = target;
    setBusy(true);
    setFailure(undefined);
    try {
      if (!asked) {
        if (closed.current) await new Promise(done => setTimeout(done, SETTLE_MS));
        if (!mine()) return;
        const state = await bots.refresh(target);
        if (!mine() || state === "stopped" || (state === "error" && fell.current)) return;
      }
      closed.current = fell.current = false;
      await launcher.openBot(target);
    } catch (cause) {
      if (mine()) setFailure({ bot: target, text: cause instanceof Error && cause.message ? cause.message : "Could not open this conversation." });
    } finally { if (mine()) { opening.current = undefined; setBusy(false); } }
  };
  const door = route.page === "bot" ? route.bot : undefined;
  const waited = useRef(false);
  const asleep = !bot || bot.state === "stopped", up = bot?.state === "idle" || bot?.state === "working";
  useEffect(() => {
    // Une autre adresse remplace l'ouverture en cours : elle ne ramènera pas la page au bot qu'on vient de quitter.
    if (opening.current && opening.current !== door) { attempt.current++; opening.current = undefined; setBusy(false); closed.current = fell.current = false; }
    if (!door) {
      attempt.current++;
      // Y revenir ensuite est un geste de la personne : il peut relancer un bot tombé.
      if (waited.current) waited.current = fell.current = false;
      return;
    }
    waited.current = true;
    if (asleep || opening.current === door) return;
    if (!fell.current && bot?.sessionId && bot.sessionId === sessionId && phase === "live") navigate(talkRoute(sessionId, panel), { replace: true, automatic: true });
    else void open(door, false);
  }, [door, asleep, up, launcher]);
  return { id, bot, panel, busy, failure: failure && failure.bot === door ? failure.text : undefined, open: () => { if (door) void open(door, true); } };
}
