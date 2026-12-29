import { MAX_SESSION_SELECTION } from "../../../session-id.ts";
import type { SessionAction, SessionCollection } from "../../../session-id.ts";
import type { ConnectionStatus } from "../../protocol/client.ts";
import { ago, folderName } from "../../lib/format.ts";
import type { AppState } from "../../store/state.ts";
import { Book, Check, ChevronDown, ChevronRight, Close, Gear, Pencil, Plus, Search } from "../content/icons.tsx";
import type { Home, Launcher } from "../../protocol/launcher.ts";
import { folderGroups, folderOpen, SESSION_STATUS } from "../../store/sessions.ts";
import type { FolderGroup, SessionEntry } from "../../store/sessions.ts";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";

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

const COLLECTIONS = { sessions: "Sessions", archived: "Archived", trashed: "Trash" } as const;

export function Sidebar({ state, connection, selected, settingsOpen, collapsed, homeOpen, recent, launcher, refreshError, onChanged, onHome, onSelect, onSettings, onIntroduction, pastOpen, onPast }: {
  state: AppState; connection: ConnectionStatus; selected: boolean; settingsOpen: boolean; collapsed: boolean; homeOpen?: boolean; recent?: Home; launcher?: Launcher; refreshError?: string;
  onChanged(): void; onHome?(): void; onSelect(): void; onSettings(): void; onIntroduction(): void;
  pastOpen?: string; onPast?(sessionId: string): void;
}) {
  // Recherche dans les sessions connues du lanceur, y compris celles trop anciennes pour la liste.
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const [collection, setCollection] = useState<SessionCollection>("sessions");
  const groups = useMemo(() => folderGroups(state, recent, { query, keep: pastOpen, collection,
    ...(searching || collection !== "sessions" ? { limit: Infinity } : {}) }),
    [state, state.title, state.session?.id, state.session?.cwd, state.session?.resumedFrom, state.session?.activity, recent, query, pastOpen, collection]);
  const [selection, setSelection] = useState<Map<string, string>>();
  const confirmation = useId();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const selectButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const count = selection?.size ?? 0;
  useEffect(() => { (confirmDelete ? cancelDelete : deleteButton).current?.focus(); }, [confirmDelete]);
  const endSelection = () => {
    setConfirmDelete(false);
    setSelection(undefined);
    setActionError(undefined);
    selectButton.current?.focus();
  };
  const dismissDelete = () => { setConfirmDelete(false); setActionError(undefined); };
  const toggleSession = ({ id, title }: SessionEntry) => setSelection(current => {
    if (!current || saving || confirmDelete) return current;
    const next = new Map(current);
    if (next.has(id)) next.delete(id);
    else if (next.size < MAX_SESSION_SELECTION) next.set(id, title);
    return next;
  });
  const apply = async (action: SessionAction) => {
    if (!launcher || !selection?.size || saving) return;
    setSaving(true);
    setActionError(undefined);
    try {
      await launcher.manageSessions(action, [...selection.keys()]);
      endSelection();
      onChanged();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not update sessions.");
    } finally { setSaving(false); }
  };
  const [editing, setEditing] = useState<string>();
  const [opening, setOpening] = useState<string>();
  const [failure, setFailure] = useState<string>();
  // Repli choisi par dossier. Une recherche a ses propres replis, oubliés quand elle change : ceux d'avant reviennent quand le champ se vide.
  const [folderFolds, setFolderFolds] = useState<Record<string, boolean>>({});
  const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({});
  const isFolderOpen = (group: FolderGroup) => folderOpen(group, { folds: searching ? searchFolds : folderFolds,
    searching: searching || collection !== "sessions", pastOpen });
  const changeCollection = (next: SessionCollection) => {
    if (next === collection) return;
    setCollection(next);
    setFolderFolds({});
    setSearchFolds({});
    setEditing(undefined);
    setFailure(undefined);
    setSelection(undefined);
    setConfirmDelete(false);
    setActionError(undefined);
  };
  // Une ligne masquée perd son champ : ne pas rouvrir un brouillon disparu quand elle revient.
  const editingVisible = editing && groups.some(group => isFolderOpen(group) && group.entries.some(entry => entry.id === editing));
  useEffect(() => { if (editing && !editingVisible) setEditing(undefined); }, [editing, editingVisible]);
  const search = (next: string) => { setQuery(next); setSearchFolds({}); };
  const attempt = useRef(0);
  const launch = async (id: string, target: string | { live: string }) => {
    if (!launcher) return;
    const current = ++attempt.current;
    setFailure(undefined);
    setOpening(id);
    try { await launcher.open(target); }
    catch (cause) {
      if (current === attempt.current) setFailure(cause instanceof Error ? cause.message : "Could not open session.");
    } finally {
      if (current === attempt.current) setOpening(undefined);
    }
  };
  const open = (entry: SessionEntry) => {
    setFailure(undefined);
    if (entry.kind === "current") onSelect();
    else if (entry.kind === "past") onPast?.(entry.id);
    else void launch(entry.id, { live: entry.id });
  };
  const sessionLine = (entry: SessionEntry) => {
    const status = entry.kind === "current" ? mainLabel(state, connection) : undefined;
    const on = entry.kind === "current" ? selected : entry.id === pastOpen;
    const tone = status?.tone ?? (entry.kind === "live" ? "run" : "off");
    const label = <>
      <span class="ellipsis">{opening === entry.id ? "Opening…" : entry.title}</span>
      <span class="nav-state">{status ? status.text : entry.kind === "live" ? "open" : entry.session?.startedAt ? ago(entry.session.startedAt, Date.now()) : ""}</span>
    </>;
    const checked = selection?.has(entry.id) ?? false;
    return (
      <div key={entry.id} class="nav-session" role="listitem">
        {selection ? <label class={`nav-row session nav-select-row ${checked ? "on" : ""}`}>
          <input type="checkbox" aria-label={`Select ${entry.title}`} checked={checked}
            disabled={saving || confirmDelete || (!checked && count >= MAX_SESSION_SELECTION)} onChange={() => toggleSession(entry)} />
          <span class="nav-open">{label}</span>
        </label> :
        editing === entry.id && launcher ? (
          <RenameSession entry={entry} launcher={launcher} onCancel={() => setEditing(undefined)}
            onSaved={() => { setEditing(id => id === entry.id ? undefined : id); onChanged(); }} />
        ) : <div class={`nav-row session ${on ? "on" : ""}`}>
          <span class={`dot ${tone}`} aria-hidden="true" />
          <button class="nav-open" disabled={opening === entry.id || (collection === "trashed" && entry.kind === "past")}
            title={entry.session ? `${entry.title}\n${entry.session.folder} · ${SESSION_STATUS[entry.session.status] ?? entry.session.status}` : entry.title}
            aria-current={on ? "page" : undefined} onClick={() => open(entry)}>
            {label}
          </button>
          {launcher && collection !== "trashed" && <button class="nav-edit" aria-label={`Rename ${entry.title}`} title="Rename session"
            onClick={() => setEditing(entry.id)}><Pencil /></button>}
        </div>}
      </div>
    );
  };
  const cwd = recent?.choosing ? "" : folderName(state.session?.cwd ?? "");
  const sessionsTitle = useId();
  return (
    <nav id="conversations-sidebar" class="sidebar" aria-label="Conversations" hidden={collapsed} onKeyDown={event => {
      if (!selection || saving || event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      if (confirmDelete) dismissDelete();
      else endSelection();
    }}>
      <div class="brand">Octave</div>
      {onHome ? <button class={`nav-action ${homeOpen ? "on" : ""}`} aria-current={homeOpen ? "page" : undefined} onClick={onHome}><Plus />New session</button>
        : <button class="nav-action" disabled title="Opened without the launcher. Run npm run gui again."><Plus />New session</button>}
      <div class="nav-heading">
        <h2 class="nav-title" id={sessionsTitle}>{COLLECTIONS[collection]}</h2>
        {launcher && <button ref={selectButton} type="button" class="nav-control" aria-disabled={saving || undefined}
          onClick={() => {
            if (saving) return;
            if (selection) endSelection();
            else { setEditing(undefined); setSelection(new Map()); }
          }}>{selection ? "Cancel selection" : "Select sessions"}</button>}
      </div>
      {launcher && <div class="nav-collections" role="group" aria-label="Session lists">
        {(Object.keys(COLLECTIONS) as SessionCollection[]).map(key => <button key={key} type="button" class="nav-control"
          aria-pressed={collection === key} disabled={saving} onClick={() => changeCollection(key)}>{COLLECTIONS[key]}</button>)}
      </div>}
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
      {selection && <div class="nav-bulk" aria-label="Selected session actions" role="group">
        {!confirmDelete && <>
          <span class="nav-bulk-count" role="status">{count} selected</span>
          <div class="nav-bulk-buttons">
            <button class="nav-control" type="button" disabled={!count || saving} onClick={() => void apply(collection === "sessions" ? "archive" : "restore")}>
              {collection === "sessions" ? "Archive" : "Restore"}
            </button>
            {collection !== "trashed" && <button ref={deleteButton} class="nav-control danger" type="button" disabled={!count || saving} onClick={() => setConfirmDelete(true)}>Delete</button>}
          </div>
        </>}
        {confirmDelete && <div class="nav-delete" role="group" aria-label="Confirm deletion">
          <div id={confirmation}>Move {count} {count === 1 ? "session" : "sessions"} to Trash? You can restore {count === 1 ? "it" : "them"} later.</div>
          <ul aria-label="Sessions to delete">{[...selection].map(([id, title]) => <li key={id}>{title}</li>)}</ul>
          <div class="nav-bulk-buttons">
            <button ref={cancelDelete} class="nav-control" type="button" aria-describedby={confirmation} disabled={saving} onClick={dismissDelete}>Cancel</button>
            <button class="nav-control danger" type="button" aria-describedby={confirmation} disabled={saving} onClick={() => void apply("delete")}>Move to Trash</button>
          </div>
        </div>}
        {actionError && <div class="bad-text" role="alert">{actionError}</div>}
      </div>}
      {refreshError && !homeOpen && <div class="nav-empty bad-text" role="alert">
        Could not refresh sessions. {refreshError} <button class="nav-control" type="button" onClick={onChanged}>Retry</button>
      </div>}
      <div class="nav-list">
        {groups.length === 0 && <div class="nav-empty">{searching ? "No matching sessions." : collection === "archived" ? "No archived sessions." : collection === "trashed" ? "Trash is empty." : "No sessions yet."}</div>}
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
                  {launcher && collection === "sessions" && !selection && group.path && (
                    <button class="nav-folder-new" aria-label={`New session in ${group.name}`} title={`New session in ${group.path}`}
                      disabled={opening !== undefined} onClick={() => void launch(`dossier:${group.path}`, group.path)}><Plus /></button>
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
      <button class="nav-action plain" onClick={onIntroduction}><Book />How Octave works</button>
      <button class={`nav-action plain ${settingsOpen ? "on" : ""}`} aria-current={settingsOpen ? "page" : undefined} onClick={onSettings}><Gear />Settings</button>
    </nav>
  );
}
