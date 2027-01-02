import { Btw } from "../pages/session/Btw.tsx";
import { AgentCapsule, Agents } from "../pages/session/Agents.tsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { replayJournal } from "../store/journal.ts";
import type { EngineClient } from "../protocol/client.ts";
import { useLineage, useStore } from "../hooks/index.ts";
import type { Store } from "../store/store.ts";
import { Banner } from "../components/layout/Banner.tsx";
import { Boundary } from "../components/layout/Boundary.tsx";
import { Cells } from "../pages/session/Cells.tsx";
import { WidgetsPeek } from "../components/thread/WidgetsPeek.tsx";
import { WorkflowPanel } from "../components/thread/WorkflowPanel.tsx";
import { useWorkflows } from "../store/workflows.ts";
import { Composer } from "../components/thread/Composer.tsx";
import { pendingProvider } from "../pages/onboarding/Connect.tsx";
import { Onboarding, type OnboardingStep } from "../pages/onboarding/Onboarding.tsx";
import { useRequest } from "../hooks/use-request.ts";
import { Plugins } from "../pages/Plugins.tsx";
import { Settings } from "../pages/settings/Settings.tsx";
import { Introduction } from "../pages/introduction/Introduction.tsx";
import { Tip, type TipNumber } from "../components/thread/Tip.tsx";
import { fallbackModel } from "../components/providers/models.ts";
import { needsConnection } from "../store/reducer.ts";
import { working } from "../store/state.ts";
import { usePanelTabs, type PanelTab, type PanelView } from "./panel-tabs.ts";
import { agentRows, continuesConversation, sessionCollection } from "../store/sessions.ts";
import { Folder, PanelLeft, PanelRight, Plug, Prompt } from "../components/content/icons.tsx";
import { SessionPanel } from "../components/layout/SessionPanel.tsx";
import { Sidebar } from "../components/layout/Sidebar.tsx";
import { UpdateButton } from "../components/layout/UpdateButton.tsx";
import { Questions } from "../components/thread/Questions.tsx";
import { UpdateCapsule } from "../components/thread/UpdateCapsule.tsx";
import { Thread, WakeNames } from "../pages/session/Thread.tsx";
import { Variables } from "../pages/session/Variables.tsx";
import { Lots } from "../pages/session/Lots.tsx";
import type { FileDraft } from "../store/project.ts";
import { Files } from "../pages/session/Files.tsx";
import { Branches } from "../pages/session/Branches.tsx";
import { Home } from "../pages/Home.tsx";
import type { Home as HomeData, Launcher } from "../protocol/launcher.ts";
import { useElsewhere } from "../store/elsewhere.ts";
import { Past } from "../pages/Past.tsx";
import { WidgetHostContext } from "../components/thread/Widget.tsx";
import type { ThemeControl } from "../preferences/theme.ts";
import type { SidebarWidthControl } from "../preferences/sidebar-width.ts";
import { SidebarResizer } from "../components/layout/SidebarResizer.tsx";
import type { DetailWidthControl } from "../preferences/detail-width.ts";
import type { WidgetScaleControl } from "../preferences/widget-scale.ts";
import { LogoBerth, Passage } from "../particles/Particles.tsx";
import { NotFound } from "../pages/NotFound.tsx";
import { navigate } from "./history.ts";
import { useOtherSession, usePageRoute } from "./session-route.ts";
import { useServers } from "../hooks/use-servers.ts";
import type { ServersControl } from "../hooks/use-servers.ts";
import { MoveDialog } from "../components/servers/MoveDialog.tsx";
import { PlaceChip } from "../components/servers/PlaceChip.tsx";
import type { BotPanel as Panel, Route, SessionRoute } from "./route.ts";
import { botOf, doorRoute, talkRoute, useBotDoor } from "./bot-door.ts";
import type { ComponentChildren } from "preact";
import { wakeNamesOf, type BotsStore } from "../store/bots.ts";
import type { UpdatesStore } from "../store/updates.ts";
import type { BotPanelControl } from "../preferences/bot-panel.ts";
import type { BotSummary } from "../protocol/bots.ts";
import { BotPanel } from "../pages/bot/BotPanel.tsx";
import { Door } from "../pages/bot/Door.tsx";
import { NewBot } from "../pages/bot/NewBot.tsx";
import { BotMenu, BotPanelButton, BotTitle } from "../components/bots/BotTitle.tsx";

interface Props {
  generation: number; engine: string; initialSession?: string; matched: boolean; store: Store; client: EngineClient; launcher?: Launcher;
  /** Moteur d'attente d'une app ouverte sans projet. */ waiting?: true;
  theme?: ThemeControl; sidebar?: SidebarWidthControl; detailWidth?: DetailWidthControl; widgetScale?: WidgetScaleControl;
  /** Bots persistants : un seul store pour la fenêtre, quel que soit le moteur affiché. */ bots: BotsStore; botPanel: BotPanelControl;
  /** Mises à jour de l'app de bureau : un seul store pour la fenêtre. */ updates: UpdatesStore;
}

// Le réducteur modifie l'état en place. Ne remonter vers la barre que les valeurs qu'elle lit.
function useSidebarChanges(store: Store) {
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const snapshot = () => {
      const { session, title, lastUserMessageSeq } = store.state;
      return [store.connection.phase, session?.id, session?.cwd, session?.activity, session?.resumedFrom, title, lastUserMessageSeq];
    };
    let last = snapshot();
    return store.page.subscribe(() => {
      const next = snapshot();
      if (next.some((value, i) => value !== last[i])) {
        last = next;
        redraw(version => version + 1);
      }
    });
  }, [store]);
}

const openPlugins = () => navigate({ page: "plugins" });

