import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { replayJournal } from "../store/journal.ts";
import type { EngineClient } from "../protocol/client.ts";
import { useLineage, useStore } from "../hooks/index.ts";
import type { Store } from "../store/store.ts";
import { Banner } from "../components/layout/Banner.tsx";
import { Boundary } from "../components/layout/Boundary.tsx";
import { Cells } from "../pages/session/Cells.tsx";
import { CellsPeek } from "../components/thread/CellsPeek.tsx";
import { Composer } from "../components/thread/Composer.tsx";
import { Onboarding } from "../pages/Onboarding.tsx";
import { useRequest } from "../hooks/use-request.ts";
import { Settings } from "../pages/settings/Settings.tsx";
import { needsConnection } from "../store/reducer.ts";
import { continuesConversation } from "../store/sessions.ts";
import { Sidebar } from "../components/layout/Sidebar.tsx";
import { Questions } from "../components/thread/Questions.tsx";
import { UpdateCapsule } from "../components/thread/UpdateCapsule.tsx";
import { Thread } from "../pages/session/Thread.tsx";
import { Variables } from "../pages/session/Variables.tsx";
import { Lots } from "../pages/session/Lots.tsx";
import { Branches } from "../pages/session/Branches.tsx";
import { Home } from "../pages/Home.tsx";
import type { Home as HomeData, Launcher } from "../protocol/launcher.ts";
import { Past } from "../pages/Past.tsx";
import { WidgetHostContext } from "../components/thread/Widget.tsx";
import type { ThemeControl } from "../preferences/theme.ts";
import type { SidebarWidthControl } from "../preferences/sidebar-width.ts";
import { SidebarResizer } from "../components/layout/SidebarResizer.tsx";
import type { DetailWidthControl } from "../preferences/detail-width.ts";
import type { WidgetScaleControl } from "../preferences/widget-scale.ts";
import { NotFound } from "../pages/NotFound.tsx";
import { navigate } from "./history.ts";
import { useOtherSession, usePageRoute } from "./session-route.ts";
import type { SessionRoute, View } from "./route.ts";

