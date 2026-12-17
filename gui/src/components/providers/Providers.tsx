import { useId, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { ControlRequest, ModelChoice, ProviderAccess, Settings } from "../../protocol/frames.ts";
import type { AuthProgress } from "../../store/state.ts";
import { Check } from "../content/icons.tsx";

const about: Record<string, string> = {
  openai: "Connexion par navigateur, avec ton abonnement ChatGPT. Utilise les droits et quotas de ton compte.",
  "opencode-go": "Clé API. Modèles DeepSeek, facturés à l’usage.",
};
const connectionLabel: Record<ProviderAccess["connection"], string> = {
  oauth: "Connecté", key: "Clé enregistrée", environment: "Clé lue dans l’environnement", none: "Non connecté",
};
const methodLabel: Record<string, string> = { browser: "Par le navigateur", device_code: "Par un code à saisir" };
/** Tous les niveaux d'effort, quel que soit le modèle : le moteur applique le plus proche que le modèle accepte. */
export const EFFORT_CHOICES = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const effortLabel: Record<string, string> = {
  off: "Aucun", minimal: "Minimal", low: "Faible", medium: "Moyen", high: "Élevé", xhigh: "Très élevé", max: "Max",
};

/** Envoie une commande de réglage et garde le refus du moteur pour l'afficher. */
export function useRequest(client: EngineClient): { busy: boolean; error: string | undefined; run(command: ControlRequest): Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return {
    busy, error,
    async run(command) {
      setBusy(true);
      setError(undefined);
      const outcome = await client.request(command);
      setBusy(false);
      if (!outcome.ok) setError(outcome.reason);
      return outcome.ok;
    },
  };
}

/** Un fournisseur : son état, puis le moyen de s'y connecter ou de s'en déconnecter. `place` est l'endroit où la connexion est enregistrée. */
export function Provider({ provider, step, client, place, card }: {
  provider: ProviderAccess; step: AuthProgress | undefined; client: EngineClient; place?: string; card?: boolean;
}) {
  const request = useRequest(client);
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [answer, setAnswer] = useState("");
  const connected = provider.connection === "oauth" || provider.connection === "key";
  const signingIn = step !== undefined && step.state !== "done" && step.state !== "failed";
  const input = `cle-${provider.id}`;
  // Chaque fournisseur est un groupe nommé par son nom : ses boutons « Se connecter », « Retirer »… ont un contexte.
  // Son état de connexion est un statut, annoncé quand il change.
  const nameId = useId();
  const askKey = provider.method === "key" && (!connected || replacing);
  const saveKey = async () => {
    if (await request.run({ type: "set_key", provider: provider.id, key })) { setKey(""); setReplacing(false); }
  };
  return (
    <div class={`provider ${card ? "card-like" : "row-like"} ${connected && card ? "on" : ""}`} role="group" aria-labelledby={nameId}>
      <div class="provider-head">
        <div class="grow-wide">
          <div class="provider-name" id={nameId}>{provider.name}</div>
          <div class="sub" role={card ? undefined : "status"}>{card ? about[provider.id] ?? "" : connectionLabel[provider.connection]}</div>
        </div>
        {card
          ? <span class={`pill ${provider.connection === "none" ? "" : "good"}`} role="status">{provider.connection !== "none" && <Check />}{signingIn ? "Connexion en cours…" : connectionLabel[provider.connection]}</span>
          : place && <span class="pill plain">Global · {place}</span>}
        {provider.method === "oauth" && !signingIn && (connected
          ? <button class="btn" disabled={request.busy} onClick={() => request.run({ type: "logout", provider: provider.id })}>Déconnecter</button>
          : <button class="btn" disabled={request.busy} onClick={() => request.run({ type: "login", provider: provider.id })}>Se connecter</button>)}
        {provider.method === "oauth" && signingIn && <button class="btn" onClick={() => request.run({ type: "login_cancel" })}>Annuler</button>}
        {provider.method === "key" && connected && !replacing && (
          <>
            <button class="btn" onClick={() => setReplacing(true)}>Remplacer la clé</button>
            <button class="btn" disabled={request.busy} onClick={() => request.run({ type: "logout", provider: provider.id })}>Retirer</button>
          </>
        )}
      </div>
      {askKey && (
        <div class="provider-form">
          <label class="sr-only" for={input}>Clé API {provider.name}</label>
          <input id={input} class="field grow-wide" type="password" autocomplete="off" spellcheck={false} value={key} placeholder="Colle ta clé OPENCODE_GO_API_KEY"
            onInput={event => setKey(event.currentTarget.value)} onKeyDown={event => { if (event.key === "Enter" && key.trim()) void saveKey(); }} />
          <button class="btn" disabled={!key.trim() || request.busy} onClick={saveKey}>{request.busy ? "Vérification…" : "Vérifier"}</button>
          {replacing && <button class="btn" onClick={() => { setReplacing(false); setKey(""); }}>Annuler</button>}
        </div>
      )}
      {signingIn && step?.url && !step.code && <div class="sub">Autorise Octave dans ton navigateur : <a class="link" href={step.url} target="_blank" rel="noopener noreferrer">ouvrir la page de connexion</a>. Cette page se met à jour dès que c’est fait.</div>}
      {signingIn && step?.url && step.code && <div class="sub">Saisis le code <code class="strong">{step.code}</code> sur <a class="link" href={step.url} target="_blank" rel="noopener noreferrer">la page de connexion</a>.</div>}
      {step?.state === "info" && <div class="sub">Connexion en cours…</div>}
      {step?.state === "prompt" && step.options && (
        <div class="provider-form">
          <span class="sub">Comment veux-tu te connecter ?</span>
          {step.options.map(option => <button key={option.id} class="btn" disabled={request.busy} onClick={() => request.run({ type: "login_input", text: option.id })}>{methodLabel[option.id] ?? option.label}</button>)}
        </div>
      )}
      {step?.state === "prompt" && !step.options && (
        <div class="provider-form">
          <label class="sub" for={`${input}-saisie`} title={step.message}>Si cette page ne se met pas à jour seule, colle ici l’adresse finale affichée par ton navigateur :</label>
          <input id={`${input}-saisie`} class="field grow-wide" value={answer} autocomplete="off" placeholder="http://localhost:1455/…" onInput={event => setAnswer(event.currentTarget.value)} />
          <button class="btn" disabled={!answer.trim()} onClick={async () => { if (await request.run({ type: "login_input", text: answer })) setAnswer(""); }}>Envoyer</button>
        </div>
      )}
      {step?.state === "failed" && <div class="sub bad-text" role="alert">{step.reason}</div>}
      {request.error && <div class="sub bad-text" role="alert">{request.error}</div>}
    </div>
  );
}

/** Modèles utilisables maintenant : ceux des fournisseurs connectés, le modèle courant toujours présent. */
export function usableModels(settings: Settings): ModelChoice[] {
  const models = settings.models.filter(model => model.connected);
  if (!models.some(model => model.id === settings.model)) {
    const current = settings.models.find(model => model.id === settings.model);
    if (current) models.unshift(current);
  }
  return models;
}

export function ModelSelect({ id, value, settings, disabled, empty, onChange }: {
  id: string; value: string; settings: Settings; disabled?: boolean; empty?: string; onChange(model: string): void;
}) {
  const models = usableModels(settings);
  const providers = [...new Set(models.map(model => model.provider))];
  return (
    <select id={id} class="chip select" value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      {empty !== undefined && <option value="">{empty}</option>}
      {providers.map(provider => (
        <optgroup key={provider} label={settings.providers.find(item => item.id === provider)?.name ?? provider}>
          {models.filter(model => model.provider === provider).map(model => <option key={model.id} value={model.id}>{model.id.slice(provider.length + 1)}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function EffortSelect({ id, value, levels, disabled, empty, onChange }: {
  id: string; value: string; levels: string[]; disabled?: boolean; empty?: string; onChange(effort: string): void;
}) {
  const all = levels.includes(value) || !value ? levels : [...levels, value];
  return (
    <select id={id} class="chip select" value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      {empty !== undefined && <option value="">{empty}</option>}
      {all.map(level => <option key={level} value={level}>{effortLabel[level] ?? level}</option>)}
    </select>
  );
}
