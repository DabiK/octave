import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import { useRequest } from "../../hooks/use-request.ts";
import type { ProviderAccess, Settings } from "../../protocol/frames.ts";
import type { AuthProgress } from "../../store/state.ts";
import { Check } from "../content/icons.tsx";
import { ProviderLogo } from "./logos.tsx";
import { usableModels } from "./models.ts";

/** Une ligne sous le nom, puis ce qu'il faut savoir avant de se connecter ou de coller une clé. `more` : replié tant qu'on ne le demande pas. */
const presentation: Record<string, { hint: string; about: string; more?: true }> = {
  openai: { hint: "Your ChatGPT plan", about: "Sign in from your browser. Your plan’s models and quotas apply." },
  "github-copilot": { hint: "Your Copilot plan", about: "Uses your Copilot quotas. Signing in also enables the Copilot models your account has not set yet." },
  anthropic: { hint: "Claude Console", about: "Use a key scoped to one workspace. Billed by usage, separately from a Claude subscription." },
  "opencode-go": { hint: "Open models, one key", about: "Uses your OpenCode Go plan. Also runs typed decisions." },
  openrouter: { hint: "Many brands, one key", about: "Billed by usage with your OpenRouter credits." },
  google: { hint: "Google AI Studio", about: "Separate from a Gemini subscription." },
  xai: { hint: "xAI Console", about: "Billed by usage, separately from a Grok or X subscription." },
  mistral: { hint: "Mistral console", about: "Billed by usage." },
  deepseek: { hint: "DeepSeek platform", about: "Billed by usage.", more: true },
  groq: { hint: "Groq console", about: "Billed by usage.", more: true },
  cerebras: { hint: "Cerebras Cloud", about: "Billed by usage.", more: true },
  fireworks: { hint: "Open models, one key", about: "Billed by usage.", more: true },
  huggingface: { hint: "Inference Providers", about: "Use a token allowed to call Inference Providers.", more: true },
  "vercel-ai-gateway": { hint: "Many brands, one key", about: "Billed by usage with your AI Gateway credits.", more: true },
  moonshotai: { hint: "Kimi models, by usage", about: "Billed by usage, separately from a Kimi plan.", more: true },
  "kimi-coding": { hint: "Your Kimi Code plan", about: "Uses your Kimi Code plan and its quotas.", more: true },
  minimax: { hint: "MiniMax platform", about: "Use a key from the international platform.", more: true },
  zai: { hint: "GLM models", about: "A Coding Plan key uses your plan’s quotas. A standard key is billed by usage.", more: true },
  xiaomi: { hint: "Xiaomi MiMo platform", about: "Billed by usage, separately from a MiMo Token Plan.", more: true },
  opencode: { hint: "Many brands, by usage", about: "Billed by usage, separately from OpenCode Go.", more: true },
  ollama: { hint: "Models on your computer", about: "Uses the models you installed with Ollama. No key, no billing." },
};
/** Nom d'usage de la clé, rappelé dans le champ où la coller, et page où la créer. */
const keys: Record<string, { name: string; url: string }> = {
  anthropic: { name: "ANTHROPIC_API_KEY", url: "https://platform.claude.com/settings/keys" },
  "opencode-go": { name: "OPENCODE_GO_API_KEY", url: "https://opencode.ai/auth" },
  openrouter: { name: "OPENROUTER_API_KEY", url: "https://openrouter.ai/settings/keys" },
  google: { name: "GEMINI_API_KEY", url: "https://aistudio.google.com/apikey" },
  xai: { name: "XAI_API_KEY", url: "https://console.x.ai" },
  mistral: { name: "MISTRAL_API_KEY", url: "https://console.mistral.ai/api-keys" },
  deepseek: { name: "DEEPSEEK_API_KEY", url: "https://platform.deepseek.com/api_keys" },
  groq: { name: "GROQ_API_KEY", url: "https://console.groq.com/keys" },
  cerebras: { name: "CEREBRAS_API_KEY", url: "https://cloud.cerebras.ai" },
  fireworks: { name: "FIREWORKS_API_KEY", url: "https://app.fireworks.ai/settings/users/api-keys" },
  huggingface: { name: "HF_TOKEN", url: "https://huggingface.co/settings/tokens" },
  "vercel-ai-gateway": { name: "AI_GATEWAY_API_KEY", url: "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys" },
  moonshotai: { name: "MOONSHOT_API_KEY", url: "https://platform.kimi.ai/console/api-keys" },
  "kimi-coding": { name: "KIMI_API_KEY", url: "https://www.kimi.com/code/console" },
  minimax: { name: "MINIMAX_API_KEY", url: "https://platform.minimax.io/console/keys" },
  zai: { name: "ZAI_API_KEY", url: "https://z.ai/manage-apikey/apikey-list" },
  xiaomi: { name: "XIAOMI_API_KEY", url: "https://platform.xiaomimimo.com/console/api-keys" },
  opencode: { name: "OPENCODE_ZEN_API_KEY", url: "https://opencode.ai/auth" },
};
/** Fournisseur moins courant et pas encore connecté : la page le garde derrière « Show … more providers ». Un accès déjà donné reste visible. */
export const isFolded = ({ id, connection }: ProviderAccess) => connection === "none" && presentation[id]?.more === true;
/**
 * Fournisseurs déconnectés depuis l'ouverture de la page ou depuis le dernier `clear`. Leur tuile reste visible, même moins courante ou hors
 * de la recherche : le focus revient à son bouton et son nouvel état s'annonce.
 */