/** Les anciens liens restent des sélections, jamais des droits. Un lien inconnu ne doit pas ouvrir le profil par défaut. */
function PluginEntry({ route, bots, launcher, session, from, draft }: {
  route: Extract<Route, { page: "plugins" }>; bots: BotsStore; launcher?: Launcher; session?: string; from?: Route; /** Propose un message à la session d’où l’on vient. */ draft(text: string): void;
}) {
  const { state } = bots;
  const id = route.bot ?? (route.botSession && state.sessions[route.botSession]);
  const bot = state.bots.find(item => item.id === id);
  const linked = !!(route.bot || route.botSession);
  const error = !launcher ? "Open Octave with the local launcher to use plugins."
    : launcher.host ? "Plugins are unavailable in remote environments. Switch to a local session."
    : state.phase === "absent" ? "This service does not support plugins."
    : linked && !bot ? state.error ?? (state.phase === "ready" ? "This bot is not available in this profile." : undefined) : undefined;
  useLayoutEffect(() => {
    if (bot && !error) navigate({ page: "plugins", bot: bot.id }, { replace: true, automatic: true });
  }, [bot?.id, error]);
  const close = () => navigate(from ?? (bot && !error ? doorRoute(bot.id) : launcher ? { page: "home" } : { page: "root" }), { replace: true });
  if (error || (linked && !bot)) return <div class="empty">
    <p role={error ? "alert" : "status"}>{error ?? "Finding the bot…"}</p>
    <button type="button" class="btn" onClick={close}>Close plugins</button>
  </div>;
  return <Plugins key={bot?.id} bots={bots} session={linked ? undefined : session} bot={bot?.id} close={close} ask={text => { draft(text); close(); }} />;
}

