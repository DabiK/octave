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
import { missingForVm } from "./settings/Sandbox.tsx";
import { FolderChoice } from "./FolderChoice.tsx";

/** Premiers messages proposés à qui n'a encore rien demandé : nom, ce qu'on y voit, message. */
const STARTERS = [
  ["Explain this project", "What it does and where to start.",
    "Read the README and top-level files. Explain what this project does and where to start. Don’t change files or run the project."],
  ["Rank the files by size", "Find the largest files without changing them.",
    "List the files of this project by size, and keep the list in a variable. Show me the three largest."],
  ["Run the tests while it reads", "Run the test suite and review the last commit.",
    "Run the tests in the background. While they run, read the last commit and tell me what it could break."],
] as const;

// Un changement de vue démonte l'accueil. Le projet et sa saisie restent ensemble dans cet onglet.
type HomeDraft = { host: string; folder: string; message: string; model?: string; effort?: string };
const joinMessages = (first: string, next: string) => first && next ? `${first}\n${next}` : first || next;
const ordinary = (text: string) => text.split("\n").some(line => parseSlash(line)?.name === "btw") ? "" : text;
const HOME_DRAFT = "octave:home-draft";
function restoreHome(): (HomeDraft & { visible: string }) | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(HOME_DRAFT) ?? "null");
    if (typeof value?.host === "string" && typeof value.folder === "string" && typeof value.message === "string"
        && (value.model === undefined || typeof value.model === "string") && (value.effort === undefined || typeof value.effort === "string"))
      return { ...value, visible: value.message };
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
    if (draft && (visible || draft.model !== undefined || draft.effort)) sessionStorage.setItem(HOME_DRAFT, JSON.stringify({ ...draft, message: visible }));
    else sessionStorage.removeItem(HOME_DRAFT);
  } catch { /* Le brouillon reste en mémoire dans cet onglet. */ }
}

/** Le profil de la prochaine session, pas nécessairement celui du moteur actuellement affiché. */
function Access({ settings, model, onSandbox }: { settings: Settings; model: string; onSandbox(): void }) {
  const { sandbox } = settings;
  const provider = settings.providers.find(item => model.startsWith(`${item.id}/`));
  const vm = (sandbox?.override ?? sandbox?.default) === "gondolin";
  const cost = provider?.connection === "local" || provider?.method === "local" ? "Local model, no API bill."
    : provider?.connection === "oauth" || provider?.id === "opencode-go" || provider?.id === "kimi-coding" ? "Your plan’s quota applies."
    : "API usage may be billed by the provider.";
  return <div class="sub home-access" role="group" aria-label="Session access">
    {provider && <span>{provider.name} · {cost} </span>}
    Python and Bash run with your account’s permissions, beyond this folder.
    {sandbox && <> <button type="button" class="link" onClick={onSandbox}>{!vm ? "Workers: same permissions"
      : missingForVm(sandbox.checks).length ? "Workers: VM not ready" : "Workers: Gondolin VM"}</button></>}
  </div>;
}

const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);

/**
 * Accueil : une nouvelle session dans un dossier, avec un premier message facultatif, le modèle et l'effort.
 * Le dossier se choisit dans la fenêtre du système, ouverte par le lanceur, ou parmi les dossiers récents.
 * « Par défaut » n'envoie aucun choix : le moteur prend alors ses propres réglages, que le lanceur annonce.
 */
