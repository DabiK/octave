import { render } from "preact";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { App } from "./app/App.tsx";
import { beginOpening, cancelOpening } from "./app/history.ts";
import { parseRoute } from "./app/route.ts";
import { workerSocket } from "./protocol/worker-socket.ts";
import type { Access } from "./protocol/access.ts";
import type { OpenSession } from "./protocol/launcher.ts";
import type { EngineClient } from "./protocol/client.ts";
import { pageAccess } from "./protocol/access.ts";
import { createEngineClient } from "./protocol/client.ts";
import { createLauncher } from "./protocol/launcher.ts";
import { createStore } from "./store/store.ts";
import { Boundary } from "./components/layout/Boundary.tsx";
import { createTheme, systemMedia } from "./preferences/theme.ts";
import { createSidebarWidth } from "./preferences/sidebar-width.ts";
import { createDetailWidth } from "./preferences/detail-width.ts";
import { createWidgetScale } from "./preferences/widget-scale.ts";

// Avant tout rendu. La feuille de style suit déjà le système avant ce script ; seul un choix contraire au système peut clignoter.
let storage: Storage | undefined;
try { storage = localStorage; } catch { /* Stockage refusé : thème du système. */ }
const theme = createTheme(document.documentElement, storage, systemMedia(globalThis));
const sidebar = createSidebarWidth(document.documentElement, storage, () => innerWidth);
const detailWidth = createDetailWidth(document.documentElement, storage);
const widgetScale = createWidgetScale(storage);

const root = document.getElementById("app")!;
const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="octave-${name}"]`)?.content;
const engine = meta("moteur") ?? new URLSearchParams(location.search).get("moteur") ?? "principal";
const key = /^#cle=([0-9a-f]{64})$/.exec(location.hash)?.[1];
if (location.hash) history.replaceState(history.state, "", location.href.split("#")[0]);

function Gate() {
  return (
    <main class="gate">
      <div class="brand">Octave</div>
      <p>This window no longer has access to the session.</p>
      <p class="muted">Restart Octave with <code>npm run gui</code> or <code>octave --gui</code>, then resume the session.</p>
    </main>
  );
}

// En revenant à une session, le lanceur peut renouveler la clé sans changer le chemin de la vue.
addEventListener("hashchange", () => { if (location.hash.startsWith("#cle=")) location.reload(); });

addEventListener("popstate", cancelOpening);

const authorize = (id: string, openingKey?: string, signal?: AbortSignal) => pageAccess(id, openingKey, storage, async body => {
  const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), cache: "no-store", signal });
  return response.ok ? response.json() : undefined;
});

let current: EngineClient | undefined;
let generation = 0;
function prepare(id: string, granted: Access, session?: string) {
  // La relecture hors écran peut valider la bascule dès la fin du lot reçu.
  const store = createStore(flush => {
    if (current === client) requestAnimationFrame(flush);
    else queueMicrotask(flush);
  });
  const client = createEngineClient({
    url: granted.url, token: granted.token,
    createSocket: session ? url => workerSocket(session, url) : undefined,
    onFrame: frame => store.receive(frame), onStatus: status => store.setConnection(status), onReset: () => store.reset(),
  });
  const launcher = granted.launcher ? createLauncher(granted.launcher, switchSession, beginOpening) : undefined;
  return { engine: id, store, client, launcher, waiting: granted.waiting };
}

function show(next: ReturnType<typeof prepare>, initialSession?: string, matched = true) {
  const previous = current;
  current = next.client;
  render(<Boundary name="Octave">
    <App {...next} generation={++generation} initialSession={initialSession} matched={matched}
      theme={theme} sidebar={sidebar} detailWidth={detailWidth} widgetScale={widgetScale} />
  </Boundary>, root);
  previous?.close();
}

// Préparer le prochain fil hors écran. Aucun événement n'atteint l'ancien store.
// Une navigation concurrente ou une connexion en échec laisse la page utilisable.
const switchSession: OpenSession = async (link, replace, id, signal, remember) => {
  const target = new URL(link);
  const route = parseRoute(target.pathname, target.search);
  const openingKey = /^#cle=([0-9a-f]{64})$/.exec(target.hash)?.[1];
  if (!openingKey) throw new Error("Invalid session link.");
  if (route.page !== "session") {
    // Compatibilité avec un moteur ancien dont le lanceur ignore encore le journal.
    remember();
    if (replace) location.replace(link); else location.assign(link);
    return;
  }
  const granted = await authorize(id, openingKey, signal);
  if (signal.aborted) return;
  if (!granted?.launcher) throw new Error("Could not access the session.");
  const next = prepare(id, granted, route.sessionId);
  try {
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timeout);
        stop();
        signal.removeEventListener("abort", done);
        resolve();
      };
      const stop = next.store.subscribe(() => {
        const phase = next.client.status.phase;
        if (phase === "live" || phase === "offline" || phase === "stopped") done();
      });
      const timeout = setTimeout(done, 15_000);
      signal.addEventListener("abort", done, { once: true });
      next.client.start();
    });
    if (signal.aborted) return;
    if (next.client.status.phase !== "live" || next.store.state.session?.id !== route.sessionId) {
      throw new Error("Could not connect to the requested session. Try again.");
    }
    const address = target.pathname + target.search;
    if (replace) history.replaceState(history.state, "", address);
    else history.pushState(null, "", address);
    remember();
    show(next, route.sessionId);
  } finally {
    if (current !== next.client) next.client.close();
  }
};

const granted = await authorize(engine, key);
if (!granted) render(<Gate />, root);
else {
  const initial = prepare(engine, granted);
  show(initial, meta("session") || undefined, meta("correspondance") === "vivante");
  initial.client.start();
}
