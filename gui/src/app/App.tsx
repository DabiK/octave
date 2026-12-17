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
import { Settings } from "../pages/settings/Settings.tsx";
import { needsConnection } from "../store/reducer.ts";
import { continuesConversation } from "../store/sessions.ts";
import { Sidebar } from "../components/layout/Sidebar.tsx";
import { Questions } from "../components/thread/Questions.tsx";
import { Thread } from "../pages/session/Thread.tsx";
import { Variables } from "../pages/session/Variables.tsx";
import { Lots } from "../pages/session/Lots.tsx";
import { Branches } from "../pages/session/Branches.tsx";
import { Home } from "../pages/Home.tsx";
import { PENDING } from "../protocol/launcher.ts";
import type { Home as HomeData, Journal, Launcher } from "../protocol/launcher.ts";
import { Past } from "../pages/Past.tsx";
import { WidgetHostContext } from "../components/thread/Widget.tsx";
import type { ThemeControl } from "../preferences/theme.ts";
import type { SidebarWidthControl } from "../preferences/sidebar-width.ts";
import { SidebarResizer } from "../components/layout/SidebarResizer.tsx";
import type { DetailWidthControl } from "../preferences/detail-width.ts";

type View = "thread" | "cells" | "variables" | "lots" | "branches";
type Page = "session" | "settings" | "onboarding" | "home" | "past";

