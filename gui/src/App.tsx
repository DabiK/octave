import { useEffect, useRef, useState } from "preact/hooks";
import type { EngineClient } from "./protocol/client.ts";
import { useStore } from "./hooks.ts";
import type { Store } from "./store/store.ts";
import { Banner } from "./views/Banner.tsx";
import { Boundary } from "./views/Boundary.tsx";
import { Cells } from "./views/Cells.tsx";
import { Composer } from "./views/Composer.tsx";
import { Sidebar } from "./views/Sidebar.tsx";
import { Thread } from "./views/Thread.tsx";

type View = "thread" | "cells";

export function App({ store, client }: { store: Store; client: EngineClient }) {
  useStore(store);
  const { state, connection } = store;
  const [view, setView] = useState<View>("thread");
  const [agentId, setAgentId] = useState("");
  const [cell, setCell] = useState<string>();
  const everLive = useRef(false);
  if (connection.phase === "live") everLive.current = true;
  const live = connection.phase === "live";
  useEffect(() => { document.title = state.title ? `${state.title} · Octave` : "Octave"; }, [state.title]);

  const openCells = (agent: string, key?: string) => { setAgentId(agent); setCell(key); setView("cells"); };
  const waiting = connection.phase === "stopped" ? "Moteur arrêté"
    : everLive.current ? undefined
    : connection.phase === "offline" ? "Moteur injoignable pour l’instant"
    : connection.phase === "replaying" ? "Relecture du journal…" : connection.phase === "connecting" ? "Connexion au moteur…" : undefined;
  const tab = (id: View, label: string) => (
    <button class={`tab ${view === id ? "on" : ""}`} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>{label}</button>
  );
  return (
    <div class="app">
      <Boundary name="Agents">
        <Sidebar state={state} connection={connection} selected={view === "cells" && agentId ? agentId : "main"}
          onSelect={id => { if (id === "main") setView("thread"); else openCells(id); }} />
      </Boundary>
      <main class="main">
        <header class="topbar">
          <h1 class="title ellipsis">{state.title || "Nouvelle session"}</h1>
          <div class="grow" />
          <nav class="tabs" aria-label="Vues de la session">
            {tab("thread", "Fil")}
            {tab("cells", `Cellules · ${state.cellCount}`)}
            <button class="tab" disabled title="Variables Python : à venir">Variables<span class="soon">à venir</span></button>
            <button class="tab" disabled title="Lots partagés : à venir">Lots<span class="soon">à venir</span></button>
          </nav>
        </header>
        <Boundary name="Connexion">
          <Banner connection={connection} everLive={everLive.current} onRetry={() => client.retryNow()} />
        </Boundary>
        <div class="view" hidden={view !== "thread"}>
          <Boundary name="Fil">
            <Thread state={state} live={live} waiting={waiting} onAnswer={(question, text) => client.answer(question, text)} onOpenCells={openCells} />
          </Boundary>
          <Boundary name="Saisie">
            <Composer state={state} connection={connection} client={client} />
          </Boundary>
        </div>
        {view === "cells" && (
          <div class="view">
            <Boundary name="Cellules">
              <Cells state={state} agentId={agentId} selected={cell} onAgent={setAgentId} onSelect={setCell} />
            </Boundary>
          </div>
        )}
      </main>
    </div>
  );
}
