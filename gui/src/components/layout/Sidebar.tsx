import type { ConnectionStatus } from "../../protocol/client.ts";
import { ago, folderName } from "../../lib/format.ts";
import type { AppState } from "../../store/state.ts";
import { Check, ChevronDown, ChevronRight, Close, Gear, Pencil, Plus, Search } from "../content/icons.tsx";
import type { Home, Launcher } from "../../protocol/launcher.ts";
import { folderGroups, folderOpen, SESSION_STATUS } from "../../store/sessions.ts";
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

export function Sidebar({ state, connection, selected, settingsOpen, collapsed, homeOpen, recent, launcher, onRenamed, onHome, onSelect, onSettings, pastOpen, onPast }: {
  state: AppState; connection: ConnectionStatus; selected: boolean; settingsOpen: boolean; collapsed: boolean; homeOpen?: boolean; recent?: Home; launcher?: Launcher;
  onRenamed(): void; onHome?(): void; onSelect(): void; onSettings(): void;
  pastOpen?: string; onPast?(sessionId: string): void;
}) {
  // Recherche dans les sessions connues du lanceur, y compris celles trop anciennes pour la liste.
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const groups = folderGroups(state, recent, { query, keep: pastOpen });
  const [editing, setEditing] = useState<string>();
  const [opening, setOpening] = useState<string>();
  const [failure, setFailure] = useState<string>();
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
    if (entry.kind === "current") { onSelect(); return; }
    if (!launcher || opening || !entry.session) return;
    setFailure(undefined);
    // Une session servie par un moteur de ce lanceur s'ouvre dans sa page ; une session passée se lit ici, sans moteur.
    if (entry.kind === "past" && onPast) { onPast(entry.id); return; }
    setOpening(entry.id);
    launcher.open(entry.session.folder, { resume: entry.id }).catch(cause => { setFailure(cause instanceof Error ? cause.message : "Could not open session."); setOpening(undefined); });
  };
  const sessionLine = (entry: SessionEntry) => {
    const status = entry.kind === "current" ? mainLabel(state, connection) : undefined;
    const on = entry.kind === "current" ? selected : entry.id === pastOpen;
    const tone = status?.tone ?? (entry.kind === "live" ? "run" : "off");
    return (
      <div key={entry.id} class="nav-session" role="listitem">
        {editing === entry.id && launcher ? (
          <RenameSession entry={entry} launcher={launcher} onCancel={() => setEditing(undefined)}
            onSaved={() => { setEditing(id => id === entry.id ? undefined : id); onRenamed(); }} />
        ) : <div class={`nav-row session ${on ? "on" : ""}`}>
          <span class={`dot ${tone}`} aria-hidden="true" />
          <button class="nav-open" disabled={entry.kind !== "current" && opening !== undefined}
            title={entry.session ? `${entry.title}\n${entry.session.folder} · ${SESSION_STATUS[entry.session.status] ?? entry.session.status}` : entry.title}
            aria-current={on ? "page" : undefined} onClick={() => open(entry)}>
            <span class="ellipsis">{opening === entry.id ? "Opening…" : entry.title}</span>
            <span class="nav-state">{status ? status.text : entry.kind === "live" ? "open" : entry.session?.startedAt ? ago(entry.session.startedAt, Date.now()) : ""}</span>
          </button>
          {launcher && <button class="nav-edit" aria-label={`Rename ${entry.title}`} title="Rename session"
            onClick={() => setEditing(entry.id)}><Pencil /></button>}
        </div>}
      </div>
    );
  };
  const cwd = folderName(state.session?.cwd ?? "");
  const sessionsTitle = useId();
  return (
    <nav id="conversations-sidebar" class="sidebar" aria-label="Conversations" hidden={collapsed}>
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
