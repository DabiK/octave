import { useEffect, useState } from "preact/hooks";
import { ago, folderName, plural } from "../format.ts";
import type { Home as HomeData, Launcher, RecentSession } from "../protocol/launcher.ts";

export const SESSION_STATUS: Record<string, string> = { active: "active", finished: "terminée", error: "échouée", cancelled: "interrompue",
  stale: "arrêtée", crashed: "arrêtée", log_error: "journal illisible" };

/** Accueil : un premier message dans un dossier choisi, les dossiers et les sessions récents. Rien n'est inventé : tout vient des journaux. */
export function Home({ launcher, home, error, onRefresh, onClose }: {
  launcher: Launcher; home?: HomeData; error?: string; onRefresh(): void; onClose(): void;
}) {
  const [folder, setFolder] = useState(home?.current ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => { if (!folder && home?.current) setFolder(home.current); }, [home?.current]);
  const now = Date.now();
  const open = async (key: string, target: string, options?: { resume?: string; message?: string }) => {
    setBusy(key); setFailure(undefined);
    try { await launcher.open(target, options); }
    catch (cause) { setFailure(cause instanceof Error ? cause.message : "Lancement impossible."); setBusy(undefined); }
  };
  const resume = (session: RecentSession) => session.id === home?.currentSession ? onClose() : void open(session.id, session.folder, { resume: session.id });
  return (
    <section class="home" aria-label="Accueil">
      <h1 class="home-title">Que voulez-vous faire&nbsp;?</h1>
      <form class="home-composer" onSubmit={event => { event.preventDefault(); if (folder.trim()) void open("new", folder, { message }); }}>
        <textarea rows={3} placeholder="Premier message (facultatif)" value={message} onInput={event => setMessage(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
        <div class="home-row">
          <label class="home-folder">
            <span class="sub">Dossier</span>
            <input value={folder} spellcheck={false} placeholder="/chemin/du/projet ou ~/projet" onInput={event => setFolder(event.currentTarget.value)} list="octave-dossiers" />
          </label>
          <datalist id="octave-dossiers">{home?.folders.map(item => <option key={item.path} value={item.path} />)}</datalist>
          <button class="btn" type="submit" disabled={!folder.trim() || busy !== undefined}>{busy === "new" ? "Lancement…" : "Nouvelle session"}</button>
        </div>
        <div class="sub">Chaque session lance un moteur dans ce dossier ; son Python et ses fichiers y travaillent.</div>
        {failure && <div class="sub bad-text" role="alert">{failure}</div>}
      </form>
      {error && <div class="sub bad-text" role="alert">{error} <button class="chip" onClick={onRefresh}>Réessayer</button></div>}
      {!home && !error && <div class="sub">Lecture des sessions…</div>}
      {home && (
        <div class="home-grid">
          <div>
            <div class="nav-title">Dossiers récents</div>
            {home.folders.length === 0 && <div class="nav-empty">Aucun dossier ouvert pour l’instant.</div>}
            {home.folders.map(item => (
              <button key={item.path} class={`home-item ${folder === item.path ? "on" : ""}`} title={item.path} onClick={() => setFolder(item.path)}>
                <span class="ellipsis strong">{folderName(item.path)}</span>
                <span class="ellipsis sub">{item.path}</span>
                <span class="sub">{plural(item.sessions, "session")}{item.active ? ` · ${item.active} active${item.active > 1 ? "s" : ""}` : ""}{item.lastAt ? ` · ${ago(item.lastAt, now)}` : ""}</span>
              </button>
            ))}
          </div>
          <div>
            <div class="nav-title">Sessions récentes</div>
            {home.sessions.length === 0 && <div class="nav-empty">Aucune session dans ces dossiers.</div>}
            {home.sessions.map(session => {
              const current = session.id === home.currentSession, running = home.live.includes(session.id);
              return (
                <button key={session.id} class={`home-item ${current ? "on" : ""}`} disabled={busy !== undefined} onClick={() => resume(session)}
                  title={current ? "Session de cette page" : running ? "Ouvrir la session en cours" : "Reprendre la session"}>
                  <span class="ellipsis strong">{busy === session.id ? "Ouverture…" : session.title ?? "Session sans message"}</span>
                  <span class="sub">{folderName(session.folder)} · {ago(session.startedAt, now)} · {current ? "cette page" : running ? "ouverte" : SESSION_STATUS[session.status] ?? session.status}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
