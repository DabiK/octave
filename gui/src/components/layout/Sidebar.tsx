import type { ConnectionStatus } from "../../protocol/client.ts";
import { ago, folderName, plural } from "../../lib/format.ts";
import type { AgentInfo, AppState } from "../../store/state.ts";
import { agentStatusLabel } from "../../store/reducer.ts";
import { ChevronDown, ChevronRight, Gear, Plus, Search } from "../content/icons.tsx";
import type { Home, Launcher } from "../../protocol/launcher.ts";
import { agentRows, folderGroups, folderOpen, sessionRow } from "../../store/sessions.ts";
import type { FolderGroup, SessionEntry } from "../../store/sessions.ts";
import { useId, useState } from "preact/hooks";
import { SESSION_STATUS } from "../../pages/Home.tsx";

/** État de la session de la page, accordé à « session ». */
function mainLabel(state: AppState, connection: ConnectionStatus): { text: string; tone: string } {
  if (connection.phase === "offline") return { text: "reconnexion", tone: "warn" };
  if (connection.phase === "stopped") return { text: "moteur arrêté", tone: "off" };
  if (connection.phase !== "live") return { text: "connexion", tone: "off" };
  const activity = state.session?.activity;
  return activity === "turn" ? { text: "en cours", tone: "run" } : activity === "closed" ? { text: "fermée", tone: "off" } : { text: "prête", tone: "done" };
}
function childLabel(agent: AgentInfo): { text: string; tone: string } {
  if (agent.status === "running") return { text: agent.cells ? plural(agent.cells, "cellule") : "en cours", tone: "run" };
  return { text: agentStatusLabel[agent.status], tone: agent.status === "done" ? "done" : agent.status === "error" ? "bad" : "off" };
}

