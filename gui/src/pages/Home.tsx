import { useEffect, useRef, useState } from "preact/hooks";
import { folderName, plural } from "../lib/format.ts";
import type { Settings } from "../protocol/frames.ts";
import type { Home as HomeData, Launcher } from "../protocol/launcher.ts";
import { EFFORT_CHOICES, EffortSelect, ModelSelect, effortLabel } from "../components/providers/Providers.tsx";
import { ChevronDown, Folder, Prompt, Send } from "../components/content/icons.tsx";


const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);

/**
 * Accueil : une nouvelle session dans un dossier, avec un premier message facultatif, le modèle et l'effort.
 * Le dossier se choisit dans la fenêtre du système, ouverte par le lanceur, ou parmi les dossiers récents.
 * « Par défaut » n'envoie aucun choix : le moteur prend alors ses propres réglages, que le lanceur annonce.
 */
export function Home({ launcher, home, settings, error, onRefresh }: {
  launcher: Launcher; home?: HomeData; settings?: Settings; error?: string; onRefresh(): void;
}) {
  const [folder, setFolder] = useState(home?.current ?? "");
  const [message, setMessage] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [menu, setMenu] = useState(false);
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState<"new" | "pick">();
  const [failure, setFailure] = useState<string>();
  const picker = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const path = useRef<HTMLInputElement>(null);
  // Demande de fenêtre en cours : l'abandonner ferme la fenêtre, y compris quand on quitte l'accueil.
  const picking = useRef<AbortController | undefined>(undefined);
  useEffect(() => { if (!folder && home?.current) setFolder(home.current); }, [home?.current]);
  useEffect(() => { input.current?.focus(); return () => picking.current?.abort(); }, []);
  useEffect(() => { if (typing) path.current?.focus(); }, [typing]);
  // Le menu se ferme sur Échap ou sur un clic ailleurs.
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => { if (!picker.current?.contains(event.target as Node)) setMenu(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [menu]);

  const reason = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback;
  const pick = async () => {
    setMenu(false);
    if (busy) return;
    const controller = new AbortController();
    picking.current = controller;
    setBusy("pick"); setFailure(undefined);
    try {
      const chosen = await launcher.pickFolder(controller.signal);
      if (chosen) { setFolder(chosen); setTyping(false); }
    } catch (cause) {
      if (controller.signal.aborted) return;
      // Sans fenêtre du système, le chemin se saisit à la main.
      setFailure(reason(cause, "Folder picker unavailable. Enter the path."));
      setTyping(true);
    } finally {
      if (picking.current === controller) { picking.current = undefined; setBusy(undefined); }
    }
  };
  const submit = async () => {
    setMenu(false);
    if (!folder.trim() || busy) return;
    setBusy("new"); setFailure(undefined);
    try { await launcher.open(folder.trim(), { message, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }); }
    catch (cause) { setFailure(reason(cause, "Could not start session.")); }
    finally { setBusy(undefined); }
  };

  const defaults = home?.defaults;
  const recent = home?.folders ?? [];
  const name = folder.trim() ? folderName(folder.trim()) : "";
  return (
    <section class="home" aria-label="Home">
      <div class="home-hero">
        <span class="home-mark"><Prompt /></span>
        <h1 class="home-title">
          {name ? <>What would you like to create in <span class="home-name" title={folder}>{name}</span>?</> : <>What would you like to create?</>}
        </h1>
        {error && <div class="sub bad-text" role="alert">{error} <button class="chip" onClick={onRefresh}>Retry</button></div>}
      </div>
      <form class="home-box" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div class="home-strip">
          <div class="home-picker" ref={picker}>
            <button type="button" class="home-chip" aria-haspopup="menu" aria-expanded={menu} aria-label={name ? `Folder: ${name}` : "Choose a folder"}
              title={folder ? `${folder}\nEach session starts an engine in this folder. Its Python kernel and files use this folder.` : "Choose session folder"}
              disabled={busy !== undefined} onClick={() => setMenu(open => !open)}>
              <Folder /><span class="ellipsis">{busy === "pick" ? "Choosing folder…" : name || "Choose a folder"}</span><ChevronDown />
            </button>
            {busy === "pick" && <button type="button" class="home-chip" onClick={() => picking.current?.abort()}>Cancel</button>}
            {menu && (
              <div class="home-menu" role="menu" aria-label="Session folder">
                <button type="button" role="menuitem" class="home-menu-item" onClick={() => void pick()}>
                  <span class="strong">Choose a folder…</span><span class="sub">Open the system folder picker</span>
                </button>
                <button type="button" role="menuitem" class="home-menu-item" onClick={() => { setMenu(false); setTyping(true); }}>
                  <span class="strong">Enter a path…</span>
                </button>
                {recent.length > 0 && <div class="home-menu-title">Recent folders</div>}
                {recent.map(item => (
                  <button type="button" key={item.path} role="menuitemradio" aria-checked={folder === item.path} title={item.path}
                    class={`home-menu-item ${folder === item.path ? "on" : ""}`} onClick={() => { setFolder(item.path); setMenu(false); setTyping(false); }}>
                    <span class="home-menu-line">
                      <span class="ellipsis strong">{folderName(item.path)}</span>
                      <span class="sub">{plural(item.sessions, "session")}{item.active ? ` · ${item.active} active` : ""}</span>
                    </span>
                    <span class="ellipsis sub">{item.path}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {typing && (
            <>
              <label class="sr-only" for="accueil-chemin">Folder path</label>
              <input id="accueil-chemin" ref={path} class="home-path" value={folder} spellcheck={false} placeholder="/path/to/project or ~/project"
                onInput={event => setFolder(event.currentTarget.value)} />
            </>
          )}
        </div>
        <div class="composer home-input">
          <label class="sr-only" for="accueil-message">First message (optional)</label>
          <textarea id="accueil-message" ref={input} rows={3} value={message} placeholder="What would you like to do?"
            onInput={event => setMessage(event.currentTarget.value)}
            onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); void submit(); } }} />
          <div class="composer-bar">
            <div class="grow" />
            {settings ? (
              <>
                <label class="sr-only" for="accueil-modele">New session model</label>
                <ModelSelect id="accueil-modele" value={model} settings={settings} disabled={busy === "new"} onChange={setModel}
                  empty={defaults ? `Default · ${shortModel(defaults.model)}` : "Default model"} />
                <label class="sr-only" for="accueil-effort">New session effort</label>
                <EffortSelect id="accueil-effort" value={effort} levels={EFFORT_CHOICES} disabled={busy === "new"} onChange={setEffort}
                  empty={defaults ? `Default · ${effortLabel[defaults.effort] ?? defaults.effort}` : "Default effort"} />
              </>
            ) : defaults && (
              <span class="meta" title="New session defaults">{shortModel(defaults.model)} · {effortLabel[defaults.effort] ?? defaults.effort}</span>
            )}
            <button class="round primary" type="submit" aria-label="New session" title={folder.trim() ? `New session in ${folder.trim()}` : "Choose a folder first"}
              disabled={!folder.trim() || busy !== undefined}><Send /></button>
          </div>
        </div>
        <div class="home-note sub" role={failure ? "alert" : "status"}>
          {failure ? <span class="bad-text">{failure}</span> : busy === "new" ? "Starting session…" : null}
        </div>
      </form>
    </section>
  );
}
