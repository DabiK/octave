import type { ConnectionStatus } from "../protocol/client.ts";
import { folderName, plural } from "../format.ts";
import type { AgentInfo, AppState } from "../store/state.ts";
import { agentStatusLabel } from "../store/reducer.ts";
import { Gear, Plus } from "./icons.tsx";
import type { Home, Launcher } from "../protocol/launcher.ts";
import { SESSION_STATUS } from "./Home.tsx";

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

export function Sidebar({ state, connection, selected, settingsOpen, homeOpen, recent, launcher, onHome, onSelect, onSettings }: {
  state: AppState; connection: ConnectionStatus; selected: string; settingsOpen: boolean; homeOpen?: boolean; recent?: Home; launcher?: Launcher;
  onHome?(): void; onSelect(agentId: string): void; onSettings(): void;
}) {
  const others = recent?.sessions.filter(session => session.id !== recent.currentSession).slice(0, 6) ?? [];
  const agents = state.agentOrder.map(id => state.agents[id]!).filter(Boolean);
  const cwd = folderName(state.session?.cwd ?? "");
  return (
    <nav class="sidebar" aria-label="Session et agents">
      <div class="brand">Octave</div>
      {onHome ? <button class={`nav-action ${homeOpen ? "on" : ""}`} aria-current={homeOpen ? "page" : undefined} onClick={onHome}><Plus />Nouvelle session</button>
        : <button class="nav-action" disabled title="Page ouverte sans le lanceur : relancez npm run gui"><Plus />Nouvelle session</button>}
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
      {!launcher && <div class="nav-empty">Disponibles depuis npm run gui.</div>}
      {launcher && recent && !others.length && <div class="nav-empty">Aucune autre session.</div>}
      {launcher && others.map(session => (
        <button key={session.id} class="nav-row" title={`${session.folder} · ${SESSION_STATUS[session.status] ?? session.status}`}
          onClick={() => void launcher.open(session.folder, { resume: session.id }).catch(() => onHome?.())}>
          <span class={`dot ${recent?.live.includes(session.id) ? "run" : "off"}`} aria-hidden="true" />
          <span class="ellipsis">{session.title ?? "Session sans message"}</span>
          <span class="nav-state">{folderName(session.folder)}</span>
        </button>
      ))}
      <div class="grow" />
      {cwd && <div class="nav-foot" title={state.session?.cwd}>{cwd}</div>}
      <button class={`nav-action plain ${settingsOpen ? "on" : ""}`} aria-current={settingsOpen ? "page" : undefined} onClick={onSettings}><Gear />Réglages</button>
    </nav>
  );
}