export function useJustDisconnected(providers: readonly ProviderAccess[]): Set<string> {
  const connected = useRef(new Set<string>()), left = useRef(new Set<string>());
  for (const { id, connection } of providers) {
    if (connection !== "none") { connected.current.add(id); left.current.delete(id); }
    else if (connected.current.delete(id)) left.current.add(id);
  }
  return left.current;
}
/** La recherche lit ce que la tuile dit du fournisseur, et le nom d'usage de sa clé. */
export const matchesProvider = ({ id, name }: ProviderAccess, query: string) =>
  [id, name, presentation[id]?.hint, presentation[id]?.about, keys[id]?.name].join(" ").toLowerCase().includes(query.trim().toLowerCase());
/** Déplie ou replie les fournisseurs moins courants. Ses tuiles restent dans la page : une clé commencée n'est pas perdue. */
export function MoreProviders({ count, open, onToggle }: { count: number; open: boolean; onToggle(): void }) {
  return <button class="btn provider-more" aria-expanded={open} onClick={onToggle}>{open ? "Show fewer providers" : `Show ${count} more ${count === 1 ? "provider" : "providers"}`}</button>;
}
const connectionLabel: Record<ProviderAccess["connection"], string> = {
  oauth: "Connected", key: "Key saved", local: "Connected", environment: "Key from environment", none: "Not connected",
};
const stateLabel = ({ method, connection }: ProviderAccess) => method === "local" && connection === "environment" ? "Address from environment" : connectionLabel[connection];
const methodLabel: Record<string, string> = { browser: "In your browser", device_code: "Enter a code" };
/** Tous les niveaux d'effort, quel que soit le modèle : le moteur applique le plus proche que le modèle accepte. */
export const EFFORT_CHOICES = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export const effortLabel: Record<string, string> = {
  off: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max",
};

/**
 * Un fournisseur : son logo, son état, puis le moyen de s'y connecter ou de s'en déconnecter. `card` : une tuile à choisir, entièrement
 * cliquable tant qu'elle est fermée ; sinon une ligne des réglages. `place` est l'endroit où la connexion est enregistrée.
 */
