import { render } from "preact";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import "./pages/bot/bots.css";
import "./window-controls.css";
import { App } from "./app/App.tsx";
import { resumingDraft } from "./hooks/index.ts";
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
import { createUpdatesStore } from "./store/updates.ts";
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
const makeBots = () => createBotsStore(items => showFresh(items, ({ bot, target }) => navigate(doorRoute(bot, target && target.view !== "conversation"
  ? { view: target.view, ...(target.id ? { item: target.id } : {}) } : undefined))));

let bots = makeBots();
const updates = createUpdatesStore(window.octaveUpdates);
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

let current: EngineClient | undefined, environment = "";
// La clé du moteur d’attente local reste locale, même si le dernier moteur du projet est fermé.
async function anchor(secret: string, signal: AbortSignal) {
  const reply = await fetch("/api/anchor", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ launcher: secret }), cache: "no-store", signal });
  if (!reply.ok) throw new Error("Could not prepare the local launcher.");
  const { engine, link } = await reply.json();
  const url = new URL(link), access = await authorize(engine, url.hash.slice(5), signal);
  signal.throwIfAborted();
  if (!access?.waiting || !access.launcher) throw new Error("Could not access the local launcher.");
  remember("moteur", engine);
  remember("session", url.pathname.split("/")[2] ?? "");
  return access.launcher;
}

let generation = 0;
function prepare(id: string, granted: Access, session?: string, host = "") {
  // La relecture hors écran peut valider la bascule dès la fin du lot reçu.
  const store = createStore(flush => {
    if (current === client) requestAnimationFrame(flush);
    else queueMicrotask(flush);
  });
  const client = createEngineClient({
    url: granted.url, token: granted.token,
    createSocket: session && !host ? url => workerSocket(session, url) : undefined,
    onFrame: frame => store.receive(frame), onStatus: status => store.setConnection(status), onReset: () => store.reset(),
  });
  // Si le moteur de cette page a disparu, garder un accès au lanceur avant de demander sa suite.
  // Le rechargement peut alors retrouver la saisie même si la réponse à /api/start se perd.
  let pending: Promise<string> | undefined;
  const retain = (signal: AbortSignal) => {
    if (granted.waiting || host || client.status.phase === "live") return;
    return pending ??= anchor(granted.launcher!, signal).catch(error => { pending = undefined; throw error; });
  };
  const launcher = granted.launcher ? createLauncher(granted.launcher, switchSession, beginOpening, host, granted.waiting ? undefined : session, retain) : undefined;
  return { engine: id, store, client, launcher, waiting: granted.waiting };
}

function show(next: ReturnType<typeof prepare>, initialSession?: string, matched = true) {
  const previous = current;
  current = next.client;
  const host = next.launcher?.host ?? "";
  if (host !== environment) {
    bots.use(undefined);
    bots = makeBots();
    environment = host;
  }
  bots.use(next.launcher?.bots);
  if (!host && initialSession) { remember("moteur", next.engine); remember("session", initialSession); }
  render(<Boundary name="Octave">
    <App {...next} generation={++generation} initialSession={initialSession} matched={matched}
      theme={theme} sidebar={sidebar} detailWidth={detailWidth} widgetScale={widgetScale} bots={bots} botPanel={botPanel} updates={updates} />
  </Boundary>, root);
  previous?.close();
}