export function App(props: Props) {
  const { store, client, generation, sidebar, launcher, matched, initialSession, waiting: withoutProject, bots, botPanel, updates } = props;
  useSidebarChanges(store);
  useStore(bots);
  useEffect(() => updates.follow(), [updates]);
  const { state, connection } = store;
  const route = usePageRoute(matched, state.session?.id);
  const sessionId = state.session?.id ?? initialSession;
  const door = useBotDoor(route, bots, launcher, sessionId, connection.phase), { bot, panel } = door;
  const owner = sessionId && Object.hasOwn(bots.state.sessions, sessionId) ? bots.state.sessions[sessionId] : undefined;
  const [signIn, setSignIn] = useState<{ generation: number; start: OnboardingStep }>();
  const onboarding = signIn?.generation === generation ? signIn.start : undefined;
  // La bienvenue ne se propose qu'une fois : remise à plus tard, elle ne couvre pas la session suivante, servie par un autre moteur.
  const offered = useRef(false);
  // Cette proposition ne suit pas la personne dans un autre moteur.
  const [setup, setSetup] = useState<{ generation: number; override?: string }>();
  // Repère montré dans la première session. Gardé ici : lancer cette session depuis l'accueil change de moteur.
  const [tip, setTip] = useState<TipNumber>();
  // L'introduction couvre la page ; la fermer rend celle qu'on a quittée.
  const introduction = route.page === "introduction";
  const before = useRef<Route>({ page: "root" });
  if (!introduction) before.current = route;
  const openIntroduction = () => navigate({ page: "introduction" });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const sidebarAction = sidebarCollapsed ? "Expand conversations sidebar" : "Collapse conversations sidebar";
  const [listing, setListing] = useState<{ source: Launcher; data: HomeData }>();
  // Garder la liste pendant la relecture des dossiers. Les informations du dossier et du nom
  // courants appartiennent au moteur et ne doivent jamais venir du précédent.
  const home = useMemo((): HomeData | undefined => {
    // Avant toute réponse du lanceur, la page sait par son accès qu'elle n'a pas de projet : sa session d'attente ne se montre jamais.
    if (!listing || listing.source.host !== launcher?.host) return withoutProject ? { folders: [], sessions: [], live: [], choosing: true } : undefined;
    if (listing.source === launcher) return listing.data;
    const collection = sessionCollection(listing.data, sessionId);
    const row = listing.data[collection]?.find(item => item.id === sessionId);
    // Le dossier propre à un bot n'est pas celui d'une prochaine session.
    return { ...listing.data, choosing: undefined, currentSession: sessionId, currentName: row?.name, current: owner ? undefined : state.session?.cwd || row?.folder,
      currentCollection: collection === "sessions" ? undefined : collection };
  }, [listing, launcher, sessionId, state.session?.cwd, withoutProject, owner]);
  // Ne retenir que les brouillons de fichiers non enregistrés, en mémoire dans cet onglet.
  const drafts = useRef(new Map<string, Map<string, FileDraft>>());
  const [, editsChanged] = useState(0);
  const draftKey = sessionId && `${launcher?.host || ""}/${sessionId}`;
  const fileDrafts = useMemo(() => (draftKey && drafts.current.get(draftKey)) || new class extends Map<string, FileDraft> {
    override set(path: string, value: FileDraft) {
      if (!this.size) editsChanged(n => n + 1);
      return super.set(path, value);
    }
    override delete(path: string) {
      const removed = super.delete(path);
      if (removed && !this.size) editsChanged(n => n + 1);
      return removed;
    }
  }(), [draftKey]);
  useLayoutEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (!fileDrafts.size && ![...drafts.current.values()].some(files => files.size)) return;
      event.preventDefault(); event.returnValue = true;
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [fileDrafts]);
  useLayoutEffect(() => () => {
    if (!draftKey) return;
    if (fileDrafts.size) drafts.current.set(draftKey, fileDrafts);
    else drafts.current.delete(draftKey);
  }, [draftKey]);
  const [homeError, setHomeError] = useState<string>();
  const homeRequest = useRef(0);
  const currentLauncher = useRef(launcher);
  useLayoutEffect(() => {
    currentLauncher.current = launcher;
    return () => { homeRequest.current++; };
  }, [launcher]);
  const readHome = () => {
    if (!launcher || currentLauncher.current !== launcher) return;
    setHomeError(undefined);
    const request = ++homeRequest.current;
    launcher.home().then(data => {
      if (request === homeRequest.current) setListing({ source: launcher, data });
    }, cause => {
      if (request === homeRequest.current) setHomeError(cause instanceof Error ? cause.message : "Launcher unavailable.");
    });
  };
  // Refresh on user messages without waiting for a reply, and on activity changes for launcher status.
  const turn = state.session?.activity === "turn";
  const lastUserMessageSeq = connection.phase === "live" ? state.lastUserMessageSeq : undefined;
  useEffect(() => { readHome(); }, [launcher, turn, lastUserMessageSeq]);
  useElsewhere(launcher, listing?.source === launcher ? listing?.data.changes : undefined, readHome);
  const openHome = () => { navigate({ page: "home" }); readHome(); };
  const servers = useServers(launcher, readHome, (host, id) => {
    const key = `${host}/${id}`;
    return !!(key === draftKey ? fileDrafts : drafts.current.get(key))?.size;
  });
  // Déplacée ou fermée par un déplacement, la session de la page n'a plus de moteur : la page relit son journal.
  const [gone, setGone] = useState<string>();
  // Une coupure seule n'est pas un arrêt : le lanceur doit aussi avoir constaté la disparition du moteur.
  // Un déplacement ferme le moteur avant de publier la destination. Attendre sa décision, puis relire le journal.
  const stopped = !!sessionId && !!launcher && !launcher.host && !owner && (connection.phase === "stopped" || connection.phase === "offline")
    && servers.target?.session !== sessionId && servers.move?.session !== sessionId
    && !!home && !home.live.includes(sessionId) && home.sessions.some(item => item.id === sessionId && item.status !== "active");
  useEffect(() => {
    if (!stopped) return;
    const controller = new AbortController();
    void launcher?.retain?.(controller.signal)?.catch(() => { /* Réessayer à l'envoi. */ });
    return () => controller.abort();
  }, [stopped, launcher]);
  const left = stopped || gone !== undefined && gone === sessionId && connection.phase !== "live";
  const reopen = async (id: string, host?: string, savedFolder?: string) => {
    if (host && savedFolder && launcher?.at) return launcher.at(host).open(savedFolder, { resume: id, here: true });
    const folder = home?.sessions.find(row => row.id === id)?.folder ?? state.session?.cwd;
    if (!folder || !launcher) throw new Error("Open this session again from the list.");
    await (launcher.at?.("") ?? launcher).open(folder, { resume: id });
  };
  // Sans projet, la page n'a pas de session à montrer : toute adresse qui y mène demande un dossier.
  const waiting = home?.choosing && (route.page === "root" || (route.page === "session" && route.sessionId === sessionId));
  useLayoutEffect(() => { if (waiting) navigate({ page: "home" }, { replace: true, automatic: true }); }, [waiting]);
  const openSettings = () => navigate({ page: "settings" });
  const openThread = (agent?: string, id = sessionId) => {
    if (id) navigate({ page: "session", sessionId: id, view: "thread", agentId: agent === "main" ? undefined : agent });
  };
  const returnToSession = () => openThread();
  const openBot = (id: string, next: Panel | undefined = id === bot?.id && panel ? panel : preferred(), replace = false) => {
    const target = bots.state.bots.find(item => item.id === id)?.sessionId;
    navigate(target && target === sessionId && connection.phase === "live" ? talkRoute(target, next) : doorRoute(id, next), { replace });
  };
  const preferred = (): Panel | undefined => { const view = botPanel.get(); return view && { view }; };
  // Une réponse tardive agit sur l'adresse du moment, pas sur celle du geste.
  const latest = useRef({ route, bot });
  latest.current = { route, bot };
  /** Session lancée par un bot, ou sa suite si la personne l'a reprise. Vivante, elle s'ouvre dans la page. Fermée, elle se relit. */
  const openStarted = async (id: string) => {
    const last = home?.sessions.find(row => row.lineage?.includes(id))?.id ?? id;
    try { await launcher!.open({ live: last }); } catch { openThread(undefined, last); }
  };
  const openPanel = (next: Panel | undefined, replace = false) => {
    const { route, bot } = latest.current;
    if (!bot) return;
    botPanel.set(next?.view);
    // Pendant que la conversation s'ouvre, changer de vue ne l'annule pas.
    if (route.page === "session") navigate(talkRoute(route.sessionId, next), { replace });
    else navigate(doorRoute(bot.id, next), { replace, automatic: true });
  };
  const newBot = () => navigate({ page: "new-bot" });
  // Bot de l'adresse, gardé après sa suppression : elle ramène à l'accueil, sauf si la personne est déjà partie ailleurs.
  const place = useRef<{ route: Route; bot?: string }>({ route }), here = botOf(route, bots.state.sessions).id;
  if (here || place.current.route !== route) place.current = { route, bot: here };
  const leave = (id: string) => { if (place.current.bot === id) (launcher ? openHome : returnToSession)(); };
  const botButton = useRef<HTMLButtonElement>(null), panelShown = useRef(false);
  useLayoutEffect(() => {
    if (panelShown.current && !panel && bot && document.activeElement === document.body) botButton.current?.focus({ preventScroll: true });
    panelShown.current = !!panel;
  }, [panel]);
  useEffect(() => bot ? bots.follow(bot.id) : undefined, [bots, bot?.id]);
  const known = bot && bots.state.details[bot.id], wakeNames = useMemo(() => wakeNamesOf(known), [known]);
  const botTools = bot && <BotTitle bot={bot} bots={bots.state.bots} zone={bots.state.details[bot.id]?.settings.timezone} onOpen={id => openBot(id)} onNew={newBot} />;
  const botMenu = !bot && launcher && bots.state.phase === "ready" && <BotMenu bots={bots.state.bots} onOpen={id => openBot(id)} onNew={newBot} />;
  const botOpener = bot && !panel && <BotPanelButton refer={botButton} bot={bot} onOpen={() => openPanel({ view: botPanel.last() })} />;
  const pastId = route.page === "session" && (left || route.sessionId !== sessionId) ? route.sessionId : undefined;
  const selected = route.page === "root" || (route.page === "session" && !pastId);
  const botPage = route.page === "new-bot" && launcher && bots.state.phase !== "absent" && (!route.bot || bots.state.bots.some(item => item.id === route.bot))
    // Le bot créé, puis sa conversation, remplacent le formulaire dans l'historique : revenir en arrière ne rouvre pas une création terminée.
    ? <NewBot bot={route.bot} bots={bots} launcher={launcher} store={store} client={client} defaults={home?.defaults} onCreated={id => navigate({ page: "new-bot", bot: id }, { replace: true })} onDone={(id, next) => openBot(id, next, true)} />
    : route.page === "bot" && launcher && bot ? <Door bot={bot} busy={door.busy} failure={door.failure} onOpen={door.open} onModel={() => openPanel({ view: "settings" })}
      onRemove={async () => { await bots.call({ action: "remove", bot: bot.id }); leave(bot.id); }}
      header={<header class="topbar session-bar"><div class="session-tools">{botTools}<div class="panel-actions">{botOpener}</div></div></header>} />
    : (route.page === "bot" || route.page === "new-bot") && bots.state.phase === "loading" ? <div class="empty" role="status">{bots.state.error ?? "Reading…"}</div> : undefined;
  return <div class="app">
      <div hidden={!!onboarding || introduction} class={`sidebar-frame${sidebarCollapsed ? " collapsed" : ""}`}>
        <button class="icon-btn sidebar-toggle" aria-label={sidebarAction} title={sidebarAction}
          aria-controls="conversations-sidebar" aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed(!sidebarCollapsed)}><PanelLeft /></button>
        <Boundary name="Agents">
          <Sidebar servers={servers.state?.servers} state={state} connection={connection} selected={selected} pluginsOpen={route.page === "plugins"} settingsOpen={route.page === "settings"} collapsed={sidebarCollapsed}
            homeOpen={route.page === "home"} recent={home} launcher={launcher} refreshError={homeError} onChanged={readHome} onHome={launcher ? openHome : undefined}
            pastOpen={pastId} onPast={id => openThread(undefined, id)}
            bots={launcher && bots.state} shownBot={bot?.id} creatingBot={route.page === "new-bot"} onBot={id => openBot(id)} onNewBot={newBot}
            onMove={launcher && servers.state && !servers.state.moveBlocked ? servers.choose : undefined} onSelect={returnToSession} onPlugins={openPlugins} onSettings={openSettings} onIntroduction={openIntroduction} />
        </Boundary>
        <UpdateButton updates={updates} launcher={launcher} />
      </div>
      {sidebar && !onboarding && !introduction && !sidebarCollapsed && <SidebarResizer control={sidebar} />}
      <div class={`stage${bot && panel && !onboarding ? " with-panel" : ""}`}>
      <WakeNames.Provider value={wakeNames}>
      <Workspace key={generation} fileDrafts={fileDrafts} {...props} bot={bot} owner={owner} botPage={botPage} botTools={botTools} botOpener={botOpener || botMenu} botMenu={botMenu} route={route} home={home} homeError={homeError} readHome={readHome}
        onboarding={onboarding} setOnboarding={start => setSignIn(start && { generation, start })}
        offered={offered} homeReady={!launcher || listing?.source === launcher || !!homeError} justSetUp={setup?.generation === generation ? setup : undefined} onSetUp={() => {
          // Distinguer le choix de session du défaut dès la connexion, avant tout changement de compte.
          const settings = store.state.settings;
          setSetup({ generation, override: settings?.model !== settings?.defaults.model ? settings?.model : undefined });
          setTip(1); if (launcher) openHome();
        }}
        tip={tip} setTip={setTip} onIntroduction={openIntroduction} onCloseIntroduction={() => navigate(before.current)}
        servers={servers} left={left} onHome={openHome} />
      </WakeNames.Provider>
      {/* Au-dessus du moteur affiché : un bot qui redémarre garde son panneau ouvert. */}
      {bot && panel && launcher && !onboarding && <Boundary name="Bot panel" key={bot.id}>
        <BotPanel bots={bots} summary={bot} panel={panel} launcher={launcher} store={store} client={client} defaults={home?.defaults} onGo={openPanel} onSession={openStarted}
          onTalk={() => { if (innerWidth < 1080) openPanel(undefined); requestAnimationFrame(() => document.getElementById("message")?.focus()); }}
          onClose={() => openPanel(undefined)} onRemoved={() => leave(bot.id)} />
      </Boundary>}
      </div>
      {launcher && !onboarding && <Boundary name="Move">
        <MoveDialog servers={servers} onReopen={reopen}
          onContinue={move => launcher.at!(move.host).open(move.folder, { resume: move.resume, here: true })} onTerminal={session => launcher.servers({ action: "terminal", session })}
          onDone={({ session }) => { if (connection.phase === "stopped" && sessionId) { setGone(sessionId); openThread(undefined, session); } }} />
      </Boundary>}
  </div>;
}