export function Provider({ provider, step, client, place, card, onAttempt, onVerify, onUse }: {
  provider: ProviderAccess; step: AuthProgress | undefined; client: EngineClient; place?: string; card?: boolean;
  onAttempt?(pending: boolean): void; onVerify?(state: "busy" | "saved" | "failed"): void; onUse?(): void;
}) {
  const request = useRequest(client);
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [answer, setAnswer] = useState("");
  const connected = provider.connection !== "none" && provider.connection !== "environment";
  // Une connexion aboutie reste « en cours » jusqu'aux réglages qui la montrent : la tuile ne repropose pas de se connecter entre les deux.
  const signingIn = step !== undefined && step.state !== "failed" && (step.state !== "done" || provider.connection === "none");
  const input = `cle-${provider.id}`;
  // Chaque fournisseur est un groupe nommé par son nom : ses boutons « Se connecter », « Retirer »… ont un contexte.
  // Son état de connexion est un statut, annoncé quand il change.
  const nameId = useId();
  const { hint, about } = presentation[provider.id] ?? { hint: "", about: "" };
  // Le champ de clé ne se montre qu'à la demande.
  const askKey = provider.method === "key" && replacing;
  const idle = provider.connection === "none" && !signingIn;
  // Ouvrir le champ retire le bouton qui avait le focus, le fermer retire le champ : le focus suit, au clavier comme à la voix.
  // `leaving` : la personne ferme elle-même le champ. Une clé ajoutée depuis une autre fenêtre ne déplace pas son focus.
  const field = useRef<HTMLInputElement>(null), opener = useRef<HTMLButtonElement>(null), leaving = useRef(false);
  // `expected` : l'état de connexion qu'une action faite ici doit amener. D'ici là, l'élément qui a le focus peut disparaître, ou la tuile
  // changer de place, ce qui lui retire le focus dans un navigateur sans `moveBefore`. Le bouton principal le reprend, sauf s'il est parti ailleurs.
  const expected = useRef<boolean | undefined>(undefined);
  const refocus = () => { if (document.activeElement === document.body) opener.current?.focus(); };
  useEffect(() => { if (step?.state === "failed" && expected.current !== undefined) { refocus(); expected.current = undefined; } }, [step]);
  useEffect(() => {
    if (expected.current === undefined || askKey || request.busy) return;
    refocus();
    if (connected === expected.current || request.error) expected.current = undefined;
  }, [connected, signingIn, askKey, request.busy, request.error]);
  const change = async (command: "login" | "logout") => {
    expected.current = command === "login";
    if (command === "login") onAttempt?.(true);
    if (!await request.run({ type: command, provider: provider.id })) onAttempt?.(false);
  };
  useEffect(() => {
    if (replacing) field.current?.focus();
    else if (leaving.current && !askKey) {
      leaving.current = false;
      refocus();
    }
  }, [replacing, askKey]);
  const saveKey = async () => {
    if (request.busy) return;
    leaving.current = true;
    onVerify?.("busy");
    const saved = await request.run({ type: "set_key", provider: provider.id, key, ...(onVerify ? { onboard: true as const } : {}) });
    if (saved) { expected.current = true; setKey(""); setReplacing(false); }
    else leaving.current = false;
    onVerify?.(saved ? "saved" : "failed");
  };
  return (
    <div class={`provider ${card ? "card-like" : "row-like"} ${card && provider.connection !== "none" ? "on" : ""} ${card && idle && !askKey && step?.state !== "failed" && !request.error ? "pick" : ""} ${askKey || signingIn ? "open" : ""}`} role="group" aria-labelledby={nameId}>
      <div class="provider-head">
        <ProviderLogo provider={provider} />
        <div class="provider-title">
          <div class="provider-name" id={nameId}>{provider.name}</div>
          {card && idle && <div class="sub">{hint}</div>}
          {/* « Not connected » sur chaque tuile n'apprend rien à l'œil ; il reste annoncé. */}
          <div class={card && idle ? "sr-only" : `provider-state ${signingIn || provider.connection === "none" ? "" : "good"}`} role="status">
            {!signingIn && provider.connection !== "none" && <Check />}{signingIn ? "Connecting…" : stateLabel(provider)}
          </div>
        </div>
        {!card && place && <span class="pill plain">Global · {place}</span>}
        {onUse && provider.connection !== "none" && !askKey && !signingIn && <button class="btn primary" onClick={onUse}>Use this provider</button>}
        {/* Un Ollama donné par l'environnement ne se déconnecte pas ici. */}
        {(provider.method === "oauth" || (provider.method === "local" && provider.connection !== "environment")) && <button class="btn" ref={opener} disabled={signingIn ? step?.state === "done" : request.busy}
          onClick={event => {
            // « Sign in » devient « Cancel » sous le pointeur : le second clic d'un double-clic n'annule pas ce que le premier a lancé.
            if (event.detail > 1) return;
            if (signingIn) { onAttempt?.(false); void request.run({ type: "login_cancel" }); }
            else void change(connected ? "logout" : "login");
          }}>
          {signingIn ? "Cancel" : connected ? "Disconnect" : step?.state === "failed" ? "Try again" : provider.method === "local" ? "Connect" : "Sign in"}
        </button>}
        {/* Un seul bouton pour les deux états : l'accusé peut arriver avant la connexion, et le bouton garde alors le focus. */}
        {provider.method === "key" && !askKey && <button class="btn" ref={opener} onClick={() => setReplacing(true)}>{connected ? "Replace key" : "Add a key"}</button>}
        {provider.method === "key" && !askKey && connected && <button class="btn" disabled={request.busy} onClick={() => change("logout")}>Remove</button>}
      </div>
      {card && about && (askKey || (provider.method !== "key" && provider.connection === "none")) && <p class="sub provider-about">{about}</p>}
      {askKey && (
        <div class="provider-form">
          <label class="sr-only" for={input}>API key {provider.name}</label>
          <input id={input} ref={field} class="field grow-wide" type="password" autocomplete="off" spellcheck={false} value={key} placeholder={`Paste your ${keys[provider.id]?.name ?? "API key"}`}
            onInput={event => setKey(event.currentTarget.value)} onKeyDown={event => { if (event.key === "Enter" && key.trim()) void saveKey(); }} />
          <button class="btn primary" disabled={!key.trim() || request.busy} onClick={saveKey}>{request.busy ? "Verifying…" : "Verify"}</button>
          <button class="btn" disabled={request.busy} onClick={() => { leaving.current = true; setReplacing(false); setKey(""); }}>Cancel</button>
          {keys[provider.id] && <a class="link provider-create" href={keys[provider.id]!.url} target="_blank" rel="noopener noreferrer">Create a key</a>}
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

/** `off` : libellé du choix « off », pour un réglage qui se coupe. */
export function ModelSelect({ id, value, settings, disabled, empty, off, onChange }: {
  id: string; value: string; settings: Settings; disabled?: boolean; empty?: string; off?: string; onChange(model: string): void;
}) {
  const models = usableModels(settings);
  const providers = [...new Set(models.map(model => model.provider))];
  return (
    <select id={id} class="chip select" value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      {empty !== undefined && <option value="">{empty}</option>}
      {off !== undefined && <option value="off">{off}</option>}
      {/* Le choix enregistré reste visible quand son fournisseur n'est plus connecté ou que le catalogue ne le connaît plus. */}
      {value && !(value === "off" && off !== undefined) && !models.some(model => model.id === value) && <option value={value}>{value.slice(value.indexOf("/") + 1)} ({settings.models.some(model => model.id === value) ? "not connected" : "unavailable"})</option>}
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