export function Home({ launcher: active, client, home: current, settings: currentSettings, error: currentError, onRefresh, justSetUp, onConnect, onSandbox, servers = [] }: {
  servers?: SavedServer[];
  launcher: Launcher; client: EngineClient; home?: HomeData; settings?: Settings; error?: string; onRefresh(): void; justSetUp?: { override?: string }; onConnect(): void; onSandbox(): void;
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
  const [selectedId, setModel] = useState(unfinished?.model);
  // Une présélection suit la connexion. Seul un choix distinct est transmis et restauré avec le brouillon.
  const launchModel = selectedId ?? (!host ? justSetUp?.override : undefined);
  const model = launchModel ?? (!host && (justSetUp || !home?.defaults && settings?.defaults.onboarded) ? settings?.defaults.model : undefined) ?? "";
  const [effort, setEffort] = useState(unfinished?.effort ?? "");
  const [menu, setMenu] = useState(false);
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState<"new" | "pick">();
  const attachments = useAttachments(!!busy, "home");
  useLayoutEffect(() => {
    const first = opening.current?.first;
    const keep = first || message || attachments.files.length || launchModel !== undefined || effort;
    saveHome(keep ? { host, folder, message, model: launchModel, effort } : undefined, first);
  }, [host, folder, message, launchModel, effort, attachments.files]);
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
  const newcomer = home !== undefined && ![...home.sessions, ...(home.archived ?? []), ...(home.trashed ?? [])].some(session => session.title);
  const first = justSetUp || (newcomer && settings?.defaults.onboarded);
  const choosing = !first && !enabled.length && !host && home?.choosing && !answered.current;
  useEffect(() => input.current?.focus(), [choosing, justSetUp]);
  useLayoutEffect(() => () => picking.current?.abort(), [launcher]);
  useEffect(() => { if (typing && !busy) path.current?.focus(); }, [typing, busy]);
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
    if (busy || picking.current || opening.current) return;
    const controller = new AbortController();
    picking.current = controller;
    setBusy("pick"); setFailure(undefined);
    try {
      const chosen = await launcher.pickFolder(controller.signal);
      if (!controller.signal.aborted && chosen?.trim()) {
        setFolder(chosen); setTyping(false);
        return chosen;
      }
      input.current?.focus();
    } catch (cause) {
      if (controller.signal.aborted) { input.current?.focus(); return; }
      // Sans fenêtre du système, le chemin se saisit à la main.
      setFailure(reason(cause, "Folder picker unavailable. Enter the path."));
      setTyping(true);
    } finally {
      if (picking.current === controller) { picking.current = undefined; setBusy(undefined); }
    }
  };
  const manual = typing || !!host || !!launcher.host;
  const action = folder.trim() ? undefined : manual ? "Enter folder path"
    : message.trim() || attachments.files.length ? "Choose folder & send" : "Choose folder & start";
  const submit = async () => {
    setMenu(false);
    if (busy || picking.current || opening.current || !attachments.canSend(message)) return;
    if (!folder.trim() && manual) {
      setTyping(true);
      path.current?.focus();
      return;
    }
    // Seul ce geste enchaîne choix et envoi. Ni le bouton du dossier ni une restauration ne passent ici.
    const target = folder.trim() || await pick();
    if (!target) return;
    const draft = opening.current = { first: message, next: "" };
    setMessage(""); setBusy("new"); setFailure(undefined);
    input.current?.focus();
    try {
      await launcher.open(target, { message, attachments: attachments.files, ...(launchModel ? { model: launchModel } : {}), ...(effort ? { effort } : {}),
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
  const selectedModel = model || defaults?.model || settings?.defaults.model || settings?.model || "";
  const needsAccess = settings && !settings.available && selectedModel === settings.model;
  return (
    <section class={`home ${newcomer ? "newcomer" : ""}`} aria-label="Home">
      <Passage id="home" />
      <div class="home-hero">
        <LogoBerth role="hero" id="home" />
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
          {first && !host && !name && !typing && !recent.length ? <>
            <button type="button" class="home-chip" disabled={!!busy} onClick={() => void pick()}><Folder />{busy === "pick" ? "Choosing folder…" : "Choose a folder"}</button>
            {busy === "pick" ? <button type="button" class="home-chip" onClick={() => picking.current?.abort()}>Cancel</button>
              : <button type="button" class="home-chip" onClick={() => setTyping(true)}>Enter a path…</button>}
          </> : <div class="home-picker" ref={picker}>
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
          </div>}
          {typing && (
            <>
              <label class="sr-only" for="accueil-chemin">Folder path</label>
              <input id="accueil-chemin" ref={path} class="home-path" disabled={!!busy} value={folder} spellcheck={false} placeholder={host ? "Existing folder on the server" : "/path/to/project or ~/project"}
                onInput={event => { setFolder(event.currentTarget.value); setFailure(undefined); }}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  if (folder.trim()) input.current?.focus();
                }} />
            </>
          )}
        </div>
        <div class={`composer home-input${attachments.dragging ? " dropping" : ""}`} {...attachments.dropZone}>
          <AttachmentList selection={attachments} />
          <label class="sr-only" for="accueil-message">First message (optional)</label>
          <textarea id="accueil-message" ref={input} onPaste={attachments.paste} rows={3} value={message} readOnly={busy === "pick"}
            aria-describedby={action ? "home-send-action" : undefined} placeholder={busy === "new" ? "Draft your next message…" : "What would you like to do?"}
            onInput={event => {
              const text = event.currentTarget.value;
              if (opening.current) opening.current.next = text;
              setMessage(text);
            }}
            onKeyDown={event => {
              if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              if (!event.repeat) void submit();
            }} />
          <div class="composer-bar">
            <AttachButton selection={attachments} />
            <div class="grow" />
            {settings ? (
              <>
                <ModelPicker id="accueil-modele" label="New session model" value={model} settings={settings} client={client} disabled={!!busy} onChange={setModel}
                  empty={defaults ? `Default · ${shortModel(defaults.model)}` : "Default model"} />
                <label class="sr-only" for="accueil-effort">New session effort</label>
                <EffortSelect id="accueil-effort" value={effort} levels={EFFORT_CHOICES} disabled={!!busy} onChange={setEffort}
                  empty={defaults ? `Default · ${effortLabel[defaults.effort] ?? defaults.effort}` : "Default effort"} />
              </>
            ) : defaults && (
              <span class="meta" title="New session defaults">{shortModel(defaults.model)} · {effortLabel[defaults.effort] ?? defaults.effort}</span>
            )}
            <button class={action ? "btn primary home-send" : "round primary"} type="submit" aria-label={action ?? "New session"}
              title={action ?? `New session in ${folder.trim()}`} disabled={!!busy || attachments.reading}
              onClick={event => { if (event.detail > 1) event.preventDefault(); }}>
              {action && <span id="home-send-action"><span class="sr-only">Enter: </span>{action}</span>}
              {(!action || !manual) && <Send />}
            </button>
          </div>
        </div>
        <div class="home-note sub" role={failure ? "alert" : "status"}>
          {failure ? <span class="bad-text">{failure}</span> : busy === "new" ? "Starting session…" : host ? `Runs on ${host}. Files you attach go to this server.`
            : typing && !folder.trim() ? "Enter a folder path, then send your message." : null}
        </div>
        {!host && settings && (needsAccess || first || newcomer) && (needsAccess ? <div role="alert" class="sub home-access">
          {settings.reason} <button type="button" class="link" onClick={onConnect}>Connect a provider</button>
        </div> : <Access settings={settings} model={selectedModel} onSandbox={onSandbox} />)}
      </form>
      {newcomer && (
        <section class="starters" aria-labelledby="accueil-pistes">
          <h2 id="accueil-pistes">Try a first task</h2>
          {STARTERS.map(([title, shows, text]) => (
            <button key={title} class="starter" aria-pressed={message === text} disabled={!!busy} onClick={() => { setMessage(text); input.current?.focus(); }}>
              <b>{title}</b> <span>{shows}</span>
            </button>
          ))}
          <p class="sub">Choosing one fills the message. You can edit it before you send.</p>
        </section>
      )}
    </section>
  );
}
