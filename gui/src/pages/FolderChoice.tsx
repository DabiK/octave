import { LogoBerth } from "../particles/Particles.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { Close, Folder, Prompt, Search } from "../components/content/icons.tsx";
import { folderName, plural } from "../lib/format.ts";
import { fold } from "../store/sessions.ts";
import type { RecentFolder } from "../protocol/launcher.ts";

function RecentFolders({ folders, picking, onChoose }: { folders: RecentFolder[]; picking: boolean; onChoose(path: string): void }) {
  const [filter, setFilter] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const query = fold(filter.trim());
  const matches = folders.filter(folder => fold(folder.path).includes(query));
  const move = (event: KeyboardEvent, index: number) => {
    if (event.isComposing || picking) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      list.current?.querySelectorAll("button")[index + 1]?.focus();
    } else if (event.key === "ArrowUp" && index >= 0) {
      event.preventDefault();
      if (index === 0) search.current?.focus();
      else list.current?.querySelectorAll("button")[index - 1]?.focus();
    }
  };
  const clear = () => { setFilter(""); search.current?.focus(); };
  return (
    <div class="folder-history">
      <div class="folder-heading">
        <h2 id="dossiers-recents">Recent folders</h2>
        {(folders.length > 1 || filter) && (
          <div class="folder-filter">
            <Search />
            <input ref={search} type="search" aria-label="Filter recent folders" placeholder="Filter by name or path" value={filter}
              autocomplete="off" spellcheck={false} onInput={event => setFilter(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.isComposing && !picking && matches[0]) onChoose(matches[0].path);
                else move(event, -1);
              }} />
            {filter && <button class="icon-btn" aria-label="Clear filter" onClick={clear}><Close /></button>}
          </div>
        )}
      </div>
      <ul ref={list} class="recent-folders" aria-labelledby="dossiers-recents">
        {matches.map((folder, index) => (
          <li key={folder.path}>
            <button class="recent-folder" title={folder.path} disabled={picking} onClick={() => onChoose(folder.path)}
              onKeyDown={event => move(event, index)}>
              <Folder />
              <span class="folder-details">
                <span class="ellipsis">{folderName(folder.path) || folder.path}</span>
                <span class="sub folder-location">{folder.path}</span>
              </span>
              <span class="sub">{plural(folder.sessions, "session")}</span>
            </button>
          </li>
        ))}
      </ul>
      {!matches.length && <p class="muted" role="status">No matching folders.</p>}
    </div>
  );
}

/** Premier écran d'une app ouverte sans projet : une session travaille toujours dans un dossier. */
export function FolderChoice({ folders, picking, failure, unread, onRetry, onPick, onCancel, onChoose }: {
  folders: RecentFolder[]; /** La fenêtre du système est ouverte. */ picking: boolean; failure?: string; /** Pourquoi les dossiers récents n'ont pas pu être lus. */ unread?: string; onRetry(): void; onPick(): void; onCancel(): void; onChoose(path: string): void;
}) {
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  // Sans fenêtre du système, le chemin se saisit à la main.
  useEffect(() => { if (failure) setTyping(true); }, [failure]);
  useEffect(() => { if (typing && !picking) input.current?.focus(); }, [typing, picking]);
  return (
    <section class="onboarding folder-choice" aria-label="Home">
      <LogoBerth role="back" id="folder" />
      <div class="folder-content">
        <h1>Choose a folder</h1>
        <div class="folder-actions">
          <button class="btn primary" disabled={picking} onClick={onPick}><Folder />{picking ? "Choosing folder…" : "Browse folders…"}</button>
          {picking ? <button class="btn" onClick={onCancel}>Cancel</button>
            : <button ref={toggle} class="btn" aria-expanded={typing} onClick={() => setTyping(!typing)}><Prompt />Enter a path…</button>}
        </div>
        {typing && !picking && (
          <form class="folder-actions" onSubmit={event => { event.preventDefault(); if (path.trim()) onChoose(path.trim()); }}>
            <input ref={input} class="field mono" aria-label="Folder path" value={path} spellcheck={false} placeholder="/path/to/project or ~/project"
              onInput={event => setPath(event.currentTarget.value)}
              onKeyDown={event => { if (event.key === "Escape") { setTyping(false); toggle.current?.focus(); } }} />
            <button class="btn" type="submit" disabled={!path.trim()}>Open</button>
          </form>
        )}
        {failure && <p class="sub bad-text" role="alert">{failure}</p>}
        {unread && <div class="sub bad-text" role="alert">{unread} <button class="chip" onClick={onRetry}>Retry</button></div>}
        {folders.length > 0 && <RecentFolders folders={folders} picking={picking} onChoose={onChoose} />}
      </div>
    </section>
  );
}
