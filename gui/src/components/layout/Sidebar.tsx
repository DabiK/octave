import type { ConnectionStatus } from "../../protocol/client.ts";
import { ago, folderName, plural } from "../../lib/format.ts";
import type { AgentInfo, AppState } from "../../store/state.ts";
import { agentStatusLabel } from "../../store/reducer.ts";
import { Check, ChevronDown, ChevronRight, Close, Gear, Pencil, Plus, Search } from "../content/icons.tsx";
import type { Home, Launcher } from "../../protocol/launcher.ts";
import { agentRows, folderGroups, folderOpen, sessionRow, SESSION_STATUS } from "../../store/sessions.ts";
import type { FolderGroup, SessionEntry } from "../../store/sessions.ts";
import { useEffect, useId, useRef, useState } from "preact/hooks";

/** État de la session de la page, accordé à « session ». */
function mainLabel(state: AppState, connection: ConnectionStatus): { text: string; tone: string } {
  if (connection.phase === "offline") return { text: "reconnecting", tone: "warn" };
  if (connection.phase === "stopped") return { text: "engine stopped", tone: "off" };
  if (connection.phase !== "live") return { text: "connecting", tone: "off" };
  const activity = state.session?.activity;
  return activity === "turn" ? { text: "running", tone: "run" } : activity === "closed" ? { text: "closed", tone: "off" } : { text: "ready", tone: "done" };
}
function childLabel(agent: AgentInfo): { text: string; tone: string } {
  if (agent.status === "running") return { text: agent.cells ? plural(agent.cells, "cell") : "running", tone: "run" };
  return { text: agentStatusLabel[agent.status], tone: agent.status === "done" ? "done" : agent.status === "error" ? "bad" : "off" };
}

