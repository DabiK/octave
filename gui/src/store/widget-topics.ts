// Sujets qu'un widget peut suivre par `octave.subscribe`. Liste fermée : rien de plus que ce que la page affiche déjà,
// sans sortie Python, sans valeur d'espace partagé ni texte de message.
import type { Workflows } from "../protocol/workflows.ts";
import type { AppState } from "./state.ts";

export const WIDGET_TOPICS = ["session", "agents", "cells", "workflows", "lots"] as const;
export type WidgetTopic = (typeof WIDGET_TOPICS)[number];
export const isWidgetTopic = (value: unknown): value is WidgetTopic => WIDGET_TOPICS.includes(value as WidgetTopic);

const RECENT_CELLS = 50;

/** Valeur d'un sujet pour l'état courant ; `workflows` vient du lanceur, `lots` de la dernière lecture de coordination. */
export function widgetTopic(topic: WidgetTopic, state: AppState, workflows?: Workflows): unknown {
  switch (topic) {
    case "session": {
      const session = state.session;
      return { title: state.title, activity: session?.activity ?? "closed", model: session?.model ?? "", effort: session?.effort ?? "",
        gauge: session?.gauge ? { tokens: session.gauge.tokens, window: session.gauge.window, percent: session.gauge.percent } : null };
    }
    case "agents": return state.agentOrder.map(id => state.agents[id]).filter(agent => !!agent).map(agent => ({
      id: agent.id, name: agent.name, parentId: agent.parentId, kind: agent.kind, status: agent.status, model: agent.model,
      objective: agent.objective, cells: agent.cells, resultStatus: agent.resultStatus ?? null, durationMs: agent.durationMs ?? null }));
    case "cells": return state.cellOrder.map(key => state.cells[key]).filter(cell => !!cell && !cell.host).slice(-RECENT_CELLS).map(cell => ({
      number: cell!.number, agentId: cell!.agentId, status: cell!.status, label: cell!.label, startedAt: cell!.startedAt, endedAt: cell!.endedAt ?? null }));
    case "workflows": return { runs: (workflows?.runs ?? []).map(run => ({ id: run.id, name: run.name, origin: run.origin, status: run.status, started: run.started,
      steps: run.steps.map(step => ({ id: step.id, name: step.name, status: step.status, depth: step.depth, started: step.started ?? null, ended: step.ended ?? null })) })) };
    case "lots": {
      const view = state.coordination;
      return { lots: (view?.lots ?? []).flatMap(board => board.lots.map(lot => ({ board: board.name, id: lot.id, version: lot.version, owner: lot.owner,
        state: lot.state, title: lot.title ?? null }))), spaces: view?.spaces ?? [] };
    }
  }
}
