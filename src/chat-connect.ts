import type { AuthInteraction } from "@earendil-works/pi-ai";
import { AgentRunError } from "./agent-run.ts";
import type { ChatUI } from "./chat-ui.ts";
import type { ProviderAccess } from "./models.ts";

/** Ce qu'il faut pour connecter un fournisseur depuis le terminal : l'accès local l'offre directement, un moteur rattaché par son protocole. */
export interface ConnectAccess {
  /** Connexions sans clé acceptées, dont celles que `providers` ne propose pas (`openai-codex`). */
  logins: readonly string[];
  providers(): Promise<readonly ProviderAccess[]>;
  login(provider: string, interaction: AuthInteraction & { signal: AbortSignal }): Promise<void>;
  /** Vérifie la clé auprès du fournisseur puis l'enregistre ; une clé refusée n'est pas gardée. */
  saveKey(provider: string, key: string): Promise<void>;
  forget(provider: string): Promise<void>;
}

/** Ce qu'il faut savoir avant de coller une clé, et la page où la créer. */
const KEYS: Record<string, { about: string; url: string }> = {
  anthropic: { about: "Use a key scoped to one workspace. Billed by usage, separately from a Claude subscription.", url: "https://platform.claude.com/settings/keys" },
  "opencode-go": { about: "Uses your OpenCode Go plan. Also runs typed decisions.", url: "https://opencode.ai/auth" },
  openrouter: { about: "Billed by usage with your OpenRouter credits.", url: "https://openrouter.ai/settings/keys" },
  google: { about: "Separate from a Gemini subscription.", url: "https://aistudio.google.com/apikey" },
  xai: { about: "Billed by usage, separately from a Grok or X subscription.", url: "https://console.x.ai" },
  mistral: { about: "Billed by usage.", url: "https://console.mistral.ai/api-keys" },
  deepseek: { about: "Billed by usage.", url: "https://platform.deepseek.com/api_keys" },
  groq: { about: "Billed by usage.", url: "https://console.groq.com/keys" },
  cerebras: { about: "Billed by usage.", url: "https://cloud.cerebras.ai" },
  fireworks: { about: "Billed by usage.", url: "https://app.fireworks.ai/settings/users/api-keys" },
  huggingface: { about: "Use a token allowed to call Inference Providers.", url: "https://huggingface.co/settings/tokens" },
  "vercel-ai-gateway": { about: "Billed by usage with your AI Gateway credits.", url: "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys" },
  moonshotai: { about: "Billed by usage, separately from a Kimi plan.", url: "https://platform.kimi.ai/console/api-keys" },
  "kimi-coding": { about: "Uses your Kimi Code plan and its quotas.", url: "https://www.kimi.com/code/console" },
  minimax: { about: "Use a key from the international platform.", url: "https://platform.minimax.io/console/keys" },
  zai: { about: "A Coding Plan key uses your plan’s quotas. A standard key is billed by usage.", url: "https://z.ai/manage-apikey/apikey-list" },
  xiaomi: { about: "Billed by usage, separately from a MiMo Token Plan.", url: "https://platform.xiaomimimo.com/console/api-keys" },
  opencode: { about: "Billed by usage, separately from OpenCode Go.", url: "https://opencode.ai/auth" },
};
const CONNECTION = { oauth: "connected", key: "connected with a key", local: "connected", environment: "key from the environment", none: "" } as const;
const CONNECT = { oauth: "sign in with your subscription", key: "paste an API key", local: "use the models you installed, no key" } as const;

function describe({ method, connection }: ProviderAccess): string {
  return method === "local" && connection === "environment" ? "address from the environment" : CONNECTION[connection] || CONNECT[method];
}

