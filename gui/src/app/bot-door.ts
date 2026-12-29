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

const resting = (state?: BotSummary["state"]) => state === "stopped" || state === "error";
/** Temps laissé au service pour dire si un moteur qui se ferme a été arrêté ou relancé. */
const SETTLE_MS = 1200;

/**
 * Passe de l'adresse d'un bot à sa conversation. Une conversation dont le moteur a disparu revient à cette adresse, puis se rouvre :
 * changer de modèle ou de dossier relance le bot. Un bot arrêté ou en panne attend un geste.
 */
export function useBotDoor(route: Route, bots: BotsStore, launcher: Launcher | undefined, sessionId: string | undefined, phase: ConnectionStatus["phase"]) {
  const { id, panel } = botOf(route, bots.state.sessions), bot = bots.state.bots.find(item => item.id === id);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ bot: string; text: string }>();
  const attempt = useRef(0), opening = useRef<string | undefined>(undefined), closed = useRef(false);
  const lost = route.page === "session" && !!bot && !!launcher && (route.sessionId !== sessionId || phase === "stopped");
  const stray = route.page === "session" && route.view === "bot" && !id && bots.state.phase !== "loading";
  useLayoutEffect(() => {
    if (lost) { closed.current = phase === "stopped"; navigate(doorRoute(id!, panel), { replace: true, automatic: true }); }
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
        if (!mine() || resting(await bots.refresh(target)) || !mine()) return;
      }
      closed.current = false;
      await launcher.openBot(target);
    } catch (cause) {
      if (mine()) setFailure({ bot: target, text: cause instanceof Error && cause.message ? cause.message : "Could not open this conversation." });
    } finally { if (mine()) { opening.current = undefined; setBusy(false); } }
  };
  const door = route.page === "bot" ? route.bot : undefined, awake = !!bot && !resting(bot.state);
  useEffect(() => {
    if (!door) { attempt.current++; opening.current = undefined; setBusy(false); return; }
    if (!awake || opening.current === door) return;
    if (bot?.sessionId && bot.sessionId === sessionId && phase === "live") navigate(talkRoute(sessionId, panel), { replace: true, automatic: true });
    else void open(door, false);
  }, [door, awake, launcher]);
  return { id, bot, panel, busy, failure: failure && failure.bot === door ? failure.text : undefined, open: () => { if (door) void open(door, true); } };
}
