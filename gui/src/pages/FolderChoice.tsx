import { useEffect, useRef, useState } from "preact/hooks";
import { Folder } from "../components/content/icons.tsx";
import { folderName, plural } from "../lib/format.ts";
import type { RecentFolder } from "../protocol/launcher.ts";

/** Premier écran d'une app ouverte sans projet : une session travaille toujours dans un dossier. */
export function FolderChoice({ folders, picking, failure, unread, onRetry, onPick, onCancel, onChoose }: {
  folders: RecentFolder[]; /** La fenêtre du système est ouverte. */ picking: boolean; failure?: string; /** Pourquoi les dossiers récents n'ont pas pu être lus. */ unread?: string; onRetry(): void; onPick(): void; onCancel(): void; onChoose(path: string): void;
}) {
  const [typing, setTyping] = useState(false);
  const [path, setPath] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // Sans fenêtre du système, le chemin se saisit à la main.
  const shown = typing || failure !== undefined;
  useEffect(() => { if (shown) input.current?.focus(); }, [shown]);
  return (
    <section class="onboarding folder-choice" aria-label="Home">
      <div class="wizard">
        <div class="wizard-pane">
          <div class="wizard-body">
            <div>
              <h1 class="wizard-title">Choose a folder to work in</h1>
              <p class="wizard-lead">Octave was opened without a project. Each session works inside one folder, and you can switch at any time.</p>
            </div>
            <div class="folder-actions">
              <button class="btn primary large" disabled={picking} onClick={onPick}>{picking ? "Choosing folder…" : "Choose a folder…"}</button>
              {picking ? <button class="btn large" onClick={onCancel}>Cancel</button>
                : <button class="btn large" aria-expanded={shown} onClick={() => setTyping(!typing)}>Enter a path…</button>}
            </div>
            {shown && (
              <form class="folder-actions" onSubmit={event => { event.preventDefault(); if (path.trim()) onChoose(path.trim()); }}>
                <label class="sr-only" for="dossier-chemin">Folder path</label>
                <input id="dossier-chemin" ref={input} class="field" value={path} spellcheck={false} placeholder="/path/to/project or ~/project" onInput={event => setPath(event.currentTarget.value)} />
                <button class="btn" type="submit" disabled={!path.trim()}>Open</button>
              </form>
            )}
            {failure && <p class="sub bad-text" role="alert">{failure}</p>}
            {unread && <div class="sub bad-text" role="alert">{unread} <button class="chip" onClick={onRetry}>Retry</button></div>}
            {folders.length > 0 && (
              <div>
                <h2 id="dossiers-recents">Recent folders</h2>
                <ul class="recent-folders" aria-labelledby="dossiers-recents">
                  {folders.map(folder => (
                    <li key={folder.path}><button class="recent-folder" title={folder.path} onClick={() => onChoose(folder.path)}>
                      <Folder /><span class="grow-wide"><span>{folderName(folder.path)}</span><span class="mono ellipsis">{folder.path}</span></span>
                      <span class="sub">{plural(folder.sessions, "session")}</span>
                    </button></li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
        <section class="wizard-aside" aria-labelledby="dossier-role">
          <h2 id="dossier-role">What the folder is for</h2>
          <ul class="facts">
            <li><h3>Python starts there</h3><p>The session, its files and its Bash commands use this folder.</p></li>
            <li><h3>The agent reads its instructions</h3><p>If the project has an <code>AGENTS.md</code> or skills, the agent finds them.</p></li>
            <li><h3>It is not a wall</h3><p>Python and Bash run with your account’s permissions. Use Octave on projects you trust, or run workers in a VM.</p></li>
          </ul>
        </section>
      </div>
    </section>
  );
}
