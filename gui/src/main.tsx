import { render } from "preact";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { App } from "./App.tsx";
import { createEngineClient } from "./protocol/client.ts";
import { PENDING, createLauncher } from "./protocol/launcher.ts";
import { createStore } from "./store/store.ts";
import { Boundary } from "./views/Boundary.tsx";
import { createTheme, systemMedia } from "./theme.ts";

// Avant tout rendu. La feuille de style suit déjà le système avant ce script ; seul un choix contraire au système peut clignoter.
let storage: Storage | undefined;
try { storage = localStorage; } catch { /* Stockage refusé : thème du système. */ }
const theme = createTheme(document.documentElement, storage, systemMedia(globalThis));

interface Access { url: string; token: string; launcher?: string }
const STORAGE = "octave:moteur";
const root = document.getElementById("app")!;

function stored(): Access | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE) ?? "null") as Partial<Access> | null;
    return typeof value?.url === "string" && typeof value.token === "string"
      ? { url: value.url, token: value.token, ...(typeof value.launcher === "string" ? { launcher: value.launcher } : {}) } : undefined;
  } catch { return undefined; }
}

/** Échange la clé de lancement du fragment contre l'adresse et le jeton du moteur, puis l'efface de la barre d'adresse. */
async function access(): Promise<Access | undefined> {
  const key = /^#cle=([0-9a-f]{64})$/.exec(location.hash)?.[1];
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  if (!key) return stored();
  try {
    const response = await fetch("api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }), cache: "no-store" });
    if (!response.ok) return stored();
    const value = await response.json() as Partial<Access>;
    if (typeof value.url !== "string" || typeof value.token !== "string") return stored();
    // Le secret du lanceur vaut autant que le jeton du moteur : tous deux restent dans l'onglet, pour survivre à un rechargement.
    const granted = { url: value.url, token: value.token, ...(typeof (value as { launcher?: unknown }).launcher === "string" ? { launcher: (value as { launcher: string }).launcher } : {}) };
    // Gardé pour le seul onglet : un rechargement se reconnecte sans nouvelle clé.
    try { sessionStorage.setItem(STORAGE, JSON.stringify(granted)); } catch { /* Sans stockage, un rechargement demandera un nouveau lien. */ }
    return granted;
  } catch { return stored(); }
}

function Gate() {
  return (
    <div class="gate">
      <div class="brand">Octave</div>
      <p>Cette page s’ouvre depuis le lien donné par <code>npm run gui</code>.</p>
      <p class="muted">Le lien ne sert qu’une fois. Dans le terminal du lanceur, appuie sur Entrée pour en obtenir un nouveau, ou relance <code>npm run gui</code>.</p>
    </div>
  );
}

// Un nouveau lien collé dans le même onglet ne change que le fragment : la page se recharge pour échanger la clé.
addEventListener("hashchange", () => { if (location.hash.startsWith("#cle=")) location.reload(); });

const granted = await access();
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
    if (typeof saved?.text === "string" && saved.engine === new URLSearchParams(location.search).get("moteur")) pending = saved.text;
  } catch { /* Rien à reprendre. */ }
  render(<Boundary name="Octave"><App store={store} client={client} launcher={launcher} pending={pending} theme={theme} /></Boundary>, root);
  client.start();
}
