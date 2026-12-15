import type { ConnectionStatus } from "../protocol/client.ts";
import { folderName, plural } from "../format.ts";
import type { AgentInfo, AppState } from "../store/state.ts";
import { agentStatusLabel } from "../store/reducer.ts";
import { Gear, Plus } from "./icons.tsx";

function mainLabel(state: AppState, connection: ConnectionStatus): { text: string; tone: string } {
  if (connection.phase === "offline") return { text: "reconnexion", tone: "warn" };
  if (connection.phase === "stopped") return { text: "moteur arrêté", tone: "off" };
  if (connection.phase !== "live") return { text: "connexion", tone: "off" };
  const activity = state.session?.activity;
  return activity === "turn" ? { text: "en cours", tone: "run" } : activity === "closed" ? { text: "fermé", tone: "off" } : { text: "prêt", tone: "done" };
}
function childLabel(agent: AgentInfo): { text: string; tone: string } {
  if (agent.status === "running") return { text: agent.cells ? plural(agent.cells, "cellule") : "en cours", tone: "run" };
  return { text: agentStatusLabel[agent.status], tone: agent.status === "done" ? "done" : agent.status === "error" ? "bad" : "off" };
}

export function Sidebar({ state, connection, selected, settingsOpen, onSelect, onSettings }: {
  state: AppState; connection: ConnectionStatus; selected: string; settingsOpen: boolean; onSelect(agentId: string): void; onSettings(): void;
}) {
  const agents = state.agentOrder.map(id => state.agents[id]!).filter(Boolean);
  const cwd = folderName(state.session?.cwd ?? "");
  return (
    <nav class="sidebar" aria-label="Session et agents">
      <div class="brand">Octave</div>
      <button class="nav-action" disabled title="Lanceur de sessions : à venir"><Plus />Nouvelle session<span class="soon">à venir</span></button>
      <div class="nav-title">Cette session</div>
      {agents.length === 0 && <div class="nav-empty">Aucun agent pour l’instant.</div>}
      {agents.map(agent => {
        const label = agent.id === "main" ? mainLabel(state, connection) : childLabel(agent);
        return (
          <button key={agent.id} class={`nav-row ${selected === agent.id ? "on" : ""}`} style={{ paddingLeft: `${10 + Math.min(agent.depth, 3) * 14}px` }}
            aria-current={selected === agent.id ? "true" : undefined} title={agent.objective || agent.model} onClick={() => onSelect(agent.id)}>
            <span class={`dot ${label.tone}`} aria-hidden="true" />
            <span class="ellipsis">{agent.name}</span>
            <span class="nav-state">{label.text}</span>
          </button>
        );
      })}
      <div class="nav-title">Récentes</div>
      <div class="nav-empty">Sessions récentes : à venir.</div>
      <div class="grow" />
      {cwd && <div class="nav-foot" title={state.session?.cwd}>{cwd}</div>}
      <button class={`nav-action plain ${settingsOpen ? "on" : ""}`} aria-current={settingsOpen ? "page" : undefined} onClick={onSettings}><Gear />Réglages</button>
    </nav>
  );
}
