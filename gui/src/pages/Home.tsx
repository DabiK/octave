import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { folderName, plural } from "../lib/format.ts";
import type { EngineClient } from "../protocol/client.ts";
import type { Settings } from "../protocol/frames.ts";
import type { Home as HomeData, Launcher } from "../protocol/launcher.ts";
import { ModelPicker } from "../components/providers/ModelPicker.tsx";
import { EFFORT_CHOICES, EffortSelect, effortLabel } from "../components/providers/Providers.tsx";
import { LogoBerth, Passage } from "../particles/Particles.tsx";
import { ChevronDown, Folder, Send } from "../components/content/icons.tsx";
import { AttachButton, AttachmentList, useAttachments } from "../components/thread/Attachments.tsx";
import type { SavedServer } from "../protocol/servers.ts";
import { parseSlash } from "../lib/commands.ts";
import { keepDraft } from "../hooks/index.ts";
import { FolderChoice } from "./FolderChoice.tsx";

/** Premiers messages proposés à qui n'a encore rien demandé : nom, ce qu'on y voit, message. */
const STARTERS = [
  ["Rank the files by size", "Shows the session. The list stays in Python for your next question.",
    "List the files of this project by size, and keep the list in a variable. Show me the three largest."],
  ["Run the tests while it reads", "Shows parallel work. The tests run in the background of the same session.",
    "Run the tests in the background. While they run, read the last commit and tell me what it could break."],
  ["Send two workers", "Shows delegation. Each worker has its own Python and uses your quota too.",
    "Start two workers: one reads the tests, the other reads the code they cover. Compare what they find."],
] as const;

// Un changement de vue démonte l'accueil. Le projet et sa saisie restent ensemble dans cet onglet.
type HomeDraft = { host: string; folder: string; message: string };
const joinMessages = (first: string, next: string) => first && next ? `${first}\n${next}` : first || next;
const ordinary = (text: string) => text.split("\n").some(line => parseSlash(line)?.name === "btw") ? "" : text;
const HOME_DRAFT = "octave:home-draft";
function restoreHome(): (HomeDraft & { visible: string }) | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(HOME_DRAFT) ?? "null");
    if (typeof value?.host === "string" && typeof value.folder === "string" && typeof value.message === "string") return { ...value, visible: value.message };
  } catch { /* Stockage indisponible ou brouillon illisible. */ }
}
let unfinished = restoreHome();
function saveHome(draft?: HomeDraft, first = "") {
  // La restauration après échec réaffiche les deux textes ensemble : garder leur séparation pour le stockage.
  const message = joinMessages(first, draft?.message ?? "");
  const visible = unfinished?.message === message ? unfinished.visible
    : joinMessages(unfinished?.message === first ? unfinished.visible : ordinary(first), ordinary(draft?.message ?? ""));
  unfinished = draft && { ...draft, message, visible };
  // Changer d'environnement dans l'historique recharge la page. Ni fichiers ni apartés dans le stockage.
  try {
    if (draft && visible) sessionStorage.setItem(HOME_DRAFT, JSON.stringify({ ...draft, message: visible }));
    else sessionStorage.removeItem(HOME_DRAFT);
  } catch { /* Le brouillon reste en mémoire dans cet onglet. */ }
}

const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);

/**
 * Accueil : une nouvelle session dans un dossier, avec un premier message facultatif, le modèle et l'effort.
 * Le dossier se choisit dans la fenêtre du système, ouverte par le lanceur, ou parmi les dossiers récents.
 * « Par défaut » n'envoie aucun choix : le moteur prend alors ses propres réglages, que le lanceur annonce.
 */
