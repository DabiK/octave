import { render } from "preact";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import "./pages/bot/bots.css";
import { App } from "./app/App.tsx";
import { beginOpening, cancelOpening, navigate } from "./app/history.ts";
import { formatRoute, parseRoute } from "./app/route.ts";
import { doorRoute, talkRoute } from "./app/bot-door.ts";
import { workerSocket } from "./protocol/worker-socket.ts";
import type { Access } from "./protocol/access.ts";
import type { OpenSession } from "./protocol/launcher.ts";
import type { EngineClient } from "./protocol/client.ts";
import { pageAccess } from "./protocol/access.ts";
import { createEngineClient } from "./protocol/client.ts";
import { createLauncher } from "./protocol/launcher.ts";
import { createStore } from "./store/store.ts";
import { createBotsStore } from "./store/bots.ts";
import { showFresh } from "./lib/notify.ts";
import { createBotPanel } from "./preferences/bot-panel.ts";
import { Boundary } from "./components/layout/Boundary.tsx";
import { createTheme, systemMedia } from "./preferences/theme.ts";
import { createSidebarWidth } from "./preferences/sidebar-width.ts";
import { createDetailWidth } from "./preferences/detail-width.ts";
import { createWidgetScale } from "./preferences/widget-scale.ts";
import { particles } from "./particles/particles.ts";
import { LogoBerth } from "./particles/Particles.tsx";

// Avant tout rendu. La feuille de style suit déjà le système avant ce script ; seul un choix contraire au système peut clignoter.
let storage: Storage | undefined;
try { storage = localStorage; } catch { /* Stockage refusé : thème du système. */ }
const theme = createTheme(document.documentElement, storage, systemMedia(globalThis));
const sidebar = createSidebarWidth(document.documentElement, storage, () => innerWidth);
const detailWidth = createDetailWidth(document.documentElement, storage);
const widgetScale = createWidgetScale(storage);
const botPanel = createBotPanel(storage, () => innerWidth);
const bots = createBotsStore(items => showFresh(items, ({ bot, target }) => navigate(doorRoute(bot, target && target.view !== "conversation"
  ? { view: target.view, ...(target.id ? { item: target.id } : {}) } : undefined))));

particles.start(document.body);

const root = document.getElementById("app")!;
const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="octave-${name}"]`)?.content;
const named = new URLSearchParams(location.search).get("moteur"), asked = meta("moteur") ?? named ?? "principal";
const key = /^#cle=([0-9a-f]{64})$/.exec(location.hash)?.[1];
if (location.hash) history.replaceState(history.state, "", location.href.split("#")[0]);

function Gate() {
  return (
    <main class="gate">
      <LogoBerth role="back" id="gate" />
      <div class="brand">Octave</div>
      <p>This window no longer has access to the session.</p>
      <p class="muted">Close it, then open Octave again. Run <code>octave service</code> to see the sessions that are still open.</p>
    </main>
  );
}

// En revenant à une session, le lanceur peut renouveler la clé sans changer le chemin de la vue.
addEventListener("hashchange", () => { if (location.hash.startsWith("#cle=")) location.reload(); });

addEventListener("popstate", cancelOpening);

// Propre à cette fenêtre, et gardé quand elle se recharge : la dernière session montrée, et le nom que le service donne à la fenêtre.
let tab: Storage | undefined;
try { tab = sessionStorage; } catch { /* Stockage refusé : une page rechargée repart du moteur par défaut. */ }
const remembered = (name: string) => { try { return tab?.getItem(`octave:${name}`) ?? undefined; } catch { return undefined; } };
const remember = (name: string, value: string) => { try { tab?.setItem(`octave:${name}`, value); } catch { /* Même repli. */ } };

const authorize = (id: string, openingKey?: string, signal?: AbortSignal) => pageAccess(id, openingKey, storage, async body => {
  const response = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, window: remembered("fenetre") }), cache: "no-store", signal });
  if (!response.ok) return undefined;
  const reply = await response.json();
  if (typeof reply?.window === "string") remember("fenetre", reply.window);
  return reply;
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
  bots.use(next.launcher?.bots);
  if (initialSession) { remember("moteur", next.engine); remember("session", initialSession); }
  render(<Boundary name="Octave">
    <App {...next} generation={++generation} initialSession={initialSession} matched={matched}
      theme={theme} sidebar={sidebar} detailWidth={detailWidth} widgetScale={widgetScale} bots={bots} botPanel={botPanel} />
  </Boundary>, root);
  previous?.close();
}

// Préparer le prochain fil hors écran. Aucun événement n'atteint l'ancien store.
// Une navigation concurrente ou une connexion en échec laisse la page utilisable.
const switchSession: OpenSession = async (link, replace, id, signal, remember, bot) => {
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
    // La conversation d'un bot s'ouvre derrière son panneau : garder la vue que la personne y lit à cet instant.
    const here = replace ? parseRoute(location.pathname, location.search) : undefined;
    if (bot) bots.opened(bot, route.sessionId);
    // La personne a choisi un autre bot entre-temps : sa page reste.
    if (bot && here?.page === "bot" && here.bot !== bot) return;
    const address = here?.page === "bot" ? formatRoute(talkRoute(route.sessionId, here.panel)) : target.pathname + target.search;
    if (replace) history.replaceState(history.state, "", address);
    else history.pushState(null, "", address);
    remember();
    show(next, route.sessionId);
  } finally {
    if (current !== next.client) next.client.close();
  }
};

let engine = asked, session = meta("session") || undefined, granted: Access | undefined, other = false;
const matched = meta("correspondance") === "vivante", last = remembered("moteur"), lastSession = remembered("session");
// Réglages et accueil ne nomment ni session ni moteur (ou un moteur d'attente disparu) : le serveur en propose un que cette fenêtre
// n'a peut-être jamais ouvert, mais dont une autre a pu laisser le droit de réouverture. La dernière session montrée ici passe avant.
if (!key && !matched && asked !== named && last && last !== asked && lastSession) {
  granted = await authorize(last);
  if (granted) [engine, session, other] = [last, lastSession, true];
}
granted ??= await authorize(asked, key);
if (!granted) render(<Gate />, root);
else {
  // La politique de la page ne permet que le moteur proposé : un autre se joint par son worker, comme en changeant de session.
  const initial = prepare(engine, granted, other ? session : undefined);
  show(initial, session, matched);
  initial.client.start();
}