/** Le remplacement de cette seule sous-arborescence démonte les effets, panneaux et widgets du moteur. */
function Workspace({ engine, initialSession, store, client, launcher, bots, updates, waiting: waitingForProject, theme, detailWidth, widgetScale, route, home, homeError,
  readHome, onboarding, setOnboarding, offered, homeReady, justSetUp, onSetUp, tip, setTip, onIntroduction, onCloseIntroduction, fileDrafts, bot, owner, botPage, botTools, botOpener, botMenu, servers, left, onHome }: Props & {
  servers: ServersControl; /** La session de la page a été fermée par un déplacement. */ left: boolean; onHome(): void;
  /** Bot à qui appartient la conversation du moteur affiché, quelle que soit la page montrée. */
  owner?: string;
  /** Bot dont l'adresse montre la conversation, avec de quoi remplir l'en-tête ; `botPage` tient sa place tant qu'elle n'est pas ouverte. */
  bot?: BotSummary; botPage?: ComponentChildren; botTools?: ComponentChildren; botOpener?: ComponentChildren; /** Accès aux bots quand la barre latérale n'a pas la place. */ botMenu?: ComponentChildren;
  fileDrafts: Map<string, FileDraft>;
  route: Route; home?: HomeData; homeError?: string; readHome(): void; onboarding?: OnboardingStep; setOnboarding(start: OnboardingStep | undefined): void; offered: { current: boolean }; homeReady: boolean; justSetUp?: { override?: string }; onSetUp(): void;
  tip?: TipNumber; setTip(tip: TipNumber | undefined): void; onIntroduction(): void; onCloseIntroduction(): void;
}) {
  useStore(store.page);
  const { state, connection } = store;
  const sessionId = state.session?.id ?? initialSession;
  // Keep the install status and any failure visible when switching pages during a download.
  const closeBtw = useRequest(client);
  const discoveryRequest = useRequest(client);
  const replaceModel = useRequest(client);
  const past = useOtherSession(route, sessionId, launcher, home, homeError, left);
  // Fermé par un déplacement, le moteur n'est pas en panne : le bandeau ne dit pas de relancer Octave.
  const moving = connection.phase === "stopped" && (left || !!servers.move);
  // Chaque journal est relu une fois pour le fil et le panneau Agents.
  const pastState = useMemo(() => past?.journal ? replayJournal(past.journal.session.id, past.journal.session.model, past.journal.events) : undefined, [past?.journal]);
  const threadAgent = route.page === "session" ? (route.view === "agents" || route.view === "thread" ? route.agentId : route.threadId) : undefined;
  const source = past ? pastState : connection.phase === "live" ? state : undefined;
  const missingAgent = threadAgent && threadAgent !== "main" && source && !Object.hasOwn(source.agents, threadAgent);
  const unknown = missingAgent || past?.unknown || (route.page === "home" && !launcher) || ((route.page === "bot" || route.page === "new-bot") && !botPage);
  const page = unknown ? "unknown" : past ? "past" : route.page === "root" ? "session" : route.page;
  // Indiquer le fil présenté, pas une autorisation hors écran ni une lecture d'historique.
  const shown = page === "past" ? past?.journal?.session.id : page === "session" && !owner ? state.session?.id : undefined;
  useEffect(() => {
    if (!shown || !launcher?.viewed || launcher.host) return;
    const pending = new AbortController();
    const report = () => launcher.viewed?.(shown, pending.signal);
    report();
    window.addEventListener("focus", report);
    return () => { pending.abort(); window.removeEventListener("focus", report); };
  }, [shown, launcher]);
  // Le fil masqué garde son agent, son défilement et ses widgets pendant la consultation d'une autre page.
  const lastSession = useRef<SessionRoute | undefined>(undefined);
  if (route.page === "session" && page === "session") lastSession.current = route;
  const { view: routed = "thread", agentId = "", cell } = lastSession.current ?? {};
  // Le panneau d'un bot est tenu par App : ici, la conversation seule.
  const view: PanelView | "thread" = routed === "bot" ? "thread" : routed;
  const conversation = view === "thread" ? agentId : lastSession.current?.threadId;
  // L’agrandissement et la largeur disponible peuvent masquer le fil sans changer de route.
  // Suspendre les lectures et refaire le rendu (suivi de la fin du fil) dès qu’il redevient visible.
  const chat = useRef<HTMLDivElement>(null);
  const [chatVisible, setChatVisible] = useState(true);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setChatVisible(!!entry?.contentRect.width));
    observer.observe(chat.current!);
    return () => observer.disconnect();
  }, []);
  const panelButton = useRef<HTMLButtonElement>(null);
  const panelOpen = view !== "thread";
  const panel = usePanelTabs(lastSession.current);
  const agents = agentRows(state);
  const wasOpen = useRef(panelOpen);
  useLayoutEffect(() => {
    // La capsule peut déjà avoir placé le focus sur une communication dans le fil.
    if (wasOpen.current && !panelOpen && document.activeElement === document.body) {
      // Sans rien à montrer, le panneau de session d'un bot n'a plus de bouton : celui du bot, à sa place, reçoit le focus.
      (panelButton.current ?? chat.current?.querySelector<HTMLButtonElement>(".bot-panel-open"))?.focus({ preventScroll: true });
    }
    wasOpen.current = panelOpen;
  }, [panelOpen]);
  const openThread = (agent?: string, id = sessionId) => {
    if (id) navigate({ page: "session", sessionId: id, view: "thread", agentId: agent === "main" ? undefined : agent });
  };
  const returnToSession = () => openThread();
  const [updateTarget, setUpdateTarget] = useState<string>();
  // Session reprise : le fil des sessions qu'elle continue, au-dessus du sien, et le titre de la conversation.
  const lineage = useLineage(launcher, state.session?.resumedFrom, state.session?.id, connection.phase === "live");
  const title = home?.currentName || (continuesConversation(state) ? lineage.title : undefined) || state.title;
  const pastCollection = sessionCollection(home, past?.id);
  const pastName = past && home?.[pastCollection]?.find(session => session.id === past.id)?.name;
  const everLive = useRef(false);
  if (connection.phase === "live") everLive.current = true;
  const live = connection.phase === "live";
  const settings = state.settings, unconnected = needsConnection(state);
  // Attendre le véritable historique, pas la liste vide provisoire du moteur sans projet.
  useEffect(() => {
    if (!live || !settings || !homeReady || offered.current || launcher?.host || past || bot || owner) return;
    offered.current = true;
    if (pendingProvider(sessionId)) { setOnboarding("connect"); return; }
    try { if (sessionId && sessionStorage.getItem(`octave:later:${sessionId}`)) return; } catch { /* Stockage indisponible. */ }
    const started = state.lastUserMessageSeq || home?.sessions.some(item => item.title) || home?.archived?.length || home?.trashed?.length;
    if (!started && unconnected && !settings.defaults.onboarded && !settings.defaults.model && !homeError
        && (page === "home" || page === "session")) setOnboarding("welcome");
  }, [live, settings, homeReady, sessionId, !!past, page]);
  const pageTitle = page === "past" ? pastName || past?.journal?.session.title || pastState?.title
    : page === "plugins" ? "Plugins" : page === "settings" ? "Settings" : page === "introduction" ? "How Octave works" : page === "home" ? "New session" : page === "unknown" ? "Unknown address" : page === "new-bot" ? "New bot" : bot ? bot.name : title;
  useEffect(() => { document.title = pageTitle ? `${pageTitle} · Octave` : "Octave"; }, [pageTitle]);

  // Sous-agent dont on lit la conversation : la saisie reste réservée à la session, qui lui donne ses consignes.
  const child = conversation && conversation !== "main" && Object.hasOwn(state.agents, conversation) ? state.agents[conversation] : undefined;
  const widgetHost = useMemo(() => ({ client, launcher, live, pin: (id: string, pinned: boolean) => store.pinWidget(id, pinned), draft: (text: string) => store.proposeDraft(text), scale: widgetScale }), [client, launcher, live, store, widgetScale]);
  const panelAgent = view === "cells" || view === "variables" || view === "agents" ? agentId : conversation || "";
  const openAgents = (agentId?: string) => {
    const id = past?.id ?? sessionId;
    if (id) navigate({ page: "session", sessionId: id, view: "agents", agentId });
  };
  const openView = (next: PanelView, agent = panelAgent, cell?: number) => {
    if (next === "agents") return openAgents();
    if (sessionId) navigate({ page: "session", sessionId, view: next, threadId: conversation || undefined, agentId: agent || undefined, cell });
  };
  const openCells = (agent: string, key?: string) => openView("cells", agent, key ? state.cells[key]?.number : undefined);
  const waiting = connection.phase === "stopped" ? "Engine stopped"
    : everLive.current ? undefined
    : connection.phase === "offline" ? "Engine temporarily unavailable"
    : connection.phase === "replaying" ? "Replaying log…" : connection.phase === "connecting" ? "Connecting to engine…" : undefined;
  const introduction = route.page === "introduction";
  // Seule la conversation locale réellement affichée peut être proposée, jamais le moteur d’attente, un journal ou un bot.
  const beforePlugins = useRef<Route | undefined>(undefined);
  if (route.page !== "plugins" && !introduction) beforePlugins.current = route;
  const from = beforePlugins.current;
  const pluginSession = from?.page === "session" && from.sessionId === state.session?.id && live && !left && !owner
    && !launcher?.host && !waitingForProject && !home?.choosing && bots.state.phase === "ready" ? from.sessionId : undefined;
  const mobilePlugins = <button type="button" class="icon-btn mobile-plugins" aria-label="Plugins" title="Plugins" onClick={openPlugins}>
    <Plug /><span>Plugins</span>
  </button>;
  const inaccessible = !!state.settings && !state.settings.available && !unconnected;
  const fallback = state.settings && inaccessible ? fallbackModel(state.settings) : undefined;
  // Ce qui manque se règle souvent hors de la page, comme démarrer Ollama : y revenir relit l'accès.
  // Posé avec l'avis, pas après l'image suivante comme useEffect : un retour entre les deux serait perdu.
  useLayoutEffect(() => {
    if (!inaccessible || !live) return;
    const refresh = () => { void client.request({ type: "settings" }); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [client, inaccessible, live]);
  // Quitter les variables pendant le deuxième repère vaut « Next » : il ne parle que d'elles.
  useEffect(() => { if (tip === 2 && page === "session" && view !== "variables") setTip(3); }, [tip, page, view]);
  const endTips = () => setTip(undefined);
  const place = servers.state && sessionId && live && !owner && <PlaceChip servers={servers} source={launcher?.host || undefined} folder={state.session?.cwd} session={sessionId} title={title} onNew={onHome}
    blocked={servers.state.moveBlocked || (fileDrafts.size ? "Save your file edits first" : state.session?.activity === "turn" ? "Stop the turn first" : state.lastUserMessageSeq === undefined && !state.session?.resumedFrom ? "Send a message first" : undefined)} />;
  return (<>
    {introduction && (
      <Boundary name="Introduction">
        <Introduction key={String(route.agents)} agents={!!route.agents} connected={!unconnected} onClose={onCloseIntroduction}
          onAgents={() => navigate({ page: "introduction", agents: true })} onSession={() => navigate({ page: "introduction" })}
          onSetUp={() => { if (launcher?.host) navigate({ page: "settings", section: "providers" }); else { setOnboarding("connect"); onCloseIntroduction(); } }} />
      </Boundary>
    )}
    {onboarding && !introduction && (
      <div class="app column">
        <Boundary name="Sign in">
          {!moving && <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />}
        </Boundary>
        <Boundary name="Provider sign-in">
          <Onboarding start={onboarding} state={state} client={client} live={live}
              onLater={() => setOnboarding(undefined)} onFinish={() => { setOnboarding(undefined); onSetUp(); }} onIntroduction={onIntroduction} />
        </Boundary>
      </div>
    )}
    <div class="session-views" hidden={!!onboarding || introduction}>
      {page === "unknown" && <NotFound onReturn={returnToSession} />}
      {(page === "bot" || page === "new-bot") && <main class="main"><Boundary name="Bot">{botPage}</Boundary></main>}
      {route.page === "plugins" && <main class="main" aria-label="Plugins">
        <Boundary name="Plugins">
          <PluginEntry route={route} bots={bots} launcher={launcher} session={pluginSession} from={from} draft={text => store.proposeDraft(text)} />
        </Boundary>
      </main>}
      {route.page === "settings" && (
        <main class="main">
          <Boundary name="Sign in">
            {!moving && <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />}
          </Boundary>
          <Boundary name="Settings">
            <Settings discoveryRequest={discoveryRequest} section={route.section} state={state} client={client} live={live} theme={theme} servers={servers} launcher={launcher} updates={updates} onIntroduction={onIntroduction} />
          </Boundary>
        </main>
      )}
      {page === "home" && launcher && (
        <main class="main">
          <div class="home-bots">{mobilePlugins}{botMenu}</div>
          <Boundary name="Home">
            <Home servers={servers.state?.servers} launcher={launcher} client={client} home={home} settings={state.settings} error={homeError} onRefresh={readHome} justSetUp={justSetUp}
              onConnect={() => setOnboarding("connect")} onSandbox={() => navigate({ page: "settings", section: "sandbox" })} />
          </Boundary>
        </main>
      )}
      {page === "past" && launcher && past && (
        <main class="main" aria-label="Past session">
          <Boundary name="Past session">
            {past.journal && pastState ? <Past key={past.id} name={pastName} collection={pastCollection} journal={past.journal} state={pastState} launcher={launcher} agentId={threadAgent} agentsOpen={route.page === "session" && route.view === "agents"} terminal={servers.state?.terminal ?? false}
              onAgents={openAgents} onCloseAgents={() => openThread(undefined, past.id)} onClose={left ? onHome : returnToSession} />
              : <div class="empty"><div>{past.error ?? "Reading log…"}</div>
                {past.error && <button class="btn" onClick={left ? onHome : returnToSession}>Close</button>}</div>}
          </Boundary>
        </main>
      )}
      <WidgetHostContext.Provider value={widgetHost}>
      <main class="main" hidden={page !== "session"}>
        <Boundary name="Sign in">
          {!moving && <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />}
        </Boundary>
        <div class="session-workspace">
          <div ref={chat} class="session-chat">
            {/* Pendant un tour, le logo du fond pâlit et ralentit : rien de grand ne s'agite derrière la réponse qu'on lit. */}
            <LogoBerth role="back" id={`${sessionId}/${child?.id ?? ""}`} busy={state.session?.activity === "turn"} />
            <Passage id={`${page === "session" ? sessionId : ""}/${child?.id ?? ""}`} />
            <header class="topbar session-bar">
              <div class="session-tools">
                {bot && !child ? botTools : <h1 class="title ellipsis">{child ? <><span class="muted">{bot?.name ?? (title || "New session")} › </span>{child.name}</> : title || "New session"}</h1>}
                <UpdateCapsule key={sessionId} latest={state.latestUpdate} onShow={key => {
                  setUpdateTarget(key);
                  openThread();
                }} />
                <div class="panel-actions" hidden={panelOpen}>
                  {mobilePlugins}
                  {launcher && !bot && <button class="icon-btn panel-open" aria-label="Open files" title="Open files" onClick={() => openView("files")}><Folder /></button>}
                  {/* Un bot délègue rarement à un sous-agent : ce bouton attend que le panneau ait quelque chose à montrer. */}
                  {(!bot || agents.length > 0 || panel.tabs.length > 0) && <button ref={panelButton} class="icon-btn panel-open" aria-label="Open session panel"
                    title="Open session panel" onClick={panel.reopen}>{bot ? <Prompt size={16} /> : <PanelRight />}</button>}
                  {botOpener}
                </div>
              </div>
            </header>
            <div class="view peek-host">
              <Boundary name="Pinned widgets">
                <WidgetsPeek visible={page === "session" && chatVisible} state={state} />
              </Boundary>
              <Boundary name="Thread">
                <Thread client={client} store={store} updateTarget={view === "thread" ? updateTarget : undefined} onUpdateShown={() => setUpdateTarget(undefined)}
                  state={state} live={live} waiting={waiting} agentId={child?.id ?? "main"} onOpenCells={openCells} onOpenAgent={openAgents} history={lineage.history} historyNote={lineage.note} />
              </Boundary>
              {state.settings && !state.settings.available && (
                <div class={`access ${unconnected ? "neutral" : ""}`} role="alert">
                  {unconnected
                    ? <span class="grow-wide"><b>Connect a provider to send a message.</b> You can still browse past sessions and settings.</span>
                    : <span class="grow-wide">{replaceModel.error ?? state.settings.reason ?? "No model access."}</span>}
                  {fallback && <button class="btn" disabled={!live || replaceModel.busy || state.session?.activity === "turn"} title="For this session only"
                    onClick={() => replaceModel.run({ type: "configure", model: fallback.id })}>Use {fallback.name || fallback.id}</button>}
                  <button class="btn" onClick={() => unconnected && !launcher?.host ? setOnboarding("connect") : navigate({ page: "settings", section: "providers" })}>{unconnected ? "Connect a provider" : "Open settings"}</button>
                </div>
              )}
              <Boundary name="Questions">
                <Questions key={state.session?.id} state={state} live={live} onAnswer={client.answer} bots={launcher && !launcher.host && bots.state.phase !== "absent" ? bots : undefined} />
              </Boundary>
              {child ? (
                <div class="access neutral">
                  <span class="grow-wide">Conversation with {child.name}. This agent takes instructions from its parent. Send a message in the session to start it again.</span>
                  {state.session?.activity === "turn" && (
                    <button class="btn" onClick={() => { void client.interrupt(); }}>Stop turn</button>
                  )}
                  <button class="btn" onClick={returnToSession}>Return to session</button>
                  <button class="btn" onClick={() => openCells(child.id)}>Agent cells</button>
                </div>
              ) : (
                <Boundary name="Composer">
                  {/* Zone déjà présente quand le premier repère paraît, sans être demandé : un lecteur d'écran l'annonce. */}
                  {tip !== undefined && <p class="sr-only" role="status" aria-label="Tips">{tip === 1 && state.cellCount > 0 && "A tip about this cell is above the message field."}</p>}
                  {tip === 1 && state.cellCount > 0 && <Tip number={1} onEnd={endTips} onNext={() => { setTip(2); openView("variables", "main"); }} />}
                  {tip === 3 && <Tip number={3} onEnd={endTips} onNext={endTips} />}
                  <AgentCapsule key={sessionId} state={state} onOpen={() => openAgents()} />
                  <Composer key={sessionId} host={launcher?.host} sessionId={sessionId} onBtw={() => openView("btw")} engine={engine} bot={owner} state={state} connection={connection} client={client} onSteered={text => store.steered(text)} takeReturnedSteers={() => store.takeReturnedSteers()}
                    takeDrafts={() => store.takeDrafts()} place={place} moving={moving && servers.move && (servers.move.host || "Local")} />
                </Boundary>
              )}
            </div>
          </div>
          <LivePanel state={state} launcher={page === "session" ? launcher : undefined} turn={state.session?.activity === "turn"}
              visible={page === "session" && !onboarding && live && !state.replaying}
              view={view} files={!!launcher} agents={agents.length} agentsRunning={agents.some(working)} cells={state.cellCount}
              branches={state.session?.activity === "turn" ? state.branches?.length : undefined} btw={!!state.btw}
              tabs={panel.tabs} returnTab={panel.returnTab} onStarted={panel.started} onView={panel.select} onCloseTab={panel.close} onClose={() => openThread(conversation)}>
              {panel.tabs.includes("btw") && (
                <div class="view" hidden={view !== "btw"}>
                  <Boundary name="Side chat">
                    {state.btw ? <Btw key={state.btw.id} chat={state.btw} live={live} client={client} closeError={closeBtw.error}
                      visible={view === "btw" && page === "session"} onEnd={async () => {
                        if (state.btw && !closeBtw.busy && await closeBtw.run({ type: "btw_close", chat: state.btw.id })) panel.close("btw");
                      }} />
                      : <div class="empty">{live ? "This chat has ended. Use /btw to start another." : "Connecting…"}</div>}
                  </Boundary>
                </div>
              )}
              {view === "agents" && (
                <Boundary name="Agents">
                  <Agents store={store} state={state} live={live} agentId={agentId} onSelect={openAgents} onOpenCells={openCells} />
                </Boundary>
              )}
              {panel.tabs.includes("files") && page === "session" && (
                <div class="view" hidden={view !== "files"}>
                  <Boundary name="Files">
                    {launcher ? <Files drafts={fileDrafts} project={launcher.project} turn={state.session?.activity === "turn"} folder={home?.current ?? state.session?.cwd} />
                      : <div class="empty">Files are available when Octave runs with the launcher.</div>}
                  </Boundary>
                </div>
              )}
              {view === "branches" && (
                <div class="view">
                  <Boundary name="Branches">
                    <Branches state={state} client={client} live={live} />
                  </Boundary>
                </div>
              )}
              {view === "lots" && (
                <div class="view">
                  <Boundary name="Lots">
                    <Lots state={state} client={client} live={live} />
                  </Boundary>
                </div>
              )}
              {view === "variables" && page === "session" && (
                <div class="view">
                  {tip === 2 && <Tip number={2} onEnd={endTips} onNext={() => { setTip(3); if (!chatVisible) openThread(); }} />}
                  <Boundary name="Variables">
                    <Variables state={state} client={client} live={live} agentId={agentId || "main"} onAgent={agent => openView("variables", agent)} detailWidth={detailWidth} />
                  </Boundary>
                </div>
              )}
              {view === "cells" && (
                <div class="view">
                  <Boundary name="Cells">
                    <Cells client={live ? client : undefined} state={state} agentId={agentId} selected={cell} onAgent={openCells} onSelect={number => openView("cells", agentId, number)} />
                  </Boundary>
                </div>
              )}
          </LivePanel>
        </div>
      </main>
      </WidgetHostContext.Provider>
    </div>
  </>);
}


// Le polling du panneau ne doit pas réveiller le fil, les widgets et la barre latérale.
function LivePanel({ launcher, turn, children, state, visible, view, onStarted, ...panel }: Omit<Parameters<typeof SessionPanel>[0], "workflows" | "view"> & {
  launcher?: Launcher; turn: boolean; state: Store["state"]; visible: boolean; view: PanelView | "thread";
  onStarted(tabs: PanelTab[]): void;
}) {
  const workflows = useWorkflows(view !== "thread" || turn ? launcher : undefined, view === "workflows", turn);
  const runs = workflows.data?.runs;
  const running = runs?.some(run => run.status === "running");
  // Une activité continue n'ouvre l'onglet qu'une fois, même si on le ferme entre deux mises à jour.
  const active = useRef({ agents: false, workflows: false });
  useLayoutEffect(() => {
    if (!visible) return;
    const agents = !!panel.agentsRunning;
    const started: PanelTab[] = [];
    if (agents && !active.current.agents) started.push("agents");
    if (running && !active.current.workflows) started.push("workflows");
    if (started.length) onStarted(started);
    active.current = { agents, workflows: !!running };
  }, [visible, panel.agentsRunning, running]);
  if (view === "thread" && !panel.tabs?.length) return null;
  return <SessionPanel {...panel} hidden={view === "thread"} view={view === "thread" ? "panel" : view} workflows={launcher ? { count: runs?.length, running } : undefined}>
    {children}
    {panel.tabs?.includes("workflows") && <div class="view" hidden={view !== "workflows"}>
      <Boundary name="Workflows">
        {panel.files ? <WorkflowPanel state={state} {...workflows} /> : <div class="empty">Workflows are available when Octave runs with the launcher.</div>}
      </Boundary>
    </div>}
  </SessionPanel>;
}
