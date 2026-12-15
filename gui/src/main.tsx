import { render } from "preact";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import { App } from "./App.tsx";
import { createEngineClient } from "./protocol/client.ts";
import { createStore } from "./store/store.ts";
import { Boundary } from "./views/Boundary.tsx";

interface Access { url: string; token: string }
const STORAGE = "octave:moteur";
const root = document.getElementById("app")!;

function stored(): Access | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORAGE) ?? "null") as Partial<Access> | null;
    return typeof value?.url === "string" && typeof value.token === "string" ? { url: value.url, token: value.token } : undefined;
  } catch { return undefined; }
}

/** Échange la clé de lancement du fragment contre l'adresse et le jeton du moteur, puis l'efface de la barre d'adresse. */
async function access(): Promise<Access | undefined> {
  const key = /^#cle=([0-9a-f]{64})$/.exec(location.hash)?.[1];
  if (location.hash) history.replaceState(null, "", location.pathname);
  if (!key) return stored();
  try {
    const response = await fetch("api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }), cache: "no-store" });
    if (!response.ok) return stored();
    const value = await response.json() as Partial<Access>;
    if (typeof value.url !== "string" || typeof value.token !== "string") return stored();
    const granted = { url: value.url, token: value.token };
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
  render(<Boundary name="Octave"><App store={store} client={client} /></Boundary>, root);
  client.start();
}