// Préparer le prochain fil hors écran. Aucun événement n'atteint l'ancien store.
// Une navigation concurrente ou une connexion en échec laisse la page utilisable.
const switchSession: OpenSession = async (link, replace, id, signal, remember, bot, access, first) => {
  const target = new URL(link);
  const route = parseRoute(target.pathname, target.search);
  const openingKey = /^#cle=([0-9a-f]{64})$/.exec(target.hash)?.[1];
  const host = access?.host ?? "";
  if (!openingKey && !host) throw new Error("Invalid session link.");
  if (first && (route.page !== "session" || host || access?.waiting)) throw new Error("Cannot verify this session. No message was sent.");
  if (route.page !== "session" && !access?.waiting) {
    // Compatibilité avec un moteur ancien dont le lanceur ignore encore le journal.
    remember();
    if (replace) location.replace(link); else location.assign(link);
    return;
  }
  const sessionId = route.page === "session" && !access?.waiting ? route.sessionId : undefined;
  const granted = host && access?.url && access.token
    ? { token: access.token, url: access.url, launcher: environment ? access.secret : await anchor(access.secret, signal), waiting: access.waiting }
    : await authorize(id, openingKey, signal);
  if (signal.aborted) return;
  if (!granted?.launcher) throw new Error("Could not access the session.");
  const next = prepare(id, granted, sessionId ?? access?.worker, host);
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
        if (phase === "live" && (!first || next.store.state.settings) || phase === "offline" || phase === "stopped") done();
      });
      const timeout = setTimeout(done, 15_000);
      signal.addEventListener("abort", done, { once: true });
      next.client.start();
    });
    if (signal.aborted) return;
    if (next.client.status.phase !== "live" || sessionId && next.store.state.session?.id !== sessionId) {
      throw new Error("Could not connect to the requested session. Try again.");
    }
    // Pas de file différée : envoyer une seule fois sur ce direct vérifié. Le brouillon de la page
    // précédente n'est libéré qu'après l'accusé ; une coupure ne déclenche jamais un autre envoi.
    if (first) {
      const state = next.store.state;
      if (state.session?.resumedFrom !== first.from || state.session.activity !== "idle" || !state.settings?.available)
        throw new Error("This session is not ready. Resume it explicitly to review its status. No message was sent.");
      const cancel = () => next.client.close();
      signal.addEventListener("abort", cancel, { once: true });
      const timeout = setTimeout(cancel, 15_000);
      try {
        const outcome = await next.client.send(first.text);
        if (!outcome.ok) throw new Error(outcome.reason + (outcome.uncertain ? " Check the thread before sending again." : ""));
        if (signal.aborted) return;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
      }
    }
    // La conversation d'un bot s'ouvre derrière son panneau : garder la vue que la personne y lit à cet instant.
    const here = replace ? parseRoute(location.pathname, location.search) : undefined;
    if (bot && sessionId) bots.opened(bot, sessionId);
    // La personne a choisi un autre bot entre-temps : sa page reste.
    if (bot && here?.page === "bot" && here.bot !== bot) return;
    const address = here?.page === "bot" && sessionId ? formatRoute(talkRoute(sessionId, here.panel)) : target.pathname + target.search;
    if (replace) history.replaceState({ ...history.state, host }, "", address);
    else history.pushState({ host }, "", address);
    remember();
    show(next, sessionId ?? access?.worker);
  } finally {
    if (current !== next.client) next.client.close();
  }
};

// Deux copies peuvent porter le même UUID : l’entrée d’historique fait foi, jamais un paramètre d’URL fourni par un tiers.
const recordedHost = () => typeof history.state?.host === "string" ? history.state.host : "";
addEventListener("popstate", event => {
  if (recordedHost() !== environment) { event.stopImmediatePropagation(); location.reload(); }
});
let engine = asked, session = meta("session") || undefined, granted: Access | undefined, other = false;
const matched = meta("correspondance") === "vivante", last = remembered("moteur"), lastSession = remembered("session");
// Réglages et accueil ne nomment ni session ni moteur (ou un moteur d'attente disparu) : le serveur en propose un que cette fenêtre
// n'a peut-être jamais ouvert, mais dont une autre a pu laisser le droit de réouverture. La dernière session montrée ici passe avant.
if (!key && (recordedHost() || !matched && asked !== named) && last && last !== asked && lastSession) {
  granted = await authorize(last);
  if (granted) [engine, session, other] = [last, lastSession, true];
}
granted ??= await authorize(asked, key);
// Lancement effectué mais réponse perdue avant l'échange de clé : repartir du moteur autorisé
// de cet onglet. La route rejoint le direct via le lanceur ; elle ne répète jamais le démarrage.
if (!granted && !key && !recordedHost() && matched && last && last !== asked && lastSession && resumingDraft()) {
  granted = await authorize(last);
  if (granted) [engine, session, other] = [last, lastSession, true];
}
if (!granted) render(<Gate />, root);
else {
  // La politique de la page ne permet que le moteur proposé : un autre se joint par son worker, comme en changeant de session.
  const host = !key && recordedHost();
  if (host && granted.launcher) {
    // Ne jamais réinterpréter l’adresse distante comme un dossier local, y compris hors ligne.
    const launcher = createLauncher(granted.launcher, switchSession, beginOpening);
    const restore = async () => {
      try {
        const view = launcher.at!(host), route = parseRoute(location.pathname, location.search);
        if (route.page === "session" && (await view.home()).live.includes(route.sessionId)) {
          await view.open({ live: route.sessionId }, { restoreView: true });
        } else await view.attach!(true);
      } catch {
        render(<main class="gate"><p role="alert">Could not reconnect to {host}. No command was repeated.</p>
          <button class="btn" onClick={() => void restore()}>Retry</button>
          <button class="btn" onClick={() => { history.replaceState(null, "", "/settings/servers"); location.reload(); }}>Local settings</button></main>, root);
      }
    };
    await restore();
  } else {
    const initial = prepare(engine, granted, other ? session : undefined);
    show(initial, session, matched && !other);
    initial.client.start();
  }
}
