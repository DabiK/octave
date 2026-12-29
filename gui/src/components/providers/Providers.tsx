import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import { useRequest } from "../../hooks/use-request.ts";
import type { ProviderAccess, Settings } from "../../protocol/frames.ts";
import type { AuthProgress } from "../../store/state.ts";
import { Check } from "../content/icons.tsx";
import { usableModels } from "./models.ts";

const about: Record<string, string> = {
  openai: "Sign in with your ChatGPT subscription in your browser. Your account permissions and quotas apply.",
  anthropic: "API key from the Claude Console, scoped to one workspace. Billed by usage, separately from a Claude subscription.",
  "opencode-go": "API key. DeepSeek models, billed by usage.",
  openrouter: "One API key for models from many providers. Billed by usage with your OpenRouter credits.",
  google: "API key from Google AI Studio. Separate from a Gemini subscription.",
  xai: "API key from the xAI Console. Billed by usage, separately from a Grok or X subscription.",
  mistral: "API key from the Mistral console. Billed by usage.",
};
/** Nom d'usage de la clé, rappelé dans le champ où la coller. */
const keyName: Record<string, string> = { anthropic: "ANTHROPIC_API_KEY", "opencode-go": "OPENCODE_GO_API_KEY",
  openrouter: "OPENROUTER_API_KEY", google: "GEMINI_API_KEY", xai: "XAI_API_KEY", mistral: "MISTRAL_API_KEY" };
const connectionLabel: Record<ProviderAccess["connection"], string> = {
  oauth: "Connected", key: "Key saved", environment: "Key from environment", none: "Not connected",
};
const methodLabel: Record<string, string> = { browser: "In your browser", device_code: "Enter a code" };
/** Tous les niveaux d'effort, quel que soit le modèle : le moteur applique le plus proche que le modèle accepte. */
export const EFFORT_CHOICES = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const effortLabel: Record<string, string> = {
  off: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max",
};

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
  // Une carte du premier lancement ne montre le champ de clé qu'à la demande.
  const askKey = provider.method === "key" && (replacing || (!connected && !card));
  // Ouvrir le champ retire le bouton qui avait le focus, le fermer retire le champ : le focus suit, au clavier comme à la voix.
  // `leaving` : la personne ferme elle-même le champ. Une clé ajoutée depuis une autre fenêtre ne déplace pas son focus.
  const field = useRef<HTMLInputElement>(null), opener = useRef<HTMLButtonElement>(null), leaving = useRef(false);
  useEffect(() => {
    if (replacing) field.current?.focus();
    else if (leaving.current && !askKey) {
      leaving.current = false;
      if (document.activeElement === document.body) opener.current?.focus();
    }
  }, [replacing, askKey]);
  const saveKey = async () => {
    leaving.current = true;
    if (await request.run({ type: "set_key", provider: provider.id, key })) { setKey(""); setReplacing(false); }
    else leaving.current = false;
  };
  return (
    <div class={`provider ${card ? "card-like" : "row-like"} ${connected && card ? "on" : ""}`} role="group" aria-labelledby={nameId}>
      <div class="provider-head">
        <div class="grow-wide">
          <div class="provider-name" id={nameId}>{provider.name}</div>
          <div class="sub" role={card ? undefined : "status"}>{card ? about[provider.id] ?? "" : connectionLabel[provider.connection]}</div>
        </div>
        {card
          ? <span class={`pill ${provider.connection === "none" ? "" : "good"}`} role="status">{provider.connection !== "none" && <Check />}{signingIn ? "Connecting…" : connectionLabel[provider.connection]}</span>
          : place && <span class="pill plain">Global · {place}</span>}
        {provider.method === "oauth" && !signingIn && (connected
          ? <button class="btn" disabled={request.busy} onClick={() => request.run({ type: "logout", provider: provider.id })}>Disconnect</button>
          : <button class="btn" disabled={request.busy} onClick={() => request.run({ type: "login", provider: provider.id })}>{step?.state === "failed" ? "Try again" : "Sign in"}</button>)}
        {provider.method === "oauth" && signingIn && <button class="btn" onClick={() => request.run({ type: "login_cancel" })}>Cancel</button>}
        {/* Un seul bouton pour les deux états : l'accusé peut arriver avant la connexion, et le bouton garde alors le focus. */}
        {provider.method === "key" && !askKey && <button class="btn" ref={opener} onClick={() => setReplacing(true)}>{connected ? "Replace key" : "Add a key"}</button>}
        {provider.method === "key" && !askKey && connected && <button class="btn" disabled={request.busy} onClick={() => request.run({ type: "logout", provider: provider.id })}>Remove</button>}
      </div>
      {askKey && (
        <div class="provider-form">
          <label class="sr-only" for={input}>API key {provider.name}</label>
          <input id={input} ref={field} class="field grow-wide" type="password" autocomplete="off" spellcheck={false} value={key} placeholder={`Paste your ${keyName[provider.id] ?? "API key"}`}
            onInput={event => setKey(event.currentTarget.value)} onKeyDown={event => { if (event.key === "Enter" && key.trim()) void saveKey(); }} />
          <button class="btn" disabled={!key.trim() || request.busy} onClick={saveKey}>{request.busy ? "Verifying…" : "Verify"}</button>
          {replacing && <button class="btn" onClick={() => { leaving.current = true; setReplacing(false); setKey(""); }}>Cancel</button>}
        </div>
      )}
      {signingIn && step?.url && !step.code && <div class="sub">Authorize Octave in your browser: <a class="link" href={step.url} target="_blank" rel="noopener noreferrer">open the sign-in page</a>. This page will update automatically.</div>}
      {signingIn && step?.url && step.code && <div class="sub">Enter the code <code class="provider-code">{step.code}</code> on <a class="link" href={step.url} target="_blank" rel="noopener noreferrer">the sign-in page</a>.</div>}
      {step?.state === "info" && <div class="sub">Connecting…</div>}
      {step?.state === "prompt" && step.options && (
        <div class="provider-form">
          <span class="sub">How would you like to sign in?</span>
          {step.options.map(option => <button key={option.id} class="btn" disabled={request.busy} onClick={() => request.run({ type: "login_input", text: option.id })}>{methodLabel[option.id] ?? option.label}</button>)}
        </div>
      )}
      {step?.state === "prompt" && !step.options && (
        <div class="provider-form">
          <label class="sub" for={`${input}-saisie`} title={step.message}>If this page does not update automatically, paste the final URL from your browser here:</label>
          <input id={`${input}-saisie`} class="field grow-wide" value={answer} autocomplete="off" placeholder="http://localhost:1455/…" onInput={event => setAnswer(event.currentTarget.value)} />
          <button class="btn" disabled={!answer.trim()} onClick={async () => { if (await request.run({ type: "login_input", text: answer })) setAnswer(""); }}>Send</button>
        </div>
      )}
      {step?.state === "failed" && <div class="sub bad-text" role="alert">{step.reason}</div>}
      {request.error && <div class="sub bad-text" role="alert">{request.error}</div>}
    </div>
  );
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