export function Home({ launcher: active, client, home: current, settings: currentSettings, error: currentError, onRefresh, justSetUp, servers = [] }: {
  servers?: SavedServer[];
  launcher: Launcher; client: EngineClient; home?: HomeData; settings?: Settings; error?: string; onRefresh(): void; justSetUp: boolean;
}) {
  const enabled = servers.filter(server => server.enabled && !server.root);
  const [host, choose] = useState(unfinished?.host ?? "");
  const launcher = active.at?.(host) ?? active;
  const [other, setOther] = useState<{ source: Launcher; data?: HomeData; error?: string }>();
  const [refresh, retry] = useState(0);
  useEffect(() => {
    if (active === launcher) return;
    let alive = true;
    launcher.home().then(data => { if (alive) setOther({ source: launcher, data }); }, cause => {
      if (alive) setOther({ source: launcher, error: cause instanceof Error ? cause.message : "Could not read folders." });
    });
    return () => { alive = false; };
  }, [active, launcher, refresh]);
  const selected = other?.source === launcher ? other : undefined;
  const home = active === launcher ? current : selected?.data;
  const settings = active === launcher ? currentSettings : undefined;
  const error = active === launcher ? currentError : selected?.error;
  const [folder, setFolder] = useState(unfinished?.folder ?? home?.current ?? "");
  const [message, setMessage] = useState(unfinished?.message ?? "");
  const opening = useRef<{ first: string; next: string } | undefined>(undefined);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [menu, setMenu] = useState(false);
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState<"new" | "pick">();
  const attachments = useAttachments(busy === "new", "home");
  useLayoutEffect(() => {
    const first = opening.current?.first;
    saveHome(first || message || attachments.files.length ? { host, folder, message } : undefined, first);
  }, [host, folder, message, attachments.files]);
  const [failure, setFailure] = useState<string>();
  const picker = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const path = useRef<HTMLInputElement>(null);
  const answered = useRef(false);
  // Demande de fenêtre en cours : l'abandonner ferme la fenêtre, y compris quand on quitte l'accueil.
  const picking = useRef<AbortController | undefined>(undefined);
  useEffect(() => { if (!host && !folder && home?.current) setFolder(home.current); }, [host, home?.current]);
  // Une fois un dossier choisi, vider son chemin pour en saisir un autre ne ramène pas à la question.
  if (folder) answered.current = true;
  const choosing = !enabled.length && !host && home?.choosing && !answered.current;
  useEffect(() => input.current?.focus(), [choosing]);
  useEffect(() => () => picking.current?.abort(), []);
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
    if (!folder.trim() || busy || opening.current || !attachments.canSend(message)) return;
    const draft = opening.current = { first: message, next: "" };
    setMessage(""); setBusy("new"); setFailure(undefined);
    input.current?.focus();
    try {
      await launcher.open(folder.trim(), { message, attachments: attachments.files, ...(model ? { model } : {}), ...(effort ? { effort } : {}),
        onOpened(sessionId) {
          if (!sessionId && draft.next) throw new Error("This launcher cannot transfer your draft. Your text is still here.");
          keepDraft(sessionId, draft.next, launcher.host);
          opening.current = undefined;
          saveHome();
          attachments.replace([]);
        },
      });
    } catch (cause) {
      // Même un lien d'ancien lanceur peut encore échouer au moment de réserver le premier message.
      opening.current = draft;
      setFailure(reason(cause, "Could not start session."));
    } finally {
      // Une navigation peut annuler l'ouverture sans erreur, y compris sans démonter la page.
      if (opening.current) setMessage(joinMessages(draft.first, draft.next));
      opening.current = undefined;
      setBusy(undefined);
    }
  };

  if (choosing) return <FolderChoice folders={home.folders} picking={busy === "pick"} failure={failure} unread={error} onRetry={onRefresh} onPick={() => void pick()}
    onCancel={() => picking.current?.abort()} onChoose={path => { setFolder(path); setFailure(undefined); setTyping(false); }} />;

  const defaults = home?.defaults;
  const recent = home?.folders ?? [];
  const name = folder.trim() ? folderName(folder.trim()) : "";
  // Une session sans titre n'a reçu aucun message : tant qu'il n'y en a pas d'autre, montrer par où commencer.
  const newcomer = home !== undefined && ![...home.sessions, ...(home.archived ?? []), ...(home.trashed ?? [])].some(session => session.title);
  return (
    <section class={`home ${newcomer ? "newcomer" : ""}`} aria-label="Home">
      <Passage id="home" />
      <div class="home-hero">
        <LogoBerth role="hero" id="home" />
        {newcomer && justSetUp && <p class="sub">You’re connected. Last step: a folder and a first message.</p>}
        <h1 class="home-title">
          {name ? <>What would you like to create in <span class="home-name" title={folder}>{name}</span>?</> : <>What would you like to create?</>}
        </h1>
        {error && <div class="sub bad-text" role="alert">{error} <button class="chip" onClick={active === launcher ? onRefresh : () => retry(value => value + 1)}>Retry</button></div>}
      </div>
      <form class="home-box" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div class="home-strip">
          {(enabled.length > 0 || host) && <select class="home-chip environment-choice" aria-label="New session environment" value={host} disabled={!!busy}
            onChange={event => {
              const next = event.currentTarget.value;
              choose(next); setFolder(""); setModel(""); setEffort(""); setMenu(false); setTyping(!!next); setFailure(undefined);
            }}>
            <option value="">Local</option>
            {enabled.map(item => <option key={item.host} value={item.host}>{item.host}</option>)}
          </select>}
          <div class="home-picker" ref={picker}>
            <button type="button" class="home-chip" aria-haspopup="menu" aria-expanded={menu} aria-label={name ? `Folder: ${name}` : "Choose a folder"}
              title={folder ? `${folder}\nEach session starts an engine in this folder. Its Python kernel and files use this folder.` : "Choose session folder"}
              disabled={busy !== undefined} onClick={() => setMenu(open => !open)}>
              <Folder /><span class="ellipsis">{busy === "pick" ? "Choosing folder…" : name || "Choose a folder"}</span><ChevronDown />
            </button>
            {busy === "pick" && <button type="button" class="home-chip" onClick={() => picking.current?.abort()}>Cancel</button>}
            {menu && (
              <div class="home-menu" role="menu" aria-label="Session folder">
                {!host && <button type="button" role="menuitem" class="home-menu-item" onClick={() => void pick()}>
                  <span class="strong">Choose a folder…</span><span class="sub">Open the system folder picker</span>
                </button>}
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
              <input id="accueil-chemin" ref={path} class="home-path" disabled={busy === "new"} value={folder} spellcheck={false} placeholder={host ? "Existing folder on the server" : "/path/to/project or ~/project"}
                onInput={event => setFolder(event.currentTarget.value)} />
            </>
          )}
        </div>
        <div class={`composer home-input${attachments.dragging ? " dropping" : ""}`} {...attachments.dropZone}>
          <AttachmentList selection={attachments} />
          <label class="sr-only" for="accueil-message">First message (optional)</label>
          <textarea id="accueil-message" ref={input} onPaste={attachments.paste} rows={3} value={message} placeholder={busy === "new" ? "Draft your next message…" : "What would you like to do?"}
            onInput={event => {
              const text = event.currentTarget.value;
              if (opening.current) opening.current.next = text;
              setMessage(text);
            }}
            onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); void submit(); } }} />
          <div class="composer-bar">
            <AttachButton selection={attachments} />
            <div class="grow" />
            {settings ? (
              <>
                <ModelPicker id="accueil-modele" label="New session model" value={model} settings={settings} client={client} disabled={busy === "new"} onChange={setModel}
                  empty={defaults ? `Default · ${shortModel(defaults.model)}` : "Default model"} />
                <label class="sr-only" for="accueil-effort">New session effort</label>
                <EffortSelect id="accueil-effort" value={effort} levels={EFFORT_CHOICES} disabled={busy === "new"} onChange={setEffort}
                  empty={defaults ? `Default · ${effortLabel[defaults.effort] ?? defaults.effort}` : "Default effort"} />
              </>
            ) : defaults && (
              <span class="meta" title="New session defaults">{shortModel(defaults.model)} · {effortLabel[defaults.effort] ?? defaults.effort}</span>
            )}
            <button class="round primary" type="submit" aria-label="New session" title={folder.trim() ? `New session in ${folder.trim()}` : "Choose a folder first"}
              disabled={!folder.trim() || busy !== undefined || attachments.reading}><Send /></button>
          </div>
        </div>
        <div class="home-note sub" role={failure ? "alert" : "status"}>
          {failure ? <span class="bad-text">{failure}</span> : busy === "new" ? "Starting session…" : host ? `Runs on ${host}. Files you attach go to this server.` : null}
        </div>
      </form>
      {newcomer && (
        <section class="starters" aria-labelledby="accueil-pistes">
          <h2 id="accueil-pistes">Three ways to see what it does</h2>
          {STARTERS.map(([title, shows, text]) => (
            <button key={title} class="starter" aria-pressed={message === text} disabled={busy === "new"} onClick={() => { setMessage(text); input.current?.focus(); }}>
              <b>{title}</b> <span>{shows}</span>
            </button>
          ))}
          <p class="sub">Choosing one fills the message. You can edit it before you send.</p>
        </section>
      )}
    </section>
  );
}
