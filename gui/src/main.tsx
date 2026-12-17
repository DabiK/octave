import { render } from "preact";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { App } from "./app/App.tsx";
import { pageAccess } from "./protocol/access.ts";
import { createEngineClient } from "./protocol/client.ts";
import { PENDING, createLauncher } from "./protocol/launcher.ts";
import { createStore } from "./store/store.ts";
import { Boundary } from "./components/layout/Boundary.tsx";
import { createTheme, systemMedia } from "./preferences/theme.ts";
import { createSidebarWidth } from "./preferences/sidebar-width.ts";
import { createDetailWidth } from "./preferences/detail-width.ts";

// Avant tout rendu. La feuille de style suit déjà le système avant ce script ; seul un choix contraire au système peut clignoter.
let storage: Storage | undefined;
try { storage = localStorage; } catch { /* Stockage refusé : thème du système. */ }
const theme = createTheme(document.documentElement, storage, systemMedia(globalThis));
const sidebar = createSidebarWidth(document.documentElement, storage, () => innerWidth);
const detailWidth = createDetailWidth(document.documentElement, storage);

const root = document.getElementById("app")!;
const engine = new URLSearchParams(location.search).get("moteur") ?? "principal";
const key = /^#cle=([0-9a-f]{64})$/.exec(location.hash)?.[1];
if (location.hash) history.replaceState(null, "", location.pathname + location.search);

function Gate() {
  return (
    <main class="gate">
      <div class="brand">Octave</div>
      <p>Ce navigateur n’a pas encore accès à cette session.</p>
      <p class="muted">Dans le terminal de <code>npm run gui</code>, appuie sur Entrée et ouvre le lien dans ce navigateur. Tu pourras ensuite réutiliser l’adresse tant que le lanceur reste ouvert.</p>
    </main>
  );
}

// Un nouveau lien collé dans le même onglet ne change que le fragment : la page se recharge pour échanger la clé.
addEventListener("hashchange", () => { if (location.hash.startsWith("#cle=")) location.reload(); });

const granted = await pageAccess(engine, key, storage, async body => {
  const response = await fetch("api/session", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), cache: "no-store" });
  return response.ok ? response.json() : undefined;
});
if (!granted) render(<Gate />, root);
else {
  const store = createStore(flush => requestAnimationFrame(flush));
  const client = createEngineClient({ ...granted, onFrame: frame => store.receive(frame), onStatus: status => store.setConnection(status), onReset: () => store.reset() });
  const launcher = granted.launcher ? createLauncher(granted.launcher) : undefined;
  // Message saisi sur l'accueil d'une autre page, destiné au moteur de celle-ci.
  let pending: string | undefined;
  try {
    const saved = JSON.parse(sessionStorage.getItem(PENDING) ?? "null") as { engine?: unknown; text?: unknown } | null;
    // Effacé seulement une fois envoyé : un rechargement avant l'envoi le garde.
    if (typeof saved?.text === "string" && saved.engine === engine) pending = saved.text;
  } catch { /* Rien à reprendre. */ }
  render(<Boundary name="Octave"><App store={store} client={client} launcher={launcher} pending={pending} theme={theme} sidebar={sidebar} detailWidth={detailWidth} /></Boundary>, root);
  client.start();
}
