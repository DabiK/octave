import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { navigate } from "./history.ts";
import type { SessionRoute, View } from "./route.ts";

/** Le panneau d'un bot est à part : il reste ouvert quand sa conversation change de moteur. */
export type PanelView = Exclude<View, "thread" | "bot">;
export type PanelTab = Exclude<PanelView, "panel">;

/** L'adresse désigne la vue visible. Les autres onglets gardent leur dernière sélection
 * dans l'espace de travail de ce moteur, y compris quand le panneau est masqué. */
export function usePanelTabs(route: SessionRoute | undefined) {
  const [tabs, setTabs] = useState<PanelTab[]>([]);
  const selections = useRef(new Map<PanelTab, SessionRoute>());
  const last = useRef<PanelView>("panel");
  const previous = useRef<PanelTab | undefined>(undefined);
  const view = !route || route.view === "bot" ? "thread" : route.view;
  useLayoutEffect(() => {
    if (!route || view === "thread") return;
    last.current = view;
    if (view === "panel") return;
    previous.current = view;
    selections.current.set(view, route);
    setTabs(open => open.includes(view) ? open : [...open, view]);
  }, [route]);

  const select = (next: PanelView, replace = view === "panel") => {
    if (!route) return;
    const saved = next !== "panel" ? selections.current.get(next) : undefined;
    const threadId = view === "thread" ? route.agentId : route.threadId;
    const target: SessionRoute = { page: "session", sessionId: route.sessionId, view: next, threadId };
    // Depuis la fiche d’un agent, Cells et Variables portent sur son Python.
    const from = view === "panel" ? previous.current : view;
    const agent = from === "agents" ? selections.current.get("agents")?.agentId : undefined;
    if (agent && (next === "cells" || next === "variables")) navigate({ ...target, agentId: agent }, { replace });
    else navigate(saved ?? target, { replace });
  };
  const close = (tab: PanelTab) => {
    const index = tabs.indexOf(tab);
    selections.current.delete(tab);
    setTabs(open => open.filter(item => item !== tab));
    if (view === tab) select(tabs[index + 1] ?? tabs[index - 1] ?? "panel", true);
  };
  const started = (incoming: PanelTab[]) => {
    const added = incoming.filter(tab => !tabs.includes(tab));
    if (!added.length) return;
    setTabs(open => [...new Set([...open, ...added])]);
    // Le panneau d'un bot ne cède pas la place à un worker qui démarre : l'onglet attend dans l'autre panneau.
    if (route && route.view !== "bot" && (view === "thread" || (view === "panel" && !tabs.length))) {
      navigate({ page: "session", sessionId: route.sessionId, view: added[0]! }, { replace: true, automatic: true });
    }
  };
  const returnTab = previous.current && tabs.includes(previous.current) ? previous.current : tabs.at(-1);
  return { tabs, select, close, started, returnTab, reopen: () => select(last.current) };
}
