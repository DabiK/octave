import type { EngineClient } from "../protocol/client.ts";
import type { SandboxProfile, SandboxResult } from "../protocol/frames.ts";
import type { AppState } from "../store/state.ts";
import { useRequest } from "./Providers.tsx";

const labels: Record<SandboxProfile, string> = {
  local: "Aucune (local)",
  gondolin: "VM Gondolin, dossier en lecture seule",
  "gondolin-rw": "VM Gondolin, dossier en écriture",
};

function summary(profile: SandboxProfile, result: SandboxResult) {
  if (!result.ok) return result.error;
  const seconds = ((result.launchMs + result.readyMs) / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  return `${profile === "local" ? "Python local prêt" : "VM prête"} en ${seconds} s`;
}

export function Sandbox({ state, client, live }: { state: AppState; client: EngineClient; live: boolean }) {
  const request = useRequest(client), prepare = useRequest(client), test = useRequest(client);
  const sandbox = state.settings?.sandbox;
  if (!sandbox) return <p class="sub pad-top">Ce moteur ne publie pas les réglages de la sandbox.</p>;
  const preferred = sandbox.default ?? "local";
  const profile = preferred === "local" ? sandbox.session : preferred;
  const missing = sandbox.checks.some(c => !c.ok && (c.id === "guest" || c.id === "image"));
  const progress = state.preparation, running = progress?.state === "running";
  const result = state.sandboxTest?.profile === profile ? state.sandboxTest.result : undefined;
  const testing = test.busy || !!state.testing;
  const error = request.error ?? prepare.error ?? test.error;

  return <>
    <h2 class="settings-heading">Sandbox des sous-agents</h2>
    <div class="provider row-like" role="group" aria-labelledby="sandbox-session">
      <div class="provider-head">
        <div class="grow-wide">
          <div class="provider-name" id="sandbox-session">Sandbox de cette session</div>
          <div class="sub">Choisie au démarrage du moteur.</div>
        </div>
        <span class="pill plain">Cette session</span>
        <span class="provider-name">{labels[sandbox.session]}</span>
      </div>
    </div>
    <div class="provider row-like">
      <div class="provider-head">
        <div class="grow-wide">
          <label class="provider-name" for="sandbox-default">Sandbox par défaut</label>
          <div class="sub">Pour les prochaines sessions, dans tous tes projets.</div>
        </div>
        <span class="pill plain">Global · {state.settings?.storage}</span>
        <select id="sandbox-default" class="chip select" value={preferred} disabled={!live || request.busy || testing}
          onChange={event => request.run({ type: "set_default", childSandbox: event.currentTarget.value as SandboxProfile })}>
          {Object.entries(labels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      {sandbox.override && <div class="sub">OCTAVE_CHILD_SANDBOX impose « {labels[sandbox.override]} » tant que cette variable est définie.</div>}
      {preferred === "gondolin-rw" && <div class="sub">Les écritures dans un dossier partagé modifient immédiatement les fichiers de l’hôte.</div>}
    </div>
    <div class="provider row-like">
      <div class="provider-head">
        <div class="grow-wide provider-name">Prérequis</div>
        <button class="btn" disabled={!live || request.busy} onClick={() => request.run({ type: "settings" })}>Vérifier</button>
        {running
          ? <button class="btn" disabled={!live || request.busy} onClick={() => request.run({ type: "sandbox_cancel" })}>Annuler</button>
          : missing && <button class="btn" disabled={!live || prepare.busy} onClick={() => prepare.run({ type: "sandbox_prepare" })}>Préparer</button>}
      </div>
      <div role="list" aria-label="Prérequis" class="provider">
        {sandbox.checks.map(check => <div key={check.id} class="provider-head" role="listitem">
          <div class="grow-wide sub">{check.label}{!check.ok && check.detail && <div>{check.detail}</div>}</div>
          <span class={check.ok ? "pill good" : "pill bad-text"}>{check.ok ? "Prêt" : "Manquant"}</span>
        </div>)}
      </div>
      {missing && <div class="sub">La préparation télécharge un Python Linux et l’image Alpine de la VM.</div>}
      {/* Zone toujours présente : un lecteur d'écran annonce aussi la première étape. */}
      <div role="status" aria-label="Préparation" class={progress?.state === "failed" ? "sub bad-text" : "sub"}>{progress?.message}</div>
    </div>
    <div class="provider row-like">
      <div class="provider-head">
        <div class="grow-wide">
          <div class="provider-name">{labels[profile]}</div>
          <div class="sub">Essai dans un dossier temporaire vide avec le profil {preferred === "local" ? "de cette session" : "par défaut"}.</div>
        </div>
        <button class="btn" disabled={!live || testing || running || request.busy}
          onClick={() => test.run({ type: "sandbox_test", profile })}>Tester la sandbox</button>
      </div>
      <div role="status" aria-label="Test de la sandbox" class={result && !result.ok && !testing ? "sub bad-text" : "sub"}>
        {testing ? "Démarrage en cours…" : result && summary(profile, result)}
      </div>
    </div>
    {error && <p class="sub bad-text pad-top" role="alert">{error}</p>}
    {!live && <p class="sub pad-top">Réglages indisponibles hors ligne.</p>}
    <p class="sub pad-top">Avec une VM, l’agent principal peut restreindre les accès d’un enfant avec <code>authorize=</code>. Voir <code>help(task.spawn)</code>.</p>
  </>;
}
