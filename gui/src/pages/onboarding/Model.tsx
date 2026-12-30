import { useEffect, useRef, useState } from "preact/hooks";
import { effortLabel } from "../../components/providers/Providers.tsx";
import { fallbackModel, orderModels } from "../../components/providers/models.ts";
import { useChoice } from "../../hooks/use-choice.ts";
import { useRequest } from "../../hooks/use-request.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { ModelChoice, Settings } from "../../protocol/frames.ts";
import { WizardStep } from "./WizardStep.tsx";

/** Modèles montrés par fournisseur avant de déplier la liste, quand il est seul puis quand ils sont plusieurs. */
const SHORT_ALONE = 3, SHORT_EACH = 2;

const contextSize = (tokens: number) => tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`;
const providerName = (settings: Settings, id: string) => settings.providers.find(item => item.id === id)?.name ?? id;

const connectedModels = (settings: Settings) => orderModels(settings.models.filter(model => model.connected), settings.providers.map(provider => provider.id));

function shortList(models: ModelChoice[], current: string): ModelChoice[] {
  const providers = new Set(models.map(model => model.provider)), limit = providers.size > 1 ? SHORT_EACH : SHORT_ALONE;
  return models.filter(model => model.id === current || models.filter(item => item.provider === model.provider).indexOf(model) < limit);
}

function Role({ name, model, off, note }: { name: string; model: string; off?: boolean; note: string }) {
  return <li><span class="role-name">{name}</span><strong class={off ? "muted" : ""}>{model}</strong><p>{note}</p></li>;
}

/** Ce que ce choix règle, et les deux modèles qui n'en dépendent pas. */
function Roles({ settings, selected, name, effort }: { settings: Settings; selected: string; name: string; effort: string }) {
  const advisor = settings.models.find(model => model.id === settings.advisor);
  const { decisions, workerFilter } = settings, provider = selected.split("/")[0]!;
  // Comme le moteur (src/routing/router.ts) : il classe la mission quand le modèle de décision est joignable et permis par le filtre.
  const routed = !!decisions?.available && workerFilter?.allow?.length !== 0 && (!!workerFilter?.crossProvider || decisions.model.startsWith(`${provider}/`));
  return (
    <section class="wizard-aside" aria-labelledby="premier-roles">
      <div>
        <h2 class="wizard-aside-title" id="premier-roles">Which model does what</h2>
        <p class="sub">One choice here sets most of the session.</p>
      </div>
      <ul class="facts roles">
        <Role name="Main agent" model={name} note={`${effort} effort. It writes the Python and answers you.`} />
        {routed
          ? <Role name="Workers" model="Chosen per task" note={`Octave picks among your ${workerFilter?.crossProvider ? "connected" : providerName(settings, provider)} models, or uses ${name} when none fits. Limit the choice in Settings.`} />
          : <Role name="Workers" model={name} note="They inherit the session model and reasoning effort. The agent can pick another model for a task." />}
        {settings.advisor && <Role name="Advisor" off={!advisor?.connected}
          model={settings.advisor === "off" ? "Off" : advisor?.connected ? advisor.name : advisor ? `Needs ${providerName(settings, advisor.provider)}` : settings.advisor}
          note={advisor?.connected ? "It reads the whole session when the agent asks for a second opinion." : `A second opinion on the whole session. Pick another model ${settings.originalAdvisor ? "in Settings, or " : ""}with /advisor in a session.`} />}
        {settings.decisions && <Role name="Decisions" off={!settings.decisions.available}
          model={settings.decisions.available ? settings.decisions.name : `Needs ${providerName(settings, settings.decisions.model.split("/")[0]!)}`}
          note={settings.decisions.available ? "It answers typed questions inside the agent’s code." : "Typed questions inside the agent’s code."} />}
      </ul>
    </section>
  );
}

/** Choix du modèle et de l'effort. Tenu par le premier lancement, il finit de s'écrire même si on quitte l'étape. */
export function useModelChoice(client: EngineClient) {
  const request = useRequest(client);
  // Le choix vaut pour cette session et devient le réglage par défaut des suivantes.
  const choice = useChoice<{ model?: string; effort?: string }>(async change => {
    if (await request.run({ type: "configure", ...change })) await request.run({ type: "set_default", ...change });
  });
  return { ...choice, error: request.error };
}

export function Model({ settings, choice, ready, onBack, onContinue }: {
  settings: Settings; choice: ReturnType<typeof useModelChoice>; /** En direct et sans tour en cours : le moteur accepte un changement. */ ready: boolean; onBack(): void; onContinue(): void;
}) {
  const { wanted, saving, choose, error } = choice;
  const models = connectedModels(settings), selected = wanted.model ?? settings.model;
  const current = models.find(model => model.id === selected);
  // Le modèle de départ n'a pas d'accès : en choisir un chez le fournisseur connecté, une fois, et le dire.
  const [picked, setPicked] = useState<ModelChoice>();
  const offered = useRef(false);
  const fromEnvironment = settings.providers.find(provider => provider.id === picked?.provider)?.connection === "environment";
  const missing = !current && ready;
  useEffect(() => {
    const next = fallbackModel(settings);
    if (!missing || offered.current || !next) return;
    offered.current = true;
    setPicked(next);
    void choose({ model: next.id });
  }, [missing]);
  const [all, setAll] = useState(false);
  const short = shortList(models, selected), shown = all ? models : short;
  const effort = wanted.effort ?? (settings.efforts.includes(settings.effort) ? settings.effort : settings.effectiveEffort);
  const effortName = effortLabel[effort] ?? effort;
  return (
    <WizardStep step={2} title="Choose the default model"
      lead={<>You can change it at any time in the composer. <span role="status">{picked && picked.id === selected && `Octave picked ${picked.name} from ${providerName(settings, picked.provider)}, ${fromEnvironment ? "found in your environment" : "which you just connected"}.`}</span></>}
      actions={<>
        <button class="btn" onClick={onBack}>Back</button>
        <button class="btn primary" disabled={!settings.available || saving} onClick={onContinue}>Continue</button>
      </>}
      aside={<Roles settings={settings} selected={selected} name={current?.name || selected} effort={effortName} />}>
      <div class="choices">
        <div class="choices-list" role="radiogroup" aria-label="Default model">
          {models.length === 0 && <p class="muted">No model available. Connect a provider first.</p>}
          {shown.map(model => (
            <label key={model.id} class="choice">
              <input type="radio" name="premier-modele" checked={model.id === selected} disabled={!ready} onChange={() => choose({ model: model.id })} />
              <span class="grow-wide"><span class="choice-name">{model.name || model.id}</span> <span class="mono">{model.id}</span></span>
              {model.suggested && <> <span class="pill">Suggested</span></>}
              {model.contextWindow > 0 && <> <span class="sub">{contextSize(model.contextWindow)} context</span></>}
            </label>
          ))}
        </div>
        {(all || short.length < models.length) && <button class="choices-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer models" : `Show all ${models.length} models`}</button>}
      </div>
      <div>
        <h2 class="wizard-label">Reasoning effort</h2>
        <div class="options" role="radiogroup" aria-label="Reasoning effort">
          {settings.efforts.map(level => (
            <label key={level} class="option">
              <input type="radio" name="premier-effort" checked={level === effort} disabled={!ready} onChange={() => choose({ effort: level })} />
              <span>{effortLabel[level] ?? level}</span>
            </label>
          ))}
        </div>
        <p class="sub">A higher level takes longer and uses more tokens. They count against your quota, or your bill with an API key.</p>
      </div>
      {!settings.available && !saving && <p class="sub bad-text" role="alert">{settings.reason ?? "The selected model is unavailable."}</p>}
      {error && <p class="sub bad-text" role="alert">{error}</p>}
    </WizardStep>
  );
}
