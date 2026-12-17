import { useState } from "preact/hooks";
import type { EngineClient } from "../protocol/client.ts";
import type { AppState } from "../store/state.ts";
import { Provider, effortLabel, usableModels } from "../components/providers/Providers.tsx";
import { useRequest } from "../hooks/use-request.ts";

/** Premier lancement : connecter un fournisseur, puis choisir le modèle et l'effort par défaut. */
export function Onboarding({ state, client, live, onDone }: { state: AppState; client: EngineClient; live: boolean; onDone(): void }) {
  const [step, setStep] = useState(1);
  const request = useRequest(client);
  const settings = state.settings;
  if (!settings) return <main class="onboarding"><div class="wizard"><p class="muted">En attente des réglages du moteur…</p></div></main>;
  const connected = settings.providers.some(provider => provider.connection !== "none");
  const models = usableModels(settings).filter(model => model.connected);
  const busy = request.busy || state.session?.activity === "turn" || !live;
  // Le choix vaut pour cette session et devient le réglage par défaut des suivantes.
  const choose = async (change: { model?: string; effort?: string }) => {
    if (await request.run({ type: "configure", ...change })) await request.run({ type: "set_default", ...change });
  };
  return (
    <main class="onboarding">
      <div class="wizard">
        <div class="wizard-top">
          <span class="brand-small">Octave</span>
          <span class="steps"><span class="sub">Étape {step} sur 2</span><span class={`bar on`} aria-hidden="true" /><span class={`bar ${step === 2 ? "on" : ""}`} aria-hidden="true" /></span>
        </div>
        {step === 1 ? (
          <>
            <div>
              <h1 class="wizard-title">Connecte un fournisseur de modèles</h1>
              <p class="wizard-lead">Octave garde ses connexions à part, dans {settings.storage || "son dossier de réglages"}, et ne lit ni celles de Pi ni celles de Codex.</p>
            </div>
            <div class="column gap-wide">
              {settings.providers.map(provider => <Provider key={provider.id} card provider={provider} step={state.auth[provider.id]} client={client} />)}
            </div>
            <p class="sub">Aucun repli automatique vers un autre fournisseur ni vers une clé payante si une connexion échoue.</p>
            <div class="wizard-actions">
              <button class="btn" onClick={onDone}>Plus tard</button>
              <button class="btn primary" disabled={!connected} title={connected ? undefined : "Connecte d’abord un fournisseur"} onClick={() => setStep(2)}>Continuer</button>
            </div>
          </>
        ) : (
          <>
            <div>
              <h1 class="wizard-title">Choisis le modèle par défaut</h1>
              <p class="wizard-lead">Tu pourras en changer à tout moment dans la zone de saisie. Les workers héritent du modèle et de l’effort de la session.</p>
            </div>
            <div class="choices" role="radiogroup" aria-label="Modèle par défaut">
              {models.length === 0 && <p class="muted">Aucun modèle disponible : connecte d’abord un fournisseur.</p>}
              {models.map(model => {
                const on = model.id === settings.model;
                return (
                  <button key={model.id} class={`choice ${on ? "on" : ""}`} role="radio" aria-checked={on} disabled={busy} onClick={() => choose({ model: model.id })}>
                    <span class="radio" aria-hidden="true" />
                    <span class="column"><span class="mono">{model.id}</span><span class="sub">{settings.providers.find(item => item.id === model.provider)?.name ?? model.provider}{model.name ? ` · ${model.name}` : ""}</span></span>
                  </button>
                );
              })}
            </div>
            <div>
              <div class="label">Effort de raisonnement</div>
              <div class="chips" role="radiogroup" aria-label="Effort de raisonnement">
                {settings.efforts.map(level => (
                  <button key={level} class={`chip ${level === settings.effort ? "on" : ""}`} role="radio" aria-checked={level === settings.effort} disabled={busy} onClick={() => choose({ effort: level })}>{effortLabel[level] ?? level}</button>
                ))}
              </div>
              {settings.effectiveEffort !== settings.effort && <p class="sub pad-top">Ce modèle applique l’effort « {effortLabel[settings.effectiveEffort] ?? settings.effectiveEffort} ».</p>}
            </div>
            {!settings.available && <p class="sub bad-text" role="alert">{settings.reason ?? "Le modèle choisi n’a pas d’accès."}</p>}
            {request.error && <p class="sub bad-text" role="alert">{request.error}</p>}
            <div class="wizard-actions">
              <button class="btn" onClick={() => setStep(1)}>Retour</button>
              <button class="btn primary" disabled={!settings.available} onClick={onDone}>Terminer</button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
