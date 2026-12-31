import { MAX_SESSION_SELECTION } from "../../../session-id.ts";
import type { SessionAction, SessionCollection } from "../../../session-id.ts";
import type { ConnectionStatus } from "../../protocol/client.ts";
import { ago, folderName } from "../../lib/format.ts";
import type { AppState } from "../../store/state.ts";
import { ArchiveBox, Book, Check, ChevronDown, ChevronRight, Close, Cloud, Gear, ListChecks, Plug, More, Pencil, Plus, Refresh, Search, Sliders, Trash } from "../content/icons.tsx";
import type { Home, Launcher } from "../../protocol/launcher.ts";
import { sidebarGroups, sidebarKey, folderOpen, SESSION_STATUS } from "../../store/sessions.ts";
import type { SidebarGroup, SidebarEntry } from "../../store/sessions.ts";
import { launchSession, manageSelection, sessionLauncher } from "../../store/session-sources.ts";
import type { SessionSelection, SessionTarget } from "../../store/session-sources.ts";
import type { SavedServer } from "../../protocol/servers.ts";
import { useSessionHomes } from "../../hooks/use-session-homes.ts";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { MoveTarget } from "../../hooks/use-servers.ts";
import { Speck } from "../../particles/Particles.tsx";
import type { BotsState } from "../../store/bots.ts";
import { BotNav } from "../bots/BotNav.tsx";
import { MenuItem, SessionMenu } from "./SessionMenu.tsx";
import type { SessionMenuItem } from "./SessionMenu.tsx";

/** État de la session de la page, accordé à « session ». */
function mainLabel(state: AppState, connection: ConnectionStatus): { text: string; tone: string } {
  if (connection.phase === "offline") return { text: "reconnecting", tone: "warn" };
  if (connection.phase === "stopped") return { text: "engine stopped", tone: "off" };
  if (connection.phase !== "live") return { text: "connecting", tone: "off" };
  const activity = state.session?.activity;
  return activity === "turn" ? { text: "running", tone: "run" } : activity === "closed" ? { text: "closed", tone: "off" } : { text: "ready", tone: "done" };
}
interface RenameDraft { host: string; id: string; key: string; value: string; saving?: boolean; error?: string }