export function App({ engine, initialSession, matched, store, client, launcher, theme, sidebar, detailWidth, widgetScale }: {
  engine: string; initialSession?: string; matched: boolean; store: Store; client: EngineClient; launcher?: Launcher;
  theme?: ThemeControl; sidebar?: SidebarWidthControl; detailWidth?: DetailWidthControl; widgetScale?: WidgetScaleControl;
}) {
  useStore(store);
  const { state, connection } = store;
  const route = usePageRoute(matched, state.session?.id);
  const sessionId = state.session?.id ?? initialSession;
  const [onboarding, setOnboarding] = useState(false);
  // Keep the install status and any failure visible when switching pages during a download.
  const discoveryRequest = useRequest(client);
  const offered = useRef(false);
  const [home, setHome] = useState<HomeData>();
  const [homeError, setHomeError] = useState<string>();
  const homeRequest = useRef(0);
  const readHome = () => {
    if (!launcher) return;
    setHomeError(undefined);
    const request = ++homeRequest.current;
    launcher.home().then(data => {
      if (request === homeRequest.current) setHome(data);
    }, cause => {
      if (request === homeRequest.current) setHomeError(cause instanceof Error ? cause.message : "Launcher unavailable.");
    });
  };
  // Liste des sessions relue à l'ouverture et à chaque fin de tour : une nouvelle session apparaît sans recharger.
  useEffect(readHome, [launcher, state.session?.activity === "turn"]);
  const openHome = () => { navigate({ page: "home" }); readHome(); };
  const openSettings = () => navigate({ page: "settings" });
  const past = useOtherSession(route, sessionId, launcher, home, homeError);
  // Relue une fois par journal, partagée par la barre latérale (ses agents) et la vue de lecture.
  const pastState = useMemo(() => past?.journal ? replayJournal(past.journal.session.id, past.journal.session.model, past.journal.events) : undefined, [past?.journal]);
  const threadAgent = route.page === "session" && route.view === "thread" ? route.agentId : undefined;
  const source = past ? pastState : connection.phase === "live" ? state : undefined;
  const missingAgent = threadAgent && threadAgent !== "main" && source && !Object.hasOwn(source.agents, threadAgent);
  const unknown = missingAgent || past?.unknown || (route.page === "home" && !launcher);
  const page = unknown ? "unknown" : past ? "past" : route.page === "root" ? "session" : route.page;
  // Le fil masqué garde son agent, son défilement et ses widgets pendant la consultation d'une autre page.
  const lastSession = useRef<SessionRoute | undefined>(undefined);
  if (route.page === "session" && page === "session") lastSession.current = route;
  const { view = "thread", agentId = "", cell } = lastSession.current ?? {};
  const openThread = (agent?: string, id = sessionId) => {
    if (id) navigate({ page: "session", sessionId: id, view: "thread", agentId: agent === "main" ? undefined : agent });
  };
  const returnToSession = () => openThread();
  const [updateTarget, setUpdateTarget] = useState<string>();
  // Session reprise : le fil des sessions qu'elle continue, au-dessus du sien, et le titre de la conversation.
  const lineage = useLineage(launcher, state.session?.resumedFrom, state.session?.id, connection.phase === "live");
  const title = home?.currentName || (continuesConversation(state) ? lineage.title : undefined) || state.title;
  const pastName = past && home?.sessions.find(session => session.id === past.id)?.name;
  const everLive = useRef(false);
  if (connection.phase === "live") everLive.current = true;
  const live = connection.phase === "live";
  // Premier lancement : sans aucun fournisseur connecté, la page propose la connexion une fois.
  const unconnected = needsConnection(state);
  useEffect(() => { if (unconnected && !offered.current) { offered.current = true; setOnboarding(true); } }, [unconnected]);
  const pageTitle = page === "past" ? pastName || past?.journal?.session.title || pastState?.title
    : page === "settings" ? "Settings" : page === "home" ? "New session" : page === "unknown" ? "Unknown address" : title;
  useEffect(() => { document.title = pageTitle ? `${pageTitle} · Octave` : "Octave"; }, [pageTitle]);

  // Sous-agent dont on lit la conversation : la saisie reste réservée à la session, qui lui donne ses consignes.
  const child = agentId && agentId !== "main" && Object.hasOwn(state.agents, agentId) ? state.agents[agentId] : undefined;
  const widgetHost = { client, launcher, live, pin: (id: string, pinned: boolean) => store.pinWidget(id, pinned), draft: (text: string) => store.proposeDraft(text), scale: widgetScale };
  const openView = (view: View, agent = agentId, cell?: number) => {
    if (view === "thread") { openThread(agent); return; }
    if (sessionId) navigate({ page: "session", sessionId, view, agentId: agent || undefined, cell });
  };
  const openCells = (agent: string, key?: string) => openView("cells", agent, key ? state.cells[key]?.number : undefined);
  const waiting = connection.phase === "stopped" ? "Engine stopped"
    : everLive.current ? undefined
    : connection.phase === "offline" ? "Engine temporarily unavailable"
    : connection.phase === "replaying" ? "Replaying log…" : connection.phase === "connecting" ? "Connecting to engine…" : undefined;
  const tab = (id: View, label: string) => (
    <button class={`tab ${view === id ? "on" : ""}`} aria-current={view === id ? "page" : undefined} onClick={() => openView(id)}>{label}</button>
  );
  return (<>
    {onboarding && (
      <div class="app column">
        <Boundary name="Sign in">
          <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
        </Boundary>
        <Boundary name="Provider sign-in">
          <Onboarding discoveryRequest={discoveryRequest} state={state} client={client} live={live} onDone={() => setOnboarding(false)} />
        </Boundary>
      </div>
    )}
    <div class="app" hidden={onboarding}>
      <Boundary name="Agents">
        <Sidebar state={state} connection={connection} selected={page !== "session" ? "" : (view === "cells" || view === "thread") && agentId ? agentId : "main"} settingsOpen={page === "settings"}
          homeOpen={page === "home"} recent={home} launcher={launcher} onRenamed={readHome} onHome={launcher ? openHome : undefined}
          pastOpen={past?.id} pastState={pastState} pastSelected={past ? threadAgent || "main" : undefined}
          onPast={id => openThread(undefined, id)} onPastAgent={(session, agent) => openThread(agent, session)}
          onSelect={id => openThread(id)} onSettings={openSettings} />
      </Boundary>
      {sidebar && <SidebarResizer control={sidebar} />}
      {page === "unknown" && <NotFound onReturn={returnToSession} />}
      {route.page === "settings" && (
        <main class="main">
          <Boundary name="Sign in">
            <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
          </Boundary>
          <Boundary name="Settings">
            <Settings discoveryRequest={discoveryRequest} section={route.section} state={state} client={client} live={live} theme={theme} />
          </Boundary>
        </main>
      )}
      {page === "home" && launcher && (
        <main class="main">
          <Boundary name="Home">
            <Home launcher={launcher} home={home} settings={state.settings} error={homeError} onRefresh={readHome} />
          </Boundary>
        </main>
      )}
      {page === "past" && launcher && past && (
        <main class="main" aria-label="Past session">
          <Boundary name="Past session">
            {past.journal && pastState ? <Past name={pastName} journal={past.journal} state={pastState} launcher={launcher} agentId={threadAgent || "main"} onClose={returnToSession} />
              : <div class="empty"><div>{past.error ?? "Reading log…"}</div>
                {past.error && <button class="btn" onClick={returnToSession}>Close</button>}</div>}
          </Boundary>
        </main>
      )}
      <WidgetHostContext.Provider value={widgetHost}>
      <main class="main" hidden={page !== "session"}>
        <header class="topbar session-bar">
          <div class="session-tools">
            <h1 class="title ellipsis">{child ? <><span class="muted">{title || "New session"} › </span>{child.name}</> : title || "New session"}</h1>
            <UpdateCapsule key={sessionId} latest={state.latestUpdate} onShow={key => {
              setUpdateTarget(key);
              openThread();
            }} />
            <nav class="tabs" aria-label="Session views">
              {tab("thread", "Thread")}
              {tab("cells", `Cells · ${state.cellCount}`)}
              {tab("variables", "Variables")}
              {tab("lots", "Lots")}
              {tab("branches", state.branches?.length && state.session?.activity === "turn" ? `Branches · ${state.branches.length}` : "Branches")}
            </nav>
          </div>
        </header>
        <Boundary name="Sign in">
          <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
        </Boundary>
        <div class="view peek-host" hidden={view !== "thread"}>
          <Boundary name="Quick access to cells">
            <CellsPeek launcher={launcher} visible={page === "session" && view === "thread"} state={state} agentId={child?.id ?? "main"} onOpenCells={openCells} />
          </Boundary>
          <Boundary name="Thread">
            <Thread updateTarget={view === "thread" ? updateTarget : undefined} onUpdateShown={() => setUpdateTarget(undefined)}
              state={state} live={live} waiting={waiting} agentId={child?.id ?? "main"} onOpenCells={openCells} history={lineage.history} historyNote={lineage.note} />
          </Boundary>
          {state.settings && !state.settings.available && (
            <div class="access" role="alert">
              <span class="grow-wide">{state.settings.reason ?? "No model access."}</span>
              <button class="btn" onClick={() => unconnected ? setOnboarding(true) : openSettings()}>{unconnected ? "Connect a provider" : "Open settings"}</button>
            </div>
          )}
          <Boundary name="Questions">
            <Questions key={state.session?.id} state={state} live={live} onAnswer={client.answer} />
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
              <Composer engine={engine} state={state} connection={connection} client={client} onSteered={text => store.steered(text)} takeReturnedSteers={() => store.takeReturnedSteers()}
                takeDrafts={() => store.takeDrafts()} />
            </Boundary>
          )}
        </div>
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
            <Boundary name="Variables">
              <Variables state={state} client={client} live={live} agentId={agentId || "main"} onAgent={agent => openView("variables", agent)} detailWidth={detailWidth} />
            </Boundary>
          </div>
        )}
        {view === "cells" && (
          <div class="view">
            <Boundary name="Cells">
              <Cells state={state} agentId={agentId} selected={cell} onAgent={openCells} onSelect={number => openView("cells", agentId, number)} />
            </Boundary>
          </div>
        )}
      </main>
      </WidgetHostContext.Provider>
    </div>
  </>);
}