export function App({ store, client, launcher, pending, theme, sidebar, detailWidth }: { store: Store; client: EngineClient; launcher?: Launcher; pending?: string; theme?: ThemeControl; sidebar?: SidebarWidthControl; detailWidth?: DetailWidthControl }) {
  useStore(store);
  const { state, connection } = store;
  const [view, setView] = useState<View>("thread");
  const [agentId, setAgentId] = useState("");
  const [cell, setCell] = useState<string>();
  const [page, setPage] = useState<Page>("session");
  const offered = useRef(false);
  const [home, setHome] = useState<HomeData>();
  const [homeError, setHomeError] = useState<string>();
  const readHome = () => {
    if (!launcher) return;
    setHomeError(undefined);
    launcher.home().then(setHome, cause => setHomeError(cause instanceof Error ? cause.message : "Lanceur indisponible."));
  };
  // Liste des sessions relue à l'ouverture et à chaque fin de tour : une nouvelle session apparaît sans recharger.
  useEffect(readHome, [launcher, state.session?.activity === "turn"]);
  const openHome = () => { setPage("home"); readHome(); };
  // Session passée lue dans son journal, sans moteur.
  const [past, setPast] = useState<{ id: string; journal?: Journal; error?: string }>();
  const openPast = (id: string) => {
    if (!launcher) return;
    setPast({ id }); setPage("past"); setAgentId("");
    launcher.journal(id).then(journal => setPast(now => now?.id === id ? { id, journal } : now),
      cause => setPast(now => now?.id === id ? { id, error: cause instanceof Error ? cause.message : "Journal illisible." } : now));
  };
  // Relue une fois par journal, partagée par la barre latérale (ses agents) et la vue de lecture.
  const pastState = useMemo(() => past?.journal ? replayJournal(past.journal.session.id, past.journal.session.model, past.journal.events) : undefined, [past?.journal]);
  // Session reprise : le fil des sessions qu'elle continue, au-dessus du sien, et le titre de la conversation.
  const lineage = useLineage(launcher, state.session?.resumedFrom, state.session?.id, connection.phase === "live");
  const title = (continuesConversation(state) ? lineage.title : undefined) || state.title;
  const everLive = useRef(false);
  if (connection.phase === "live") everLive.current = true;
  const live = connection.phase === "live";
  // Premier lancement : sans aucun fournisseur connecté, la page propose la connexion une fois.
  const unconnected = needsConnection(state);
  useEffect(() => { if (unconnected && !offered.current) { offered.current = true; setPage("onboarding"); } }, [unconnected]);
  useEffect(() => { document.title = title ? `${title} · Octave` : "Octave"; }, [title]);
  // Premier message saisi sur l'accueil : envoyé une fois, quand le moteur de cette page peut l'accepter.
  const sentPending = useRef(!pending?.trim());
  const ready = live && state.session?.activity === "idle" && state.settings?.available === true;
  useEffect(() => {
    if (!ready || sentPending.current || !pending) return;
    sentPending.current = true;
    void client.send(pending).then(outcome => { if (outcome.ok) try { sessionStorage.removeItem(PENDING); } catch { /* Rien à effacer. */ } });
  }, [ready]);

  // Sous-agent dont on lit la conversation : la saisie reste réservée à la session, qui lui donne ses consignes.
  const child = agentId && agentId !== "main" ? state.agents[agentId] : undefined;
  const widgetHost = { client, launcher, live, pin: (id: string, pinned: boolean) => store.pinWidget(id, pinned), draft: (text: string) => store.proposeDraft(text) };
  const openCells = (agent: string, key?: string) => { setAgentId(agent); setCell(key); setView("cells"); };
  const waiting = connection.phase === "stopped" ? "Moteur arrêté"
    : everLive.current ? undefined
    : connection.phase === "offline" ? "Moteur injoignable pour l’instant"
    : connection.phase === "replaying" ? "Relecture du journal…" : connection.phase === "connecting" ? "Connexion au moteur…" : undefined;
  const tab = (id: View, label: string) => (
    <button class={`tab ${view === id ? "on" : ""}`} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{label}</button>
  );
  if (page === "onboarding") return (
    <div class="app column">
      <Boundary name="Connexion">
        <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
      </Boundary>
      <Boundary name="Connexion aux fournisseurs">
        <Onboarding state={state} client={client} live={live} onDone={() => setPage("session")} />
      </Boundary>
    </div>
  );
  return (
    <div class="app">
      <Boundary name="Agents">
        <Sidebar state={state} connection={connection} selected={page !== "session" ? "" : (view === "cells" || view === "thread") && agentId ? agentId : "main"} settingsOpen={page === "settings"}
          homeOpen={page === "home"} recent={home} launcher={launcher} onHome={launcher ? openHome : undefined}
          pastOpen={page === "past" ? past?.id : undefined} pastState={pastState} pastSelected={page === "past" ? agentId || "main" : undefined}
          onPast={launcher ? openPast : undefined} onPastAgent={id => setAgentId(id === "main" ? "" : id)}
          onSelect={id => { setPage("session"); setAgentId(id === "main" ? "" : id); setView("thread"); }} onSettings={() => setPage("settings")} />
      </Boundary>
      {sidebar && <SidebarResizer control={sidebar} />}
      {page === "settings" && (
        <main class="main">
          <Boundary name="Connexion">
            <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
          </Boundary>
          <Boundary name="Réglages">
            <Settings state={state} client={client} live={live} theme={theme} />
          </Boundary>
        </main>
      )}
      {page === "home" && launcher && (
        <main class="main">
          <Boundary name="Accueil">
            <Home launcher={launcher} home={home} settings={state.settings} error={homeError} onRefresh={readHome} />
          </Boundary>
        </main>
      )}
      {page === "past" && launcher && past && (
        <main class="main" aria-label="Session passée">
          <Boundary name="Session passée">
            {past.journal && pastState ? <Past journal={past.journal} state={pastState} launcher={launcher} agentId={agentId || "main"} onClose={() => setPage("session")} />
              : <div class="empty"><div>{past.error ?? "Lecture du journal…"}</div>
                {past.error && <button class="btn" onClick={() => setPage("session")}>Fermer</button>}</div>}
          </Boundary>
        </main>
      )}
      <WidgetHostContext.Provider value={widgetHost}>
      <main class="main" hidden={page === "settings" || page === "home" || page === "past"}>
        <header class="topbar">
          <h1 class="title ellipsis">{child ? <><span class="muted">{title || "Nouvelle session"} › </span>{child.name}</> : title || "Nouvelle session"}</h1>
          <div class="grow" />
          <nav class="tabs" aria-label="Vues de la session">
            {tab("thread", "Fil")}
            {tab("cells", `Cellules · ${state.cellCount}`)}
            {tab("variables", "Variables")}
            {tab("lots", "Lots")}
            {tab("branches", state.branches?.length && state.session?.activity === "turn" ? `Branches · ${state.branches.length}` : "Branches")}
          </nav>
        </header>
        <Boundary name="Connexion">
          <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
        </Boundary>
        <div class="view peek-host" hidden={view !== "thread"}>
          <Boundary name="Accès rapide aux cellules">
            <CellsPeek launcher={launcher} visible={page === "session" && view === "thread"} state={state} agentId={child?.id ?? "main"} onOpenCells={openCells} />
          </Boundary>
          <Boundary name="Fil">
            <Thread state={state} live={live} waiting={waiting} agentId={child?.id ?? "main"} onOpenCells={openCells} history={lineage.history} historyNote={lineage.note} />
          </Boundary>
          {state.settings && !state.settings.available && (
            <div class="access" role="alert">
              <span class="grow-wide">{state.settings.reason ?? "Aucun accès au modèle."}</span>
              <button class="btn" onClick={() => setPage(unconnected ? "onboarding" : "settings")}>{unconnected ? "Connecter un fournisseur" : "Ouvrir les réglages"}</button>
            </div>
          )}
          <Boundary name="Questions">
            <Questions key={state.session?.id} state={state} live={live} onAnswer={client.answer} />
          </Boundary>
          {child ? (
            <div class="access neutral">
              <span class="grow-wide">Conversation de {child.name}. Il reçoit ses consignes de l’agent qui l’a lancé ; écris dans la session pour le relancer.</span>
              {state.session?.activity === "turn" && (
                <button class="btn" onClick={() => { void client.interrupt(); }}>Arrêter le tour</button>
              )}
              <button class="btn" onClick={() => setAgentId("")}>Revenir à la session</button>
              <button class="btn" onClick={() => openCells(child.id)}>Ses cellules</button>
            </div>
          ) : (
            <Boundary name="Saisie">
              <Composer state={state} connection={connection} client={client} onSteered={text => store.steered(text)} takeReturnedSteers={() => store.takeReturnedSteers()}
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
              <Variables state={state} client={client} live={live} agentId={agentId || "main"} onAgent={setAgentId} detailWidth={detailWidth} />
            </Boundary>
          </div>
        )}
        {view === "cells" && (
          <div class="view">
            <Boundary name="Cellules">
              <Cells state={state} agentId={agentId} selected={cell} onAgent={setAgentId} onSelect={setCell} />
            </Boundary>
          </div>
        )}
      </main>
      </WidgetHostContext.Provider>
    </div>
  );
}