function RenameSession({ draft, onChange, onCancel, onSave }: {
  draft: RenameDraft; onChange(value: string): void; onCancel(): void; onSave(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { value, saving, error } = draft;
  useEffect(() => { input.current?.select(); }, []);
  return (<>
    <form class="nav-rename" onSubmit={event => { event.preventDefault(); onSave(); }} onKeyDown={event => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      if (!saving) onCancel();
    }}>
      <input ref={input} aria-label="Session name" value={value} maxLength={120} disabled={saving} autoComplete="off"
        onInput={event => onChange(event.currentTarget.value)} />
      <button class="nav-edit" type="submit" disabled={!value.trim() || saving} aria-label="Save name" title="Save"><Check size={14} /></button>
      <button class="nav-edit" type="button" disabled={saving} aria-label="Cancel renaming" title="Cancel" onClick={onCancel}><Close /></button>
    </form>
    {error && <div class="nav-empty bad-text" role="alert">{error}</div>}
  </>);
}

const SORTS = { recent: "Most recent", title: "Title A–Z" } as const;
const COLLECTIONS = { sessions: "Sessions", archived: "Archived", trashed: "Trash" } as const;

export function Sidebar({ state, connection, selected, settingsOpen, pluginsOpen, collapsed, homeOpen, recent, launcher, refreshError, onChanged, onHome, onSelect, onPlugins, onSettings, onIntroduction, pastOpen, onPast, bots, shownBot, creatingBot = false, onBot, onNewBot, onMove, servers = [] }: {
  servers?: SavedServer[];
  /** Continuer une session sur un serveur. */ onMove?(target: MoveTarget): void;
  state: AppState; connection: ConnectionStatus; selected: boolean; settingsOpen: boolean; pluginsOpen: boolean; collapsed: boolean; homeOpen?: boolean; recent?: Home; launcher?: Launcher; refreshError?: string;
  onChanged(): void; onHome?(): void; onSelect(): void; onPlugins(): void; onSettings(): void; onIntroduction(): void;
  pastOpen?: string; onPast?(sessionId: string): void;
  /** Bots persistants, et celui que la page montre. */
  bots?: BotsState; shownBot?: string; creatingBot?: boolean; onBot?(bot: string): void; onNewBot?(): void;
}) {
  // Recherche dans les sessions connues du lanceur, y compris celles trop anciennes pour la liste.
  const [searchOpen, setSearchOpen] = useState(false);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const [grouped, setGrouped] = useState(true);
  const [sort, setSort] = useState<keyof typeof SORTS>("recent");
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const [collection, setCollection] = useState<SessionCollection>("sessions");
  // Changer le regroupement remonte la ligne : garder ici le brouillon et l’enregistrement en cours.
  const [editing, setEditing] = useState<RenameDraft>();
  const current = launcher?.host ?? "";
  const showPlace = servers.some(server => server.enabled) || current !== "";
  const [chosen, setChosen] = useState<string>();
  const filter = servers.length && (chosen === "" || servers.some(server => server.host === chosen)) ? chosen : undefined;
  useEffect(() => { if (filter !== chosen) setChosen(undefined); }, [filter, chosen]);
  const { homes, showCurrent, refresh } = useSessionHomes(launcher, recent, servers, filter, collapsed);
  const refreshHost = (host: string) => host === current ? onChanged() : refresh(host);
  const groups = useMemo(() => sidebarGroups(state, current, homes, { query, keep: pastOpen, editing, collection, grouped, sort, hidden: bots?.sessions,
    ...(searching || collection !== "sessions" ? { limit: Infinity } : {}) }),
    [state, state.title, state.session?.id, state.session?.cwd, state.session?.resumedFrom, state.session?.activity, current, homes, query, pastOpen, editing?.key, collection, grouped, sort, bots?.sessions]);
  const [selection, setSelection] = useState<SessionSelection>();
  const [deleting, setDeleting] = useState<SessionSelection>();
  const [menu, setMenu] = useState<{ entry?: SidebarEntry; anchor: HTMLElement; x: number; y: number }>();
  const optionsOpen = Boolean(menu && !menu.entry);
  const confirmation = useId(), menuId = useId();
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (searchOpen) searchInput.current?.focus(); }, [searchOpen]);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deleteOrigin = useRef<HTMLElement | undefined>(undefined);
  const [focusRow, setFocusRow] = useState<string>();
  const checkboxFocus = useRef<HTMLInputElement>(null);
  const count = selection?.titles.size ?? 0;
  const needsDeleteCount = deleting?.titles.size ?? 0;
  useLayoutEffect(() => {
    if (deleting) cancelDelete.current?.focus({ preventScroll: true });
    else if (deleteOrigin.current) {
      (deleteOrigin.current.isConnected ? deleteOrigin.current : deleteButton.current ?? searchInput.current ?? searchToggle.current)?.focus({ preventScroll: true });
      deleteOrigin.current = undefined;
    }
  }, [deleting]);
  useLayoutEffect(() => {
    if (!focusRow) return;
    checkboxFocus.current?.focus({ preventScroll: true });
    setFocusRow(undefined);
  }, [focusRow]);
  const endSelection = () => {
    deleteOrigin.current = undefined;
    setDeleting(undefined);
    setSelection(undefined);
    setActionError(undefined);
    (searchInput.current ?? searchToggle.current)?.focus({ preventScroll: true });
  };
  const dismissDelete = () => { setDeleting(undefined); setActionError(undefined); };
  const requestDelete = (targets: SessionSelection, origin?: HTMLElement) => {
    deleteOrigin.current = origin;
    setActionError(undefined);
    setDeleting(targets);
  };
  const toggleSession = ({ host, id, title }: SidebarEntry) => setSelection(batch => {
    if (!batch || batch.host !== host || saving || deleting) return batch;
    const titles = new Map(batch.titles);
    if (titles.has(id)) titles.delete(id);
    else if (titles.size < MAX_SESSION_SELECTION) titles.set(id, title);
    return { host, titles };
  });
  const apply = async (action: SessionAction, targets: SessionSelection | undefined = selection) => {
    if (!launcher || !targets?.titles.size || saving || !homes.some(item => item.host === targets.host && !item.error)) return;
    setSaving(true);
    setActionError(undefined);
    try {
      await manageSelection(launcher, action, targets, deleting);
      endSelection();
      refreshHost(targets.host);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not update sessions.");
    } finally { setSaving(false); }
  };
  const saveName = async (entry: SidebarEntry) => {
    const name = editing?.value.trim();
    if (!launcher || !editing || editing.key !== entry.key || !name || editing.saving) return;
    if (name === entry.title) { setEditing(undefined); return; }
    const pending = { ...editing, saving: true };
    setEditing(pending);
    try {
      await sessionLauncher(launcher, entry.host).rename(entry.id, name);
      setEditing(draft => draft === pending ? undefined : draft);
      refreshHost(entry.host);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "Could not rename session.";
      setEditing(draft => draft === pending ? { ...editing, error } : draft);
    }
  };
  const [opening, setOpening] = useState<string>();
  const [closing, setClosing] = useState<string>();
  const [failure, setFailure] = useState<string>();
  // Repli choisi par dossier. Une recherche a ses propres replis, oubliés quand elle change : ceux d'avant reviennent quand le champ se vide.
  const [folderFolds, setFolderFolds] = useState<Record<string, boolean>>({});
  const [searchFolds, setSearchFolds] = useState<Record<string, boolean>>({});
  const isFolderOpen = (group: SidebarGroup) => !grouped || folderOpen(group, { folds: searching ? searchFolds : folderFolds,
    searching: searching || collection !== "sessions", pastOpen: group.host === current ? pastOpen : undefined });
  const toggleGrouping = () => {
    if (!grouped && editing) {
      const entry = groups[0]?.entries.find(row => row.key === editing.key);
      if (entry) (searching ? setSearchFolds : setFolderFolds)(folds => ({ ...folds, [sidebarKey(entry.host, entry.folder)]: true }));
    }
    setGrouped(!grouped);
  };
  const setAllOpen = (open: boolean) => {
    const folds = Object.fromEntries(groups.map(group => [group.key, open]));
    (searching ? setSearchFolds : setFolderFolds)(current => ({ ...current, ...folds }));
  };
  const clearActions = () => {
    setEditing(undefined);
    setFailure(undefined);
    deleteOrigin.current = undefined;
    setSelection(undefined);
    setDeleting(undefined);
    setMenu(undefined);
    setActionError(undefined);
  };
  const changeCollection = (next: SessionCollection) => {
    if (next === collection) return;
    setCollection(next);
    setFolderFolds({});
    setSearchFolds({});
    clearActions();
  };
  // Un lot, un brouillon ou une confirmation ne suit jamais un changement de périmètre.
  useLayoutEffect(clearActions, [current, filter]);
  const batchHost = deleting?.host ?? selection?.host;
  const batchAvailable = batchHost === undefined || homes.some(item => item.host === batchHost && !item.error);
  useLayoutEffect(() => { if (!batchAvailable) clearActions(); }, [batchAvailable]);
  // Une ligne masquée perd son champ : ne pas rouvrir un brouillon disparu quand elle revient.
  const editingVisible = editing && groups.some(group => isFolderOpen(group) && group.entries.some(entry => entry.key === editing.key));
  useEffect(() => { if (editing && !editingVisible) setEditing(undefined); }, [editing, editingVisible]);
  const menuVisible = !menu?.entry || groups.some(group => isFolderOpen(group) && group.entries.some(entry => entry.key === menu.entry?.key && entry.kind === menu.entry?.kind));
  useEffect(() => { if (menu && (!menuVisible || collapsed)) setMenu(undefined); }, [menu, menuVisible, collapsed]);
  const search = (next: string) => { setQuery(next); setSearchFolds({}); setMenu(undefined); };
  const attempt = useRef(0);
  const launch = async (host: string, key: string, target: SessionTarget) => {
    if (!launcher) return;
    const current = ++attempt.current;
    setFailure(undefined);
    setOpening(key);
    try { await launchSession(launcher, host, target); }
    catch (cause) {
      if (current === attempt.current) setFailure(cause instanceof Error ? cause.message : "Could not open session.");
    } finally {
      if (current === attempt.current) setOpening(undefined);
    }
  };
  /** La sauvegarde peut prendre quelques secondes : la ligne le dit, et reste en place. */
  const end = async ({ host, id, key }: SidebarEntry) => {
    if (!launcher) return;
    setFailure(undefined);
    setClosing(key);
    try { await sessionLauncher(launcher, host).close(id); refreshHost(host); }
    catch (cause) { setFailure(cause instanceof Error ? cause.message : "Could not close session."); }
    finally { setClosing(current => current === key ? undefined : current); }
  };
  const open = (entry: SidebarEntry) => {
    setFailure(undefined);
    if (entry.kind === "current") onSelect();
    else if (entry.kind === "past" && entry.host === current) onPast?.(entry.id);
    else void launch(entry.host, entry.key, entry.kind === "past" ? { past: entry.id } : { live: entry.id });
  };
  const closeMenu = (returnFocus = false) => {
    if (returnFocus) menu?.anchor.focus({ preventScroll: true });
    setMenu(undefined);
  };
  const showMenu = (entry: SidebarEntry | undefined, anchor: HTMLElement, point?: { x: number; y: number }) => {
    if ((!launcher && entry) || saving || deleting || (entry && selection && selection.host !== entry.host)) return;
    const bounds = anchor.getBoundingClientRect();
    setMenu({ entry, anchor, ...(point ?? { x: bounds.left, y: bounds.bottom + 4 }) });
  };
  const menuItems = (): SessionMenuItem[] => {
    if (!menu?.entry) return [];
    const { entry, anchor } = menu;
    const targets = selection?.host === entry.host && selection.titles.has(entry.id) ? selection : { host: entry.host, titles: new Map([[entry.id, entry.title]]) };
    const plural = targets.titles.size > 1 ? " selected" : "";
    const items: SessionMenuItem[] = [];
    if (!selection && collection !== "trashed") items.push({ label: "Rename", icon: <Pencil />, run: () => { closeMenu(); setEditing({ host: entry.host, key: entry.key, id: entry.id, value: entry.title }); } });
    if (!selection) items.push({ label: "Select multiple", icon: <ListChecks />, run: () => {
      closeMenu(); setEditing(undefined); setActionError(undefined); setSelection(targets); setFocusRow(entry.key);
    } });
    // La session de cette page ne se ferme pas sous les yeux de la personne : elle en ouvre une autre d'abord.
    if (!selection && entry.kind === "live") items.push({ label: "Close session", icon: <Close />, run: () => { closeMenu(true); void end(entry); } });
    if (!selection && !current && !entry.host && onMove && collection === "sessions") items.push({ label: "Continue on a server", icon: <Cloud />, ...(entry.running ? { blocked: "Stop its turn first" } : {}),
      run: () => { closeMenu(true); onMove({ session: entry.id, title: entry.title, open: entry.kind !== "past" }); } });
    const archive = collection === "sessions";
    items.push({ label: `${archive ? "Archive" : "Restore"}${plural}`, icon: archive ? <ArchiveBox /> : <Refresh />,
      separated: items.length > 0, run: () => { closeMenu(true); void apply(archive ? "archive" : "restore", targets); } });
    if (collection !== "trashed") items.push({ label: `Delete${plural}`, icon: <Trash />, danger: true, run: () => { closeMenu(); requestDelete(targets, anchor); } });
    return items;
  };
  const listOptions = () => {
    const choose = (action: () => void) => () => { closeMenu(true); action(); };
    const visible = groups.filter(isFolderOpen).flatMap(group => group.entries);
    return <>
      {launcher && <div role="group" aria-label="Show">
        <div class="nav-menu-caption" aria-hidden="true">Show</div>
        {(Object.keys(COLLECTIONS) as SessionCollection[]).map(key => <MenuItem key={key} label={COLLECTIONS[key]}
          role="menuitemradio" checked={key === collection} run={choose(() => changeCollection(key))} />)}
      </div>}
      <div role="group" aria-label="Sort by" class={launcher ? "nav-menu-section" : undefined}>
        <div class="nav-menu-caption" aria-hidden="true">Sort by</div>
        {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map(key => <MenuItem key={key} label={SORTS[key]}
          role="menuitemradio" checked={key === sort} run={choose(() => setSort(key))} />)}
      </div>
      <MenuItem separated label="Group by folder" role="menuitemcheckbox" checked={grouped} run={choose(toggleGrouping)} />
      {grouped && groups.length > 0 && <>
        <MenuItem label="Collapse all" run={choose(() => setAllOpen(false))} />
        <MenuItem label="Expand all" run={choose(() => setAllOpen(true))} />
      </>}
      {launcher && !selection && visible.length > 0 && visible.length <= MAX_SESSION_SELECTION && visible.every(entry => entry.host === visible[0]!.host) &&
        <MenuItem separated label="Select all visible" run={choose(() => {
          setEditing(undefined);
          setActionError(undefined);
          setSelection({ host: visible[0]!.host, titles: new Map(visible.map(entry => [entry.id, entry.title])) });
          setFocusRow(visible[0]!.key);
        })} />}
    </>;
  };
  const sessionLine = (entry: SidebarEntry) => {
    const status = entry.kind === "current" ? mainLabel(state, connection) : undefined;
    const on = entry.host === current && (entry.kind === "current" ? selected : entry.id === pastOpen);
    const tone = status?.tone ?? (entry.kind === "live" ? "run" : "off");
    // Reprise par la personne, elle garde le nom de qui l'a lancée.
    const by = entry.host === current && bots && [entry.id, ...entry.session?.lineage ?? [entry.session?.resumedFrom ?? ""]].map(id => bots.started[id]).find(Boolean);
    const label = <>
      <span class="ellipsis">{opening === entry.key ? "Opening…" : closing === entry.key ? "Saving and closing…" : entry.title}</span>
      {!grouped && showPlace && <span class="nav-by" title={entry.host || "Local"}>{entry.host || "Local"}</span>}
      {by && <span class="nav-by">Started by {by}</span>}
      <span class="nav-state">{status ? status.text : entry.kind === "live" ? entry.running ? "running" : "open" : entry.session?.startedAt ? ago(entry.session.startedAt, Date.now()) : ""}</span>
    </>;
    const checked = selection?.host === entry.host && selection.titles.has(entry.id);
    const menuOpen = menu?.entry?.key === entry.key;
    const cannotOpen = opening === entry.key || closing === entry.key || (collection === "trashed" && entry.kind === "past");
    return (
      <div key={entry.key} class="nav-session" role="listitem" onContextMenu={event => {
        if (!launcher || saving || deleting || editing?.key === entry.key) return;
        const anchor = event.currentTarget.querySelector<HTMLElement>(".nav-menu-trigger")
          ?? event.currentTarget.querySelector<HTMLElement>("input[type=checkbox], .nav-open");
        if (!anchor) return;
        event.preventDefault();
        showMenu(entry, anchor, { x: event.clientX, y: event.clientY });
      }} onKeyDown={event => {
        if (event.isComposing || saving || deleting || editing?.key === entry.key
          || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
        if (!launcher || !(event.target instanceof HTMLElement)) return;
        event.preventDefault();
        showMenu(entry, event.target);
      }}>
        {selection ? <label class={`nav-row session nav-select-row ${checked ? "on" : ""}`}>
          <input ref={focusRow === entry.key ? checkboxFocus : undefined} type="checkbox" aria-label={`Select ${entry.title}`} checked={checked}
            disabled={saving || Boolean(deleting) || selection.host !== entry.host || (!checked && count >= MAX_SESSION_SELECTION)} onChange={() => toggleSession(entry)} />
          <span class="nav-open">{label}</span>
        </label> :
        editing?.key === entry.key && launcher ? (
          <RenameSession draft={editing} onChange={value => setEditing({ ...editing, value, error: undefined })}
            onCancel={() => setEditing(undefined)} onSave={() => void saveName(entry)} />
        ) : <div class={`nav-row session${on || menuOpen ? " on" : ""}`}>
          {tone === "run" && status ? <span class="dot run live" aria-hidden="true"><Speck kind="orb" /></span> : <span class={`dot ${tone}`} aria-hidden="true" />}
          <button class="nav-open" aria-disabled={cannotOpen || undefined}
            title={entry.session ? `${entry.title}\n${entry.session.folder} · ${SESSION_STATUS[entry.session.status] ?? entry.session.status}` : entry.title}
            aria-current={on ? "page" : undefined} onClick={() => { if (!cannotOpen) open(entry); }}>
            {label}
          </button>
          {launcher && <button type="button" class="nav-edit nav-menu-trigger" aria-label={`Actions for ${entry.title}`} title="Session actions"
            aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} disabled={saving || Boolean(deleting)}
            onClick={event => menuOpen ? closeMenu(true) : showMenu(entry, event.currentTarget)}><More /></button>}
        </div>}
      </div>
    );
  };
  // Le dossier d'un bot se lit dans ses réglages : souvent le sien, au nom sans intérêt.
  const cwd = recent?.choosing || Object.hasOwn(bots?.sessions ?? {}, state.session?.id ?? "") ? "" : folderName(state.session?.cwd ?? "");
  const sessionsTitle = useId();
  return (
    <nav id="conversations-sidebar" class="sidebar" aria-label="Conversations" hidden={collapsed} onKeyDown={event => {
      if ((!selection && !deleting && !menu) || saving || event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      if (menu) closeMenu(true);
      else if (deleting) dismissDelete();
      else endSelection();
    }}>
      <div class="brand">Octave</div>
      {onHome ? <button class={`nav-action ${homeOpen ? "on" : ""}`} aria-current={homeOpen ? "page" : undefined} onClick={onHome}><Plus />New session</button>
        : <button class="nav-action" disabled title="Opened without the launcher. Run npm run gui again."><Plus />New session</button>}
      {bots && onBot && onNewBot && <BotNav state={bots} shown={shownBot} creating={creatingBot} onOpen={onBot} onNew={onNewBot} />}
      <div class="nav-heading" onContextMenu={event => {
        if (saving || deleting || !optionsButton.current) return;
        event.preventDefault();
        showMenu(undefined, optionsButton.current, { x: event.clientX, y: event.clientY });
      }}>
        <h2 class="nav-title" id={sessionsTitle}>{COLLECTIONS[collection]}</h2>
        <button ref={searchToggle} type="button" class="nav-control" aria-label="Search sessions" title="Search sessions"
          aria-expanded={searchOpen} onClick={() => { if (searchOpen) search(""); setSearchOpen(!searchOpen); }}><Search /></button>
        <button ref={optionsButton} type="button" class="nav-control nav-menu-trigger" aria-label="Session list options" title="Session list options"
          aria-haspopup="menu" aria-expanded={optionsOpen} aria-controls={optionsOpen ? menuId : undefined} disabled={saving || Boolean(deleting)}
          onClick={event => optionsOpen ? closeMenu(true) : showMenu(undefined, event.currentTarget)}><Sliders /></button>
      </div>
      {servers.length > 0 && <select class="nav-control" aria-label="Filter sessions by environment" title="Filter sessions by environment"
        value={filter ?? "*"} disabled={saving || Boolean(editing?.saving)}
        onChange={event => setChosen(event.currentTarget.value === "*" ? undefined : event.currentTarget.value)}>
        <option value="*">All</option>
        <option value="">Local</option>
        {servers.map(({ host }) => <option key={host} value={host}>{host}</option>)}
      </select>}
      {searchOpen && <label class="nav-search">
        <Search />
        <input ref={searchInput} type="search" placeholder="Search" aria-label="Search sessions" value={query} spellcheck={false} autocomplete="off"
          onInput={event => search(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== "Escape" || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            if (query) search("");
            else { setSearchOpen(false); searchToggle.current?.focus(); }
          }} />
      </label>}
      {(selection || deleting) && <div class="nav-bulk" aria-label="Selected session actions" role="group">
        {selection && !deleting && <>
          <button type="button" class="nav-control" disabled={saving} onClick={endSelection}>Cancel selection</button>
          <span class="nav-bulk-count" role="status">{count} selected{showPlace && ` · ${selection.host || "Local"}`}</span>
          <div class="nav-bulk-buttons">
            <button class="nav-control" type="button" disabled={!count || saving} onClick={() => void apply(collection === "sessions" ? "archive" : "restore")}>
              {collection === "sessions" ? "Archive" : "Restore"}
            </button>
            {collection !== "trashed" && <button ref={deleteButton} class="nav-control danger" type="button" disabled={!count || saving}
              onClick={event => requestDelete(selection, event.currentTarget)}>Delete</button>}
          </div>
        </>}
        {deleting && <div class="nav-delete" role="group" aria-label="Confirm deletion">
          <div id={confirmation}>Move {needsDeleteCount} {needsDeleteCount === 1 ? "session" : "sessions"} to Trash? You can restore {needsDeleteCount === 1 ? "it" : "them"} later.</div>
          <ul aria-label="Sessions to delete">{[...deleting.titles].map(([id, title]) => <li key={id}>{title}{showPlace && ` · ${deleting.host || "Local"}`}</li>)}</ul>
          <div class="nav-bulk-buttons">
            <button ref={cancelDelete} class="nav-control" type="button" aria-describedby={confirmation} disabled={saving} onClick={dismissDelete}>Cancel</button>
            <button class="nav-control danger" type="button" aria-describedby={confirmation} disabled={saving} onClick={() => void apply("delete", deleting)}>Move to Trash</button>
          </div>
        </div>}
      </div>}
      {actionError && <div class="nav-empty bad-text" role="alert">{actionError}</div>}
      {showCurrent && refreshError && !homeOpen && <div class="nav-empty bad-text" role="alert">
        Could not refresh sessions. {refreshError} <button class="nav-control" type="button" onClick={onChanged}>Retry</button>
      </div>}
      <div class="nav-list">
        {homes.length === 0 && !collapsed && <div class="nav-empty">Enable a non-root connection in Settings → Servers to see sessions here.</div>}
        {homes.map(({ host, home, error }) => host !== current && !home && (error
          ? <div key={host} class="nav-empty bad-text" role="alert">{host || "Local"}: {error} <button class="nav-control" type="button" onClick={() => refresh(host)}>Retry</button></div>
          : <div key={host} class="nav-empty" role="status">Loading {host || "Local"}…</div>))}
        {groups.length === 0 && homes.length > 0 && homes.every(item => item.host === current || item.home) && <div class="nav-empty">{searching ? "No matching sessions." : collection === "archived" ? "No archived sessions." : collection === "trashed" ? "Trash is empty." : "No sessions yet."}</div>}
        {/* Dossiers en liste ; chaque dossier est un titre qui replie la liste de ses sessions. */}
        {!grouped && groups.length > 0 && <div class="nav-sessions" role="list" aria-label="All sessions">{groups[0]!.entries.map(sessionLine)}</div>}
        {grouped && groups.length > 0 && <div class="nav-folders" role="list" aria-labelledby={sessionsTitle}>
          {groups.map(group => {
            const unfolded = isFolderOpen(group);
            const launching = opening === `dossier:${group.key}`;
            const location = showPlace ? ` · ${group.host || "Local"}` : "";
            return (
              <div key={group.key} class="nav-group" role="listitem">
                <div class={`nav-folder ${launching ? "busy" : ""}`}>
                  <h3 class="nav-folder-heading">
                    <button class="nav-folder-name" aria-expanded={unfolded} title={`${group.path}${location}` || undefined}
                      onClick={() => (searching ? setSearchFolds : setFolderFolds)(now => ({ ...now, [group.key]: !unfolded }))}>
                      <span class="ellipsis">{launching ? `${group.name} · opening…` : group.name}</span>
                      {location && <span class="ellipsis" style={{ marginLeft: "auto", maxWidth: "55%", color: "var(--muted)" }}>{group.host || "Local"}</span>}
                      {unfolded ? <ChevronDown /> : <ChevronRight />}
                    </button>
                  </h3>
                  {launcher && collection === "sessions" && !selection && group.path && (
                    <button class="nav-folder-new" aria-label={`New session in ${group.name}${location}`} title={`New session in ${group.path}${location}`}
                      disabled={opening !== undefined} onClick={() => void launch(group.host, `dossier:${group.key}`, group.path)}><Plus /></button>
                  )}
                </div>
                {unfolded && (group.entries.length
                  ? <div class="nav-sessions" role="list" aria-label={`Sessions in ${group.name}${location}`}>{group.entries.map(entry => sessionLine(entry))}</div>
                  : <div class="nav-empty nested">No recent sessions.</div>)}
              </div>
            );
          })}
        </div>}
        {!launcher && <div class="nav-empty">Run npm run gui to see other sessions.</div>}
      </div>
      {menu && menuVisible && !collapsed && <SessionMenu key={menu.entry?.key ?? "options"} id={menuId}
        title={menu.entry ? `Actions for ${menu.entry.title}` : "Session list options"} anchor={menu.anchor} x={menu.x} y={menu.y} onClose={closeMenu}>
        {menu.entry ? menuItems().map(item => <MenuItem key={item.label} {...item} />) : listOptions()}
      </SessionMenu>}
      {failure && <div class="nav-empty bad-text" role="alert">{failure}</div>}
      <div class="grow" />
      {cwd && <div class="nav-foot" title={state.session?.cwd}>{cwd}</div>}
      <button class="nav-action plain" onClick={onIntroduction}><Book />How Octave works</button>
      <button class={`nav-action plain ${pluginsOpen ? "on" : ""}`} aria-current={pluginsOpen ? "page" : undefined} onClick={onPlugins}><Plug />Plugins</button>
      <button class={`nav-action plain ${settingsOpen ? "on" : ""}`} aria-current={settingsOpen ? "page" : undefined} onClick={onSettings}><Gear />Settings</button>
    </nav>
  );
}
