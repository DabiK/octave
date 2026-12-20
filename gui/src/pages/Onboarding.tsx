import { useState } from "preact/hooks";
import type { EngineClient } from "../protocol/client.ts";
import type { AppState } from "../store/state.ts";
import { Provider, effortLabel, usableModels } from "../components/providers/Providers.tsx";
import { Discover, type DiscoveryRequest } from "./settings/Discover.tsx";
import { useRequest } from "../hooks/use-request.ts";

/** Premier lancement : connecter un fournisseur, puis choisir le modèle et l'effort par défaut. */
export function Onboarding({ state, client, live, onDone, discoveryRequest }: { discoveryRequest: DiscoveryRequest; state: AppState; client: EngineClient; live: boolean; onDone(): void }) {
  const [step, setStep] = useState(1);
  const request = useRequest(client);
  const settings = state.settings;
  if (!settings) return <main class="onboarding"><div class="wizard"><p class="muted">Waiting for engine settings…</p></div></main>;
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
          <span class="steps"><span class="sub">Step {step} of 2</span><span class={`bar on`} aria-hidden="true" /><span class={`bar ${step === 2 ? "on" : ""}`} aria-hidden="true" /></span>
        </div>
        {step === 1 ? (
          <>
            <div>
              <h1 class="wizard-title">Connect a model provider</h1>
              <p class="wizard-lead">Octave stores its own credentials in {settings.storage || "its settings folder"}. It does not read Pi or Codex credentials.</p>
            </div>
            <div class="column gap-wide">
              {settings.providers.map(provider => <Provider key={provider.id} card provider={provider} step={state.auth[provider.id]} client={client} />)}
            </div>
            <p class="sub">If sign-in fails, Octave never switches to another provider or a paid key automatically.</p>
            <div class="wizard-actions">
              <button class="btn" onClick={onDone}>Later</button>
              <button class="btn primary" disabled={!connected} title={connected ? undefined : "Connect a provider first"} onClick={() => setStep(2)}>Continue</button>
            </div>
          </>
        ) : (
          <>
            <div>
              <h1 class="wizard-title">Choose the default model</h1>
              <p class="wizard-lead">You can change it at any time in the composer. Workers inherit the session model and reasoning effort.</p>
            </div>
            <div class="choices" role="radiogroup" aria-label="Default model">
              {models.length === 0 && <p class="muted">No model available. Connect a provider first.</p>}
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
              <div class="label">Reasoning effort</div>
              <div class="chips" role="radiogroup" aria-label="Reasoning effort">
                {settings.efforts.map(level => (
                  <button key={level} class={`chip ${level === settings.effort ? "on" : ""}`} role="radio" aria-checked={level === settings.effort} disabled={busy} onClick={() => choose({ effort: level })}>{effortLabel[level] ?? level}</button>
                ))}
              </div>
              {settings.effectiveEffort !== settings.effort && <p class="sub pad-top">This model uses the reasoning effort “{effortLabel[settings.effectiveEffort] ?? settings.effectiveEffort}”.</p>}
            </div>
            <Discover onboarding discovery={settings.discovery} request={discoveryRequest} live={live} />
            {!settings.available && <p class="sub bad-text" role="alert">{settings.reason ?? "The selected model is unavailable."}</p>}
            {request.error && <p class="sub bad-text" role="alert">{request.error}</p>}
            <div class="wizard-actions">
              <button class="btn" onClick={() => setStep(1)}>Back</button>
              <button class="btn primary" disabled={!settings.available} onClick={onDone}>Finish</button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