/** Le fournisseur demandé, sinon celui choisi dans la liste ; rien si la personne ferme la liste. */
async function pick(ui: ChatUI, access: ConnectAccess, command: string, title: string, requested: string,
  offer: (provider: ProviderAccess) => boolean): Promise<{ id: string; name: string; method: ProviderAccess["method"] } | undefined> {
  const providers = await access.providers();
  const accepted = [...new Set([...access.logins, ...providers.map(({ id }) => id)])];
  const offered = providers.filter(offer);
  if (!requested && !offered.length) { ui.note("No provider is connected. Use /login to connect one."); return; }
  const id = requested || await ui.choose({ title, /* Au-delà de douze, la liste défile : on la filtre en tapant un nom. */ filter: offered.length > 12, items: offered.map(provider => ({ value: provider.id, label: provider.name, description: describe(provider) })) });
  if (!id) return;
  if (!accepted.includes(id)) throw new AgentRunError(`Usage: ${command} [${accepted.join("|")}]`);
  const provider = providers.find(item => item.id === id);
  return { id, name: provider?.name ?? "ChatGPT", method: provider?.method ?? "oauth" };
}

/** Connecte un fournisseur et rend son identifiant, ou rien si la connexion n'a pas abouti. La raison est alors déjà affichée. */
export async function connectProvider(ui: ChatUI, access: ConnectAccess, requested: string, signal: AbortSignal): Promise<string | undefined> {
  if (/\s/.test(requested)) throw new AgentRunError("Do not type a key on the command line. Use /login and the provider name, then paste the key in the box.");
  const provider = await pick(ui, access, "/login", "Connect a provider", requested, () => true);
  if (!provider) return;
  const { id, name } = provider;
  if (provider.method === "key") {
    const key = await ui.promptSecret({ title: `Paste your ${name} API key`, ...KEYS[id], signal });
    if (!key) { ui.note("Login cancelled."); return; }
    ui.note(`Checking the ${name} key…`);
    await access.saveKey(id, key);
    signal.throwIfAborted();
    ui.note(`Connected to ${name} (${id}). Use /model to choose a model.`);
    return id;
  }
  if (provider.method === "local") {
    ui.note(`Looking for ${name}…`);
    await access.login(id, { signal, prompt: prompt => ui.promptLogin(prompt, signal), notify() {} });
    signal.throwIfAborted();
    ui.note(`Connected to ${name} (${id}). Use /model to choose a model.`);
    return id;
  }
  const login = new AbortController(), stop = AbortSignal.any([signal, login.signal]);
  ui.beginLogin(() => login.abort(), name);
  try {
    await access.login(id, { signal: stop, prompt: prompt => ui.promptLogin(prompt, stop),
      notify(event) {
        if (event.type === "auth_url") ui.showLoginUrl(event.url);
        else if (event.type === "device_code") ui.showLoginUrl(event.verificationUri, event.userCode);
        else ui.note([event.message, ...(event.type === "info" ? (event.links ?? []).map(link => `${link.label ?? "Link"}: ${link.url}`) : [])].join("\n"));
      } });
    stop.throwIfAborted();
    ui.note(`Connected to ${name} (${id}). Use /model to choose a model. Usage counts toward your subscription limits.`);
    return id;
  } catch (error) {
    signal.throwIfAborted();
    ui.note(login.signal.aborted ? "Login cancelled." : error instanceof AgentRunError ? error.message
      : id === "github-copilot" ? "Login failed. Check your network and that your GitHub account has GitHub Copilot, then retry /login github-copilot."
      : "Login failed. Check your network, ChatGPT authorization and port 1455 availability, then retry /login.");
    return;
  } finally { ui.endLogin(); }
}

export async function disconnectProvider(ui: ChatUI, access: ConnectAccess, requested: string): Promise<string | undefined> {
  const provider = await pick(ui, access, "/logout", "Disconnect a provider", requested, ({ connection }) => connection !== "none" && connection !== "environment");
  if (!provider) return;
  await access.forget(provider.id);
  ui.note(`Disconnected (${provider.id}).`);
  return provider.id;
}