export function Sidebar({ state, connection, selected, settingsOpen, homeOpen, recent, launcher, onHome, onSelect, onSettings, pastOpen, pastState, pastSelected, onPast, onPastAgent }: {
  state: AppState; connection: ConnectionStatus; selected: string; settingsOpen: boolean; homeOpen?: boolean; recent?: Home; launcher?: Launcher;
  onHome?(): void; onSelect(agentId: string): void; onSettings(): void;
  /** Session passée ouverte en lecture, son état relu, l'agent lu, son ouverture et le choix d'un de ses agents. */
  pastOpen?: string; pastState?: AppState; pastSelected?: string; onPast?(sessionId: string): void; onPastAgent?(agentId: string): void;
}) {
  // Recherche dans les sessions connues du lanceur, y compris celles trop anciennes pour la liste.
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const groups = folderGroups(state, recent, { query, keep: pastOpen });
  const [opening, setOpening] = useState<string>();
  const [failure, setFailure] = useState<string>();
  // Repli choisi par session ; sans choix, seules la session de la page et la session relue sont dépliées.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const isOpen = (entry: SessionEntry) => folds[entry.id] ?? (entry.kind === "current" || entry.id === pastOpen);
  const toggle = (entry: SessionEntry) => {
    const next = !isOpen(entry);
    setFolds(now => ({ ...now, [entry.id]: next }));
    // Déplier une session passée la relit : ses agents viennent de son journal.
    if (next && entry.kind === "past" && entry.id !== pastOpen) open(entry);
  };
  // Repli choisi par dossier. Une recherche a ses propres replis, oubliés quand elle change : ceux d'avant reviennent quand le champ se vide.
  const [folderFolds, setFolderFolds] = useState<Record<string, boolean>>({});
  const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({});
  const isFolderOpen = (group: FolderGroup) => folderOpen(group, { folds: searching ? searchFolds : folderFolds, searching, pastOpen });
  const search = (next: string) => { setQuery(next); setSearchFolds({}); };
  // Le + d'un dossier y lance un moteur neuf, puis ouvre sa page.
  const openFolder = (path: string) => {
    if (!launcher || opening) return;
    setFailure(undefined);
    setOpening(`dossier:${path}`);
    launcher.open(path).catch(cause => { setFailure(cause instanceof Error ? cause.message : "Lancement impossible."); setOpening(undefined); });
  };
  const open = (entry: SessionEntry) => {
    if (entry.kind === "current") { onSelect("main"); return; }
    // Session relue : revenir à son fil ; journal en échec ou en lecture : le relire.
    if (entry.id === pastOpen && pastState) { onPastAgent?.("main"); return; }
    if (!launcher || opening || !entry.session) return;
    setFailure(undefined);
    // Une session servie par un moteur de ce lanceur s'ouvre dans sa page ; une session passée se lit ici, sans moteur.
    if (entry.kind === "past" && onPast) { setFolds(now => ({ ...now, [entry.id]: true })); onPast(entry.id); return; }
    setOpening(entry.id);
    launcher.open(entry.session.folder, { resume: entry.id }).catch(cause => { setFailure(cause instanceof Error ? cause.message : "Ouverture impossible."); setOpening(undefined); });
  };
  // La session parle d'elle-même : sous elle, seulement les agents qu'elle a lancés, en liste nommée d'après elle.
  const agentList = (source: AppState, current: boolean, title: string) => {
    const agents = agentRows(source);
    if (!agents.length) return null;
    return (
      <div role="list" aria-label={`Agents de ${title}`}>
        {agents.map(agent => {
          const label = childLabel(agent);
          const on = current ? selected === agent.id : pastSelected === agent.id;
          return (
            <div key={agent.id} role="listitem">
              <button class={`nav-row ${on ? "on" : ""}`} style={{ paddingLeft: `${30 + Math.min(agent.depth - 1, 3) * 14}px` }}
                aria-current={on ? "true" : undefined} title={agent.objective || agent.model} onClick={() => current ? onSelect(agent.id) : onPastAgent?.(agent.id)}>
                <span class={`dot ${label.tone}`} aria-hidden="true" />
                <span class="ellipsis">{agent.name}</span>
                <span class="nav-state">{label.text}</span>
              </button>
            </div>
          );
        })}
      </div>
    );
  };
  // Ligne d'une session, avec ses agents quand elle est dépliée.
  const sessionLine = (entry: SessionEntry) => {
    const status = entry.kind === "current" ? mainLabel(state, connection) : undefined;
    const { foldable, on } = sessionRow(entry, {
      agents: entry.kind === "current" ? agentRows(state).length : entry.id === pastOpen && pastState ? agentRows(pastState).length : undefined,
      selected: entry.kind === "current" ? selected : entry.id === pastOpen ? pastSelected : undefined, folded: !isOpen(entry) });
    const unfolded = foldable && isOpen(entry);
    const tone = status?.tone ?? (entry.kind === "live" ? "run" : "off");
    return (
      <div key={entry.id} class="nav-session" role="listitem">
        <div class={`nav-row session ${on ? "on" : ""}`}>
          {foldable ? (
            <button class="nav-fold" aria-expanded={unfolded} aria-label={unfolded ? `Replier ${entry.title}` : `Déplier ${entry.title}`} onClick={() => toggle(entry)}>
              {unfolded ? <ChevronDown /> : <ChevronRight />}
            </button>
          ) : <span class={`dot ${tone}`} aria-hidden="true" />}
          <button class="nav-open" disabled={entry.kind !== "current" && opening !== undefined}
            title={entry.session ? `${entry.title}\n${entry.session.folder} · ${SESSION_STATUS[entry.session.status] ?? entry.session.status}` : entry.title}
            aria-current={on ? "page" : undefined} onClick={() => open(entry)}>
            <span class="ellipsis">{opening === entry.id ? "Ouverture…" : entry.title}</span>
            <span class="nav-state">{status ? status.text : entry.kind === "live" ? "ouverte" : entry.session?.startedAt ? ago(entry.session.startedAt, Date.now()) : ""}</span>
          </button>
        </div>
        {unfolded && entry.kind === "current" && agentList(state, true, entry.title)}
        {unfolded && entry.kind === "past" && entry.id === pastOpen && (pastState ? agentList(pastState, false, entry.title) : <div class="nav-empty nested">Lecture du journal…</div>)}
      </div>
    );
  };
  const cwd = folderName(state.session?.cwd ?? "");
  const sessionsTitle = useId();
  return (
    <nav class="sidebar" aria-label="Sessions et agents">
      <div class="brand">Octave</div>
      {onHome ? <button class={`nav-action ${homeOpen ? "on" : ""}`} aria-current={homeOpen ? "page" : undefined} onClick={onHome}><Plus />Nouvelle session</button>
        : <button class="nav-action" disabled title="Page ouverte sans le lanceur : relancez npm run gui"><Plus />Nouvelle session</button>}
      <h2 class="nav-title" id={sessionsTitle}>Sessions</h2>
      <label class="nav-search">
        <Search />
        <input type="search" placeholder="Rechercher" aria-label="Rechercher une session" value={query} spellcheck={false} autocomplete="off"
          onInput={event => search(event.currentTarget.value)}
          onKeyDown={event => {
            // Échap vide d'abord la recherche, sans fermer en même temps un panneau ouvert ; champ vide, il lui revient.
            if (event.key !== "Escape" || !query) return;
            event.preventDefault();
            event.stopPropagation();
            search("");
          }} />
      </label>
      <div class="nav-list">
        {groups.length === 0 && <div class="nav-empty">{searching ? "Aucune session ne correspond." : "Aucune session pour l’instant."}</div>}
        {/* Dossiers en liste ; chaque dossier est un titre qui replie la liste de ses sessions. */}
        {groups.length > 0 && <div class="nav-folders" role="list" aria-labelledby={sessionsTitle}>
          {groups.map(group => {
            const unfolded = isFolderOpen(group);
            const launching = opening === `dossier:${group.path}`;
            return (
              <div key={group.path} class="nav-group" role="listitem">
                <div class={`nav-folder ${launching ? "busy" : ""}`}>
                  <h3 class="nav-folder-heading">
                    <button class="nav-folder-name" aria-expanded={unfolded} title={group.path || undefined}
                      onClick={() => (searching ? setSearchFolds : setFolderFolds)(now => ({ ...now, [group.path]: !unfolded }))}>
                      <span class="ellipsis">{launching ? `${group.name} · ouverture…` : group.name}</span>
                      {unfolded ? <ChevronDown /> : <ChevronRight />}
                    </button>
                  </h3>
                  {launcher && group.path && (
                    <button class="nav-folder-new" aria-label={`Nouvelle session dans ${group.name}`} title={`Nouvelle session dans ${group.path}`}
                      disabled={opening !== undefined} onClick={() => openFolder(group.path)}><Plus /></button>
                  )}
                </div>
                {unfolded && (group.entries.length
                  ? <div class="nav-sessions" role="list" aria-label={`Sessions de ${group.name}`}>{group.entries.map(entry => sessionLine(entry))}</div>
                  : <div class="nav-empty nested">Aucune session récente.</div>)}
              </div>
            );
          })}
        </div>}
        {!launcher && <div class="nav-empty">Les autres sessions s’affichent depuis npm run gui.</div>}
      </div>
      {failure && <div class="nav-empty bad-text" role="alert">{failure}</div>}
      <div class="grow" />
      {cwd && <div class="nav-foot" title={state.session?.cwd}>{cwd}</div>}
      <button class={`nav-action plain ${settingsOpen ? "on" : ""}`} aria-current={settingsOpen ? "page" : undefined} onClick={onSettings}><Gear />Réglages</button>
    </nav>
  );
}