function RenameSession({ entry, launcher, onCancel, onSaved }: {
  entry: SessionEntry; launcher: Launcher; onCancel(): void; onSaved(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(entry.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { input.current?.select(); }, []);
  const name = value.trim();
  const save = async () => {
    if (!name || saving) return;
    if (name === entry.title) { onCancel(); return; }
    setSaving(true);
    try { await launcher.rename(entry.id, name); onSaved(); }
    catch (cause) { setSaving(false); setError(cause instanceof Error ? cause.message : "Could not rename session."); }
  };
  return (<>
    <form class="nav-rename" onSubmit={event => { event.preventDefault(); void save(); }} onKeyDown={event => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      if (!saving) onCancel();
    }}>
      <input ref={input} aria-label="Session name" value={value} maxLength={120} disabled={saving} autoComplete="off"
        onInput={event => { setValue(event.currentTarget.value); setError(undefined); }} />
      <button class="nav-edit" type="submit" disabled={!name || saving} aria-label="Save name" title="Save"><Check size={14} /></button>
      <button class="nav-edit" type="button" disabled={saving} aria-label="Cancel renaming" title="Cancel" onClick={onCancel}><Close /></button>
    </form>
    {error && <div class="nav-empty bad-text" role="alert">{error}</div>}
  </>);
}

export function Sidebar({ state, connection, selected, settingsOpen, collapsed, homeOpen, recent, launcher, onRenamed, onHome, onSelect, onSettings, pastOpen, pastState, pastSelected, onPast, onPastAgent }: {
  state: AppState; connection: ConnectionStatus; selected: string; settingsOpen: boolean; collapsed: boolean; homeOpen?: boolean; recent?: Home; launcher?: Launcher;
  onRenamed(): void; onHome?(): void; onSelect(agentId: string): void; onSettings(): void;
  /** Session passée ouverte en lecture, son état relu, l'agent lu, son ouverture et le choix d'un agent d'une session passée. */
  pastOpen?: string; pastState?: AppState; pastSelected?: string; onPast?(sessionId: string): void; onPastAgent?(sessionId: string, agentId: string): void;
}) {
  // Recherche dans les sessions connues du lanceur, y compris celles trop anciennes pour la liste.
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const groups = folderGroups(state, recent, { query, keep: pastOpen });
  const [editing, setEditing] = useState<string>();
  const [opening, setOpening] = useState<string>();
  const [failure, setFailure] = useState<string>();
  // Repli choisi par session, par sa flèche seule : ouvrir une session ne change le repli d'aucune, pour que ses agents
  // n'apparaissent ni ne disparaissent sous le clic. Sans choix, seule la session de la page est dépliée.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const isOpen = (entry: SessionEntry) => folds[entry.id] ?? entry.kind === "current";
  // Agents de chaque session passée relue dans cette page : une session qu'on quitte, ou qu'on relit, garde sa liste.
  const known = useRef(new Map<string, AgentInfo[]>());
  if (pastOpen && pastState) known.current.set(pastOpen, agentRows(pastState));
  // Lecture quittée avant la fin : la session oublie la flèche dépliée, pour qu'y revenir par son titre ne la déplie pas.
  const lastRead = useRef(pastOpen);
  useEffect(() => {
    const left = lastRead.current;
    lastRead.current = pastOpen;
    if (left && left !== pastOpen && !known.current.has(left)) setFolds(({ [left]: _left, ...rest }) => rest);
  }, [pastOpen]);
  /** Agents sous une ligne : ceux de la page, ou ceux d'une session passée déjà relue ; inconnus avant toute lecture. */
  const agentsOf = (entry: SessionEntry) => entry.kind === "current" ? agentRows(state) : entry.kind === "past" ? known.current.get(entry.id) : undefined;
  const toggle = (entry: SessionEntry, unfolded: boolean) => {
    const next = !unfolded;
    setFolds(now => ({ ...now, [entry.id]: next }));
    // Déplier une session passée jamais relue la relit : ses agents viennent de son journal.
    if (next && entry.kind === "past" && entry.id !== pastOpen && !known.current.has(entry.id)) open(entry);
  };
  // Repli choisi par dossier. Une recherche a ses propres replis, oubliés quand elle change : ceux d'avant reviennent quand le champ se vide.
  const [folderFolds, setFolderFolds] = useState<Record<string, boolean>>({});
  const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({});
  const isFolderOpen = (group: FolderGroup) => folderOpen(group, { folds: searching ? searchFolds : folderFolds, searching, pastOpen });
  // Une ligne masquée perd son champ : ne pas rouvrir un brouillon disparu quand elle revient.
  const editingVisible = editing && groups.some(group => isFolderOpen(group) && group.entries.some(entry => entry.id === editing));
  useEffect(() => { if (editing && !editingVisible) setEditing(undefined); }, [editing, editingVisible]);
  const search = (next: string) => { setQuery(next); setSearchFolds({}); };
  // Le + d'un dossier y lance un moteur neuf, puis ouvre sa page.
  const openFolder = (path: string) => {
    if (!launcher || opening) return;
    setFailure(undefined);
    setOpening(`dossier:${path}`);
    launcher.open(path).catch(cause => { setFailure(cause instanceof Error ? cause.message : "Could not start session."); setOpening(undefined); });
  };
  const open = (entry: SessionEntry) => {
    if (entry.kind === "current") { onSelect("main"); return; }
    // Session relue : revenir à son fil ; journal en échec ou en lecture : le relire.
    if (entry.id === pastOpen && pastState) { onPastAgent?.(entry.id, "main"); return; }
    if (!launcher || opening || !entry.session) return;
    setFailure(undefined);
    // Une session servie par un moteur de ce lanceur s'ouvre dans sa page ; une session passée se lit ici, sans moteur.
    if (entry.kind === "past" && onPast) { onPast(entry.id); return; }
    setOpening(entry.id);
    launcher.open(entry.session.folder, { resume: entry.id }).catch(cause => { setFailure(cause instanceof Error ? cause.message : "Could not open session."); setOpening(undefined); });
  };
  // La session parle d'elle-même : sous elle, seulement les agents qu'elle a lancés, en liste nommée d'après elle.
  // Un agent n'est marqué lu que dans la session affichée : deux sessions peuvent donner le même identifiant à leurs agents.
  const agentList = (entry: SessionEntry, agents: AgentInfo[]) => {
    if (!agents.length) return null;
    const current = entry.kind === "current";
    const chosen = current ? selected : entry.id === pastOpen ? pastSelected : undefined;
    return (
      <div role="list" aria-label={`Agents in ${entry.title}`}>
        {agents.map(agent => {
          const label = childLabel(agent);
          const on = chosen === agent.id;
          return (
            <div key={agent.id} role="listitem">
              <button class={`nav-row ${on ? "on" : ""}`} style={{ paddingLeft: `${30 + Math.min(agent.depth - 1, 3) * 14}px` }}
                aria-current={on ? "true" : undefined} title={agent.objective || agent.model} onClick={() => current ? onSelect(agent.id) : onPastAgent?.(entry.id, agent.id)}>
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
    const agents = agentsOf(entry);
    const reading = entry.kind === "past" && entry.id === pastOpen;
    // Une session passée dont on ne connaît pas encore les agents ne se montre dépliée que pendant la lecture de son journal.
    const shown = isOpen(entry) && (agents !== undefined || reading);
    const { foldable, on } = sessionRow(entry, { agents: agents?.length, selected: entry.kind === "current" ? selected : reading ? pastSelected : undefined, folded: !shown });
    const unfolded = foldable && shown;
    const tone = status?.tone ?? (entry.kind === "live" ? "run" : "off");
    return (
      <div key={entry.id} class="nav-session" role="listitem">
        {editing === entry.id && launcher ? (
          <RenameSession entry={entry} launcher={launcher} onCancel={() => setEditing(undefined)}
            onSaved={() => { setEditing(id => id === entry.id ? undefined : id); onRenamed(); }} />
        ) : <div class={`nav-row session ${on ? "on" : ""}`}>
          {foldable ? (
            <button class="nav-fold" aria-expanded={unfolded} aria-label={unfolded ? `Collapse ${entry.title}` : `Expand ${entry.title}`} onClick={() => toggle(entry, unfolded)}>
              {unfolded ? <ChevronDown /> : <ChevronRight />}
            </button>
          ) : <span class={`dot ${tone}`} aria-hidden="true" />}
          <button class="nav-open" disabled={entry.kind !== "current" && opening !== undefined}
            title={entry.session ? `${entry.title}\n${entry.session.folder} · ${SESSION_STATUS[entry.session.status] ?? entry.session.status}` : entry.title}
            aria-current={on ? "page" : undefined} onClick={() => open(entry)}>
            <span class="ellipsis">{opening === entry.id ? "Opening…" : entry.title}</span>
            <span class="nav-state">{status ? status.text : entry.kind === "live" ? "open" : entry.session?.startedAt ? ago(entry.session.startedAt, Date.now()) : ""}</span>
          </button>
          {launcher && <button class="nav-edit" aria-label={`Rename ${entry.title}`} title="Rename session"
            onClick={() => setEditing(entry.id)}><Pencil /></button>}
        </div>}
        {unfolded && (agents ? agentList(entry, agents) : <div class="nav-empty nested">Reading log…</div>)}
      </div>
    );
  };
  const cwd = folderName(state.session?.cwd ?? "");
  const sessionsTitle = useId();
  return (
    <nav id="conversations-sidebar" class="sidebar" aria-label="Sessions and agents" hidden={collapsed}>
      <div class="brand">Octave</div>
      {onHome ? <button class={`nav-action ${homeOpen ? "on" : ""}`} aria-current={homeOpen ? "page" : undefined} onClick={onHome}><Plus />New session</button>
        : <button class="nav-action" disabled title="Opened without the launcher. Run npm run gui again."><Plus />New session</button>}
      <h2 class="nav-title" id={sessionsTitle}>Sessions</h2>
      <label class="nav-search">
        <Search />
        <input type="search" placeholder="Search" aria-label="Search sessions" value={query} spellcheck={false} autocomplete="off"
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
        {groups.length === 0 && <div class="nav-empty">{searching ? "No matching sessions." : "No sessions yet."}</div>}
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
                      <span class="ellipsis">{launching ? `${group.name} · opening…` : group.name}</span>
                      {unfolded ? <ChevronDown /> : <ChevronRight />}
                    </button>
                  </h3>
                  {launcher && group.path && (
                    <button class="nav-folder-new" aria-label={`New session in ${group.name}`} title={`New session in ${group.path}`}
                      disabled={opening !== undefined} onClick={() => openFolder(group.path)}><Plus /></button>
                  )}
                </div>
                {unfolded && (group.entries.length
                  ? <div class="nav-sessions" role="list" aria-label={`Sessions in ${group.name}`}>{group.entries.map(entry => sessionLine(entry))}</div>
                  : <div class="nav-empty nested">No recent sessions.</div>)}
              </div>
            );
          })}
        </div>}
        {!launcher && <div class="nav-empty">Run npm run gui to see other sessions.</div>}
      </div>
      {failure && <div class="nav-empty bad-text" role="alert">{failure}</div>}
      <div class="grow" />
      {cwd && <div class="nav-foot" title={state.session?.cwd}>{cwd}</div>}
      <button class={`nav-action plain ${settingsOpen ? "on" : ""}`} aria-current={settingsOpen ? "page" : undefined} onClick={onSettings}><Gear />Settings</button>
    </nav>
  );
}
