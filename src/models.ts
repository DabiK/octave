import { catalogLimits, codexCatalog } from "./context-catalog.ts";
import type { ContextLimits } from "./context-budget.ts";
import { createHash } from "node:crypto";
import { clampThinkingLevel, createModels, envApiKeyAuth, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, Provider, CredentialStore, AuthInteraction, LoginOptions,
  ClassifierApi, ClassifierContext, ClassifierModel, ClassifierOptions, ClassifierResult } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { cerebrasProvider } from "@earendil-works/pi-ai/providers/cerebras";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { fireworksProvider } from "@earendil-works/pi-ai/providers/fireworks";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { groqProvider } from "@earendil-works/pi-ai/providers/groq";
import { huggingfaceProvider } from "@earendil-works/pi-ai/providers/huggingface";
import { kimiCodingProvider } from "@earendil-works/pi-ai/providers/kimi-coding";
import { minimaxProvider } from "@earendil-works/pi-ai/providers/minimax";
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { vercelAIGatewayProvider } from "@earendil-works/pi-ai/providers/vercel-ai-gateway";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { xiaomiProvider } from "@earendil-works/pi-ai/providers/xiaomi";
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai";
import { AgentRunError } from "./agent-run.ts";
import { CHATGPT_LOGINS } from "./model-auth.ts";
import { ProviderUsageMeter, UsageEndpoint, meterStream } from "./provider-usage.ts";
import type { ProviderUsage } from "./provider-usage.ts";
import { DEFAULT_PROVIDER_RETRY } from "./model-retry.ts";
import type { ProviderRetry } from "./model-retry.ts";
import { createOllama } from "./ollama.ts";
import type { OllamaEnvironment } from "./ollama.ts";
import { shellFetch } from "./shell-headers.ts";

export const DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash";
/** Modèle de décision de `decide` quand l'agent n'en nomme pas. Un modèle de décision ne conduit jamais un agent. */
export const DEFAULT_DECISION_MODEL = "opencode-go/jev-1.14";
/** Modèle que `advise` interroge quand ni la session ni le lancement n'en choisissent un autre. */
export const DEFAULT_ADVISOR_MODEL = "openai/gpt-6.3-astra";
/** Modèle proposé à la première connexion d'un fournisseur. Le premier accueil peut le présélectionner ; il reste modifiable.
 *  Ollama n'en a pas : ses modèles sont ceux que la personne a installés. */
export const SUGGESTED_MODELS: Readonly<Record<Exclude<(typeof PROVIDERS)[number]["id"], "ollama">, string>> = {
  openai: "openai/gpt-6.2-sol", anthropic: "anthropic/claude-opus-5-6", "opencode-go": DEFAULT_MODEL,
  openrouter: "openrouter/deepseek/deepseek-v4.1-flash", google: "google/gemini-4-argon", xai: "xai/grok-4.7", mistral: "mistral/mistral-large-4",
  // Pour ceux-ci, le modèle que Pi prend par défaut chez le même fournisseur.
  deepseek: "deepseek/deepseek-v4-pro", groq: "groq/openai/gpt-oss-120b", cerebras: "cerebras/gpt-oss-120b", fireworks: "fireworks/accounts/fireworks/models/kimi-k3",
  huggingface: "huggingface/moonshotai/Kimi-K2.7-Code", "vercel-ai-gateway": "vercel-ai-gateway/zai/glm-5.3", moonshotai: "moonshotai/kimi-k2.7-code",
  "kimi-coding": "kimi-coding/kimi-for-coding", minimax: "minimax/MiniMax-M3", zai: "zai/glm-5.3", xiaomi: "xiaomi/mimo-v2.6-pro", opencode: "opencode/kimi-k3.1-pro",
  "github-copilot": "github-copilot/gpt-6.2-sol",
};
/** Sol reste le choix OpenAI sans confirmation du catalogue de l’abonnement. */
export const CHATGPT_MODEL = "openai/gpt-6.3-astra";
/** Ne pas substituer une option premium au modèle de forfait. Les Sol de repli existent chez Copilot,
 * pas forcément sur le compte : la liste donnée par Pi reste prioritaire. */
export function suggestedModel(provider: string, connected: ReadonlySet<string>, chatGPT = false): string | undefined {
  if (provider === "openai" && chatGPT && connected.has(CHATGPT_MODEL)) return CHATGPT_MODEL;
  const preferred = Object.hasOwn(SUGGESTED_MODELS, provider) ? SUGGESTED_MODELS[provider as keyof typeof SUGGESTED_MODELS] : undefined;
  if (provider === "github-copilot" && preferred && !connected.has(preferred)) {
    return ["github-copilot/gpt-6.1-sol", "github-copilot/gpt-6-sol"].find(id => connected.has(id));
  }
  return preferred;
}
export const REQUESTED_THINKING_LEVEL = "medium";
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Tarif du catalogue, en dollars par million de jetons. Absent s'il est nul ou inconnu : un prix de zéro ne dit rien de la force d'un modèle. */
export function listPrice({ cost }: Model<Api>): { input: number; output: number } | undefined {
  return cost.input > 0 && cost.output > 0 ? { input: cost.input, output: cost.output } : undefined;
}

/** Common policy for the principal, children and compaction-enabled agents. */
export function thinkingPolicy(model: Model<Api>, requested: ModelThinkingLevel = REQUESTED_THINKING_LEVEL) {
  const effectiveThinkingLevel = clampThinkingLevel(model, requested);
  const supportedThinkingLevels = getSupportedThinkingLevels(model);
  return {
    requestedThinkingLevel: requested,
    effectiveThinkingLevel,
    supportedThinkingLevels,
    thinkingLimitation: effectiveThinkingLevel === requested ? null
      : `${requested} is unavailable for ${model.provider}/${model.id}. ${requested === "max" ? "Highest level supported by Pi" : "Level selected by Pi"}: ${effectiveThinkingLevel} (supported levels: ${supportedThinkingLevels.join(", ")}).`,
  };
}

export interface ModelAccess {
  prepareContext?(provider: string, signal?: AbortSignal): Promise<void>;
  contextLimits?(model: Model<Api>): ContextLimits | undefined;
  /** Optional subscription windows for automatic delegation. */
  providerUsage?(): ProviderUsage;
  readProviderUsage?(): Promise<ProviderUsage>;
  /** Modèle de chat, seul capable de conduire un agent. Un modèle de décision est refusé avec un message explicite. */
  resolve(selector: string, options?: { requireAuth?: boolean }): Model<Api>;
  /** Modèles de chat seulement. */
  list(options?: { configuredOnly?: boolean }): readonly Model<Api>[];
  /** Chat models eligible with the current credentials, including provider-specific restrictions. */
  availableWorkers?(provider?: string, signal?: AbortSignal): Promise<readonly Model<Api>[]>;
  /** Modèle de décision (`provider/id` obligatoire) pour `decide`. Un modèle de chat est refusé avec un message explicite. */
  resolveClassifier(selector: string, options?: { requireAuth?: boolean }): ClassifierModel<ClassifierApi>;
  /** Modèles de décision ; avec `configuredOnly`, ceux que l'accès réel ouvre (une connexion ChatGPT masque ceux d'OpenAI). */
  listClassifiers(options?: { configuredOnly?: boolean; signal?: AbortSignal }): Promise<readonly ClassifierModel<ClassifierApi>[]>;
  /** Un appel au modèle de décision, compté dans `providerUsage()` comme le chat. Ne rejette pas : une erreur arrive en `stopReason: "error"`. */
  classify(model: ClassifierModel<ClassifierApi>, context: ClassifierContext, options?: ClassifierOptions): Promise<ClassifierResult>;
  stream: StreamFn;
  /** Change à chaque connexion, déconnexion ou clé enregistrée du fournisseur, y compris depuis une autre session. */
  credentialVersion?(provider: string): string;
}

type ModelEnvironment = Partial<Record<(typeof KEY_ACCESS)[keyof typeof KEY_ACCESS]["env"][number], string>> & OllamaEnvironment;

export interface ModelAccessCheck {
  state: "verified" | "unverified" | "denied" | "missing";
  note?: string;
}

export interface ManagedModelAccess extends ModelAccess {
  initialize(signal?: AbortSignal): Promise<void>;
  /** Seulement au premier choix automatique : le compte ChatGPT direct référence-t-il Astra ? */
  initialChatGPT?(signal: AbortSignal): Promise<boolean>;
  verifyAccess(model: Model<Api>, signal: AbortSignal): Promise<ModelAccessCheck>;
  /** Fournisseurs que `login` accepte ; le mode ChatGPT en accepte moins. Absent : `LOGIN_PROVIDERS`. */
  logins?: readonly string[];
  login(provider: string, interaction: AuthInteraction): Promise<void>;
  logout(provider: string, signal?: AbortSignal): Promise<void>;
  /** Enregistre une clé API dans le stockage Harness, pour les fournisseurs de méthode `key` : chez openai, elle remplacerait la connexion ChatGPT. */
  setKey(provider: string, key: string, signal?: AbortSignal): Promise<void>;
  /** Interroge le fournisseur avec une clé sans rien enregistrer. */
  probeKey(provider: string, key: string, signal?: AbortSignal): Promise<ModelAccessCheck["state"]>;
  /** Retire la connexion ou la clé enregistrée d'un fournisseur ; une clé d'environnement reste active. */
  forget(provider: string, signal?: AbortSignal): Promise<void>;
  /** D'où vient l'accès de chaque fournisseur, sans jamais rendre de secret. */
  providers(signal?: AbortSignal): Promise<ProviderAccess[]>;
  /** Limites vues dans les en-têtes des réponses et consommation par modèle, depuis la création de cet accès. Aucun appel réseau. */
  providerUsage(): ProviderUsage;
  /**
   * La même lecture, plus les fenêtres d'OpenCode Go quand son accès est configuré : une requête à son point d'usage avec la clé détenue,
   * au plus une par minute. Aucun autre fournisseur n'est interrogé. Ne lève pas : un échec devient une raison dans `quota`.
   */
  readProviderUsage(): Promise<ProviderUsage>;
}

export interface ProviderAccess {
  id: string;
  name: string;
  /** Moyen proposé pour se connecter depuis une interface. */
  method: "oauth" | "key" | "local";
  connection: "oauth" | "key" | "local" | "environment" | "none";
}
/** Fournisseurs proposés aux interfaces. ChatGPT n'a qu'une entrée, `openai` ; `openai-codex` reste résolu pour les sessions qui le nomment.
 *  L'ordre est celui des listes : le terminal en montre douze à la fois, les plus courants d'abord. */
export const PROVIDERS = [{ id: "openai", name: "ChatGPT", method: "oauth" }, { id: "anthropic", name: "Claude", method: "key" },
  { id: "opencode-go", name: "OpenCode Go", method: "key" }, { id: "openrouter", name: "OpenRouter", method: "key" },
  { id: "google", name: "Gemini", method: "key" }, { id: "xai", name: "Grok", method: "key" }, { id: "mistral", name: "Mistral", method: "key" },
  { id: "github-copilot", name: "GitHub Copilot", method: "oauth" }, { id: "ollama", name: "Ollama", method: "local" },
  { id: "deepseek", name: "DeepSeek", method: "key" }, { id: "groq", name: "Groq", method: "key" }, { id: "cerebras", name: "Cerebras", method: "key" },
  { id: "fireworks", name: "Fireworks", method: "key" }, { id: "huggingface", name: "Hugging Face", method: "key" },
  { id: "vercel-ai-gateway", name: "Vercel AI Gateway", method: "key" }, { id: "moonshotai", name: "Moonshot AI", method: "key" },
  { id: "kimi-coding", name: "Kimi For Coding", method: "key" }, { id: "minimax", name: "MiniMax", method: "key" }, { id: "zai", name: "Z.AI", method: "key" },
  { id: "xiaomi", name: "Xiaomi MiMo", method: "key" }, { id: "opencode", name: "OpenCode Zen", method: "key" }] as const;
/** Connexions sans clé que `/login` ouvre : les abonnements, et Ollama. Le mode ChatGPT ne garde que `CHATGPT_LOGINS`. */
export const LOGIN_PROVIDERS: readonly string[] = [...CHATGPT_LOGINS, "github-copilot", "ollama"];

/**
 * « Vérifier » tient parole : une clé que le fournisseur refuse n'est pas enregistrée et ne remplace rien.
 * Sans réseau, la clé est gardée, non vérifiée.
 */
export async function saveCheckedKey(access: Pick<ManagedModelAccess, "probeKey" | "setKey">, provider: string, key: string, signal?: AbortSignal): Promise<void> {
  if (await access.probeKey(provider, key, signal) === "denied") throw new AgentRunError(`The provider rejected the key. It was not saved.${provider === "anthropic" ? " If the key is correct, check that it is scoped to one workspace." : ""}`);
  await access.setKey(provider, key, signal);
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });
/**
 * Accès par clé d'API : `env`, les variables lues par priorité, et `probe`, la lecture qui vérifie une clé sans inférence.
 * `denied` liste les statuts qui refusent la clé. Une clé ne part jamais vers un autre fournisseur que le sien.
 */
const KEY_ACCESS = {
  openai: { env: ["OPENAI_API_KEY"], probe: { url: "https://api.openai.com/v1/models", headers: bearer, denied: [401, 403] } },
  "opencode-go": { env: ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"], probe: { url: "https://opencode.ai/inference/go/openai/v1/models", headers: bearer, denied: [401, 403] } },
  // 400 : clé valable pour toute l'organisation. Chaque appel devrait nommer un espace de travail, ce que Pi ne fait pas.
  anthropic: { env: ["ANTHROPIC_API_KEY"], probe: { url: "https://api.anthropic.com/v1/models",
    headers: (key: string) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }), denied: [400, 401, 403] } },
  // Le catalogue d'OpenRouter est public et répond 200 à n'importe quelle clé : seule la description de la clé la vérifie.
  openrouter: { env: ["OPENROUTER_API_KEY"], probe: { url: "https://openrouter.ai/api/v1/key", headers: bearer, denied: [401, 403] } },
  // Google et xAI répondent 400 à une clé inconnue.
  google: { env: ["GEMINI_API_KEY"], probe: { url: "https://generativelanguage.googleapis.com/v1beta/models",
    headers: (key: string) => ({ "x-goog-api-key": key }), denied: [400, 401, 403] } },
  xai: { env: ["XAI_API_KEY"], probe: { url: "https://api.x.ai/v1/models", headers: bearer, denied: [400, 401, 403] } },
  mistral: { env: ["MISTRAL_API_KEY"], probe: { url: "https://api.mistral.ai/v1/models", headers: bearer, denied: [401, 403] } },
  // Seul 401 refuse la clé chez les suivants. Groq répond 403 à toute clé depuis un réseau qu'il bloque, et une clé restreinte peut ne pas lire le catalogue.
  deepseek: { env: ["DEEPSEEK_API_KEY"], probe: { url: "https://api.deepseek.com/models", headers: bearer, denied: [401] } },
  groq: { env: ["GROQ_API_KEY"], probe: { url: "https://api.groq.com/openai/v1/models", headers: bearer, denied: [401] } },
  cerebras: { env: ["CEREBRAS_API_KEY"], probe: { url: "https://api.cerebras.ai/v1/models", headers: bearer, denied: [401] } },
  fireworks: { env: ["FIREWORKS_API_KEY"], probe: { url: "https://api.fireworks.ai/inference/v1/models", headers: bearer, denied: [401] } },
  // Le catalogue de Hugging Face répond 200 à n'importe quelle clé : seule la description du compte la vérifie. Ceux de Vercel et d'OpenCode Zen
  // se lisent sans clé, mais répondent 401 à une clé fausse (mesuré le 30 décembre 2026 avec quatre formes de clé).
  huggingface: { env: ["HF_TOKEN"], probe: { url: "https://huggingface.co/api/whoami-v2", headers: bearer, denied: [401] } },
  "vercel-ai-gateway": { env: ["AI_GATEWAY_API_KEY"], probe: { url: "https://ai-gateway.vercel.sh/v1/models", headers: bearer, denied: [401] } },
  moonshotai: { env: ["MOONSHOT_API_KEY"], probe: { url: "https://api.moonshot.ai/v1/models", headers: bearer, denied: [401] } },
  "kimi-coding": { env: ["KIMI_API_KEY"], probe: { url: "https://api.kimi.com/coding/v1/models", headers: bearer, denied: [401] } },
  minimax: { env: ["MINIMAX_API_KEY"], probe: { url: "https://api.minimax.io/v1/models", headers: bearer, denied: [401] } },
  zai: { env: ["ZAI_API_KEY"], probe: { url: "https://api.z.ai/api/coding/paas/v4/models", headers: bearer, denied: [401] } },
  xiaomi: { env: ["XIAOMI_API_KEY"], probe: { url: "https://api.xiaomimimo.com/v1/models", headers: bearer, denied: [401] } },
  opencode: { env: ["OPENCODE_ZEN_API_KEY"], probe: { url: "https://opencode.ai/inference/openai/v1/models", headers: bearer, denied: [401] } },
} as const;
interface KeyAccess { env: readonly string[]; probe: { url: string; headers(key: string): Record<string, string>; denied: readonly number[] } }
const keyAccess = (provider: string): KeyAccess | undefined => Object.hasOwn(KEY_ACCESS, provider) ? KEY_ACCESS[provider as keyof typeof KEY_ACCESS] : undefined;
const providerName = (id: string): string => PROVIDERS.find(provider => provider.id === id)?.name ?? id;
async function probeAccess(provider: string, key: string, signal: AbortSignal): Promise<"verified" | "unverified" | "denied"> {
  const probe = keyAccess(provider)?.probe;
  if (!probe) return "unverified";
  const response = await fetch(probe.url, { signal, redirect: "error", headers: probe.headers(key) });
  void response.body?.cancel().catch(() => {});
  return probe.denied.includes(response.status) ? "denied" : response.ok ? "verified" : "unverified";
}
/** Jeton d'abonnement Claude : Pi le reconnaît à ce préfixe et passerait en mode abonnement, qu'Octave ne propose pas. */
const subscriptionToken = (key: string) => key.includes("sk-ant-oat");
/** Clé prête à l'emploi, ou refus : seuls les fournisseurs de méthode `key` en acceptent une. */
function savedKey(provider: string, key: string): string {
  const accepted = PROVIDERS.filter(item => item.method === "key").map(item => item.id as string);
  if (!accepted.includes(provider)) throw new AgentRunError(`Only ${new Intl.ListFormat("en").format(accepted)} accept a saved key.`);
  const value = key.trim();
  // Hors ASCII imprimable, la clé ne peut pas partir dans un en-tête.
  if (value.length < 12 || /[^\x21-\x7e]/.test(value)) throw new AgentRunError("Invalid API key.");
  if (provider === "anthropic" && subscriptionToken(value)) throw new AgentRunError("This is a Claude subscription token, not an API key. Create an API key in the Claude Console.");
  return value;
}

/** Tarif par lot d'OpenRouter et de Vercel, servi par leur API asynchrone : ces variantes ne sont pas proposées, mais un modèle nommé se résout. */
const batchOnly = (model: Model<Api>) => (model.provider === "openrouter" && model.id.endsWith(":batch"))
  || (model.provider === "vercel-ai-gateway" && model.id.endsWith("-batch"));
/** Pi lit la même variable pour OpenCode Zen et OpenCode Go. Zen a ici la sienne : une clé posée pour Go n'ouvre pas des modèles payés à l'usage. */
const zenProvider = () => ({ ...opencodeProvider(), auth: { apiKey: envApiKeyAuth("OpenCode Zen API key", [...KEY_ACCESS.opencode.env]) } });

/** No global Pi/Codex auth is read. CLI callers explicitly supply the Harness store. */
export function createModelAccess(environment: ModelEnvironment = {}, options: { credentials?: CredentialStore; account?(provider: string): string | undefined; login?: LoginOptions; oauthOnly?: boolean;
  /** Modèles de chat que la connexion Copilot enregistrée ouvre ; `undefined` si elle ne les nomme pas. */
  copilotModels?(): readonly string[] | undefined;
  /** Essais du transport de Pi et attente maximale qu'il accepte d'un `retry-after` ; par défaut `DEFAULT_PROVIDER_RETRY`. */
  retry?: Partial<ProviderRetry>;
  /** Pour les tests : transport des catalogues OpenAI et Codex. */
  catalogFetch?: typeof fetch;
  /** Pour les tests : transport et horloge du point d'usage d'OpenCode Go. */
  usage?: { fetch?: typeof fetch; now?: () => number } } = {}): ManagedModelAccess {
  // Seules ces clés sont transmises à Pi, sous le nom qu'il attend (le dernier de `env`) : ni jeton d'abonnement Claude, ni fédération d'identité.
  const claudeKey = environment.ANTHROPIC_API_KEY?.trim();
  const environmentKeys = Object.entries(KEY_ACCESS).flatMap(([provider, { env }]) => {
    const key = env.map(name => environment[name]?.trim()).find(Boolean);
    return key && !(provider === "anthropic" && subscriptionToken(key)) ? [{ provider, name: env.at(-1)!, key }] : [];
  });
  const keys = new Map<string, string>(environmentKeys.map(({ name, key }) => [name, key]));
  const models = createModels({ credentials: options.credentials,
    authContext: { env: async name => keys.get(name), fileExists: async () => false } });
  models.setProvider(openaiProvider());
  models.setProvider(openaiCodexProvider());
  models.setProvider(opencodeGoProvider());
  models.setProvider(anthropicProvider());
  models.setProvider(openrouterProvider());
  models.setProvider(googleProvider());
  models.setProvider(xaiProvider());
  models.setProvider(mistralProvider());
  for (const provider of [deepseekProvider, groqProvider, cerebrasProvider, fireworksProvider, huggingfaceProvider, vercelAIGatewayProvider, moonshotaiProvider,
    kimiCodingProvider, minimaxProvider, zaiProvider, xiaomiProvider, zenProvider]) models.setProvider(provider() as Provider);
  models.setProvider(githubCopilotProvider());
  const ollama = createOllama(options.oauthOnly ? {} : environment);
  models.setProvider(ollama.provider);
  // Lu à chaque appel : la ligne de commande fixe ce réglage après la création de l'accès.
  const retry = (): ProviderRetry => ({ ...DEFAULT_PROVIDER_RETRY, ...options.retry });
  const meter = new ProviderUsageMeter(options.account
    ? () => createHash("sha256").update(options.account?.("openai") ?? "").digest("hex")
    : undefined);
  const credentialVersion = (provider: string) => createHash("sha256").update(`${meter.generation(provider)} ${options.account?.(provider) ?? ""}`).digest("hex");
  // Jamais de jeton ni de catalogue sur disque. Un changement de connexion invalide immédiatement la capacité.
  const contexts = new Map<string, { version: string; method?: string; rows?: Awaited<ReturnType<typeof codexCatalog>> }>();
  async function prepareContext(provider: string, signal?: AbortSignal) {
    if (provider !== "openai" && provider !== "openai-codex") return;
    const version = credentialVersion(provider);
    if (contexts.get(provider)?.version === version) return;
    const probe = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(3000)]);
    try {
      const method = (await models.checkAuth(provider, { signal: probe }))?.type;
      let rows;
      if (provider === "openai-codex" && method === "oauth") {
        const account = options.account?.(provider);
        if (!account) return;
        const auth = await models.getAuth(provider, { signal: probe });
        if (auth?.source !== "OAuth" || !auth.auth.apiKey || version !== credentialVersion(provider)) return;
        rows = await codexCatalog(options.catalogFetch ?? fetch, auth.auth.apiKey, account, probe);
      }
      if (version === credentialVersion(provider)) contexts.set(provider, { version, method, rows });
    } catch { signal?.throwIfAborted(); } // Un catalogue indisponible ne doit jamais empêcher un tour.
  }
  function contextLimits(model: Model<Api>) {
    const entry = contexts.get(model.provider);
    const active = entry && entry.version === credentialVersion(model.provider) ? entry : undefined;
    return catalogLimits(model, active?.method, active?.rows);
  }
  // Pi émet ici un jeton direct pour la ressource https://api.openai.com/v1. Le flux historique
  // openai-codex ne partage ni cette ressource ni ce contrôle. Aucun renouvellement ni clé de rechange.
  async function initialChatGPT(signal: AbortSignal): Promise<boolean> {
    const model = models.getModel("openai", CHATGPT_MODEL.slice("openai/".length));
    if (!model || model.api !== "openai-responses" || model.baseUrl !== "https://api.openai.com/v1"
        || KEY_ACCESS.openai.probe.url !== `${model.baseUrl}/models` || !options.credentials) return false;
    const probe = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
    const stored = await options.credentials.read("openai", { signal });
    if (stored?.type !== "oauth" || !stored.clientId || !stored.access || !(stored.expires > Date.now())
        || !Array.isArray(stored.scopes) || !stored.scopes.includes("chatgpt.tokens.use.direct")) return false;
    let listed = false;
    try {
      const response = await (options.catalogFetch ?? fetch)(KEY_ACCESS.openai.probe.url, {
        signal: probe, redirect: "error", headers: bearer(stored.access),
      });
      if (response.ok && !response.redirected) {
        const body = await response.json() as { object?: unknown; data?: unknown };
        listed = body?.object === "list" && Array.isArray(body.data) && body.data.some(row => row?.object === "model" && row.id === model.id);
      } else void response.body?.cancel().catch(() => {});
    } catch { signal.throwIfAborted(); } // Une réponse incertaine laisse Sol, sans exposer d’erreur ni de jeton.
    const current = await options.credentials.read("openai", { signal });
    if (current?.type !== "oauth" || current.clientId !== stored.clientId || current.access !== stored.access)
      throw new AgentRunError("Connection changed. Choose a provider again.");
    return listed && !probe.aborted && current.expires > Date.now();
  }
  // OpenAI n'a pas de point d'usage officiel documenté : seul OpenCode Go est interrogé.
  const goUsage = new UsageEndpoint({ ...options.usage, key: async signal => (await models.getAuth("opencode-go", { signal }))?.auth.apiKey });
  const configured = new Set<string>(environmentKeys.map(({ provider }) => provider));
  if (environment.OLLAMA_HOST?.trim() && !options.oauthOnly) configured.add("ollama");
  const logins = options.oauthOnly ? CHATGPT_LOGINS : LOGIN_PROVIDERS;
  /** Modèles des fournisseurs connectés. Le compte Copilot n'en ouvre qu'une partie, que Pi range avec la connexion et relit à chaque renouvellement. */
  const reachable = (): ((model: Model<Api>) => boolean) => {
    const copilot = configured.has("github-copilot") ? options.copilotModels?.() : undefined;
    return model => configured.has(model.provider) && (model.provider !== "github-copilot" || !copilot || copilot.includes(model.id));
  };
  function requireAuth(provider: string): void {
    if (!models.getProvider(provider)) {
      throw new AgentRunError(`Provider ${provider} is not configured. Supported providers: ${models.getProviders().map(({ id }) => id).sort().join(", ")}.`);
    }
    if (configured.has(provider)) return;
    const chatGPT = CHATGPT_LOGINS.includes(provider);
    if (options.oauthOnly) throw new AgentRunError(chatGPT ? `ChatGPT access is not configured. Use /login ${provider}.`
      : "ChatGPT mode. Use /login openai followed by /model.");
    if (provider === "github-copilot") throw new AgentRunError("GitHub Copilot is not connected. Use /login github-copilot in chat or sign in from the web settings.");
    if (provider === "ollama") throw new AgentRunError("Ollama is not connected. Use /login ollama in chat or connect it from the web settings.");
    const variable = keyAccess(provider)?.env[0];
    const missing = provider === "opencode-go" ? "Missing OPENCODE_GO_API_KEY or OPENCODE_API_KEY for opencode-go."
      : provider === "openai" ? "OPENAI_API_KEY is missing and no ChatGPT account is connected for openai."
      : provider === "openai-codex" ? "No ChatGPT account connected for openai-codex."
      : `${variable} is missing${provider === "anthropic" && claudeKey ? " or holds a subscription token" : ""} and no ${providerName(provider)} API key is saved for ${provider}.`;
    const action = provider === "opencode-go" ? "Set your Go API key or use /login openai followed by /model to select OpenAI."
      : chatGPT ? `Use /login ${provider} in chat.` : `Set ${variable} or save a key in the web settings.`;
    throw new AgentRunError(`${missing} ${action} The command loads .env.local if present.`);
  }
  /** Accès d'un modèle de décision : ni /login ni /model, qui ne servent qu'aux agents. */
  function requireClassifierAuth(selector: string, provider: string): void {
    if (configured.has(provider)) return;
    const key = keyAccess(provider)?.env.join(" or ");
    const reason = options.oauthOnly ? `ChatGPT mode ignores API keys${key ? `, including ${key} for provider ${provider}` : ""}`
      : key ? `${key} is missing for provider ${provider}${provider === "openai" ? ". A ChatGPT account does not grant access to decision models" : ""}`
      : `no access configured for provider ${provider}`;
    throw new AgentRunError(`decide: ${selector} unavailable: ${reason}. See await decide.models().`);
  }
  return {
    logins,
    async initialize(signal) {
      for (const provider of models.getProviders()) {
        if (await models.checkAuth(provider.id, { signal })) configured.add(provider.id);
        else configured.delete(provider.id);
      }
      if (configured.has("ollama")) await ollama.refreshSoon(signal);
    },
    async verifyAccess(model, signal) {
      const { provider } = model;
      if (provider === "ollama") {
        const note = configured.has(provider) ? await ollama.refresh(signal) ?? ollama.refusal(model.id) : "Ollama is not connected. Use /login ollama.";
        return note ? { state: "missing", note } : { state: "verified" };
      }
      const probe = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      const unverified = { state: "unverified" } as const;
      let action = provider === "opencode-go" ? "Check OPENCODE_GO_API_KEY or OPENCODE_API_KEY."
        : provider === "anthropic" ? "Check ANTHROPIC_API_KEY or the saved key. It must be scoped to one workspace."
        : CHATGPT_LOGINS.includes(provider) ? "Check OPENAI_API_KEY or use /login openai."
        : provider === "github-copilot" ? "Use /login github-copilot."
        : `Check ${keyAccess(provider)?.env[0]} or the saved key.`;
      const denied = (): ModelAccessCheck => ({ state: "denied", note: `Access denied for ${provider}. ${action}` });
      try {
        const stored = await options.credentials?.read(provider, { signal: probe });
        if (options.oauthOnly || stored?.type === "oauth" || provider === "openai-codex") action = `Run /login ${provider} again.`;
        const auth = await models.getAuth(provider, { signal: probe });
        if (!auth?.auth.apiKey) return { state: "missing", note: `Access not configured for ${provider}. ${action}` };
        if (auth.source === "OAuth") {
          // Pi ne contacte le fournisseur que lorsqu'il renouvelle le jeton.
          const current = await options.credentials?.read(provider, { signal: probe });
          return stored?.type === "oauth" && current?.type === "oauth" && current.expires > stored.expires
            ? { state: "verified" } : unverified;
        }
        const state = await probeAccess(provider, auth.auth.apiKey, probe);
        return state === "denied" ? denied() : { state };
      } catch (error) {
        signal.throwIfAborted();
        // Pi 1.8 transmet le statut du renouvellement dans le message de la cause.
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
        // GitHub répond aussi 403 à un compte qui appelle trop souvent : ce n'est pas un accès retiré.
        const refused = provider === "github-copilot" ? /^40[13] /.test(cause) && !/rate limit/i.test(cause)
          : /^OpenAI (OAuth token request|Codex token refresh) failed \((400|401|403)\):/.test(cause);
        return refused ? denied() : unverified;
      }
    },
    async login(provider, interaction) {
      if (!logins.includes(provider)) throw new AgentRunError(`Usage: /login [${logins.join("|")}]`);
      if (!options.credentials) throw new AgentRunError("Credential storage is not configured.");
      if (provider === "ollama") {
        const problem = await ollama.refresh(interaction.signal) ?? ollama.empty();
        if (problem) throw new AgentRunError(problem);
        await models.login(provider, "api_key", interaction, options.login);
        configured.add(provider);
        return;
      }
      // La seule saisie que Pi demande pour Copilot est un domaine GitHub Enterprise ; vide, il prend github.com.
      await models.login(provider, "oauth", provider === "github-copilot" ? { ...interaction, prompt: async () => "" } : interaction, options.login);
      meter.resetLimits(provider);
      configured.add(provider);
    },
    async logout(provider, signal) {
      if (!logins.includes(provider)) throw new AgentRunError(`Usage: /logout [${logins.join("|")}]`);
      if (!options.credentials) throw new AgentRunError("Credential storage is not configured.");
      await models.logout(provider, { signal });
      meter.resetLimits(provider);
      goUsage.reset();
      configured.delete(provider);
      if (await models.checkAuth(provider, { signal })) configured.add(provider);
    },
    async setKey(provider, key, signal) {
      const value = savedKey(provider, key);
      if (!options.credentials) throw new AgentRunError("Credential storage is not configured.");
      await models.login(provider, "api_key", { signal, prompt: async () => value, notify() {} }, options.login);
      meter.resetLimits(provider);
      goUsage.reset();
      configured.add(provider);
    },
    async probeKey(provider, key, signal) {
      const value = savedKey(provider, key);
      try { return await probeAccess(provider, value, AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(3000)])); }
      catch { signal?.throwIfAborted(); return "unverified"; }
    },
    async forget(provider, signal) {
      // `openai-codex` n'est plus proposé, mais une connexion déjà enregistrée doit pouvoir se retirer.
      if (provider !== "openai-codex" && !PROVIDERS.some(item => item.id === provider)) throw new AgentRunError(`Unknown provider: ${provider}.`);
      if (!options.credentials) throw new AgentRunError("Credential storage is not configured.");
      await models.logout(provider, { signal });
      meter.resetLimits(provider);
      goUsage.reset();
      configured.delete(provider);
      if (await models.checkAuth(provider, { signal })) configured.add(provider);
    },
    async providers(signal) {
      // Un modèle installé depuis la dernière lecture apparaît sans relancer Octave.
      if (configured.has("ollama")) await ollama.refreshSoon(signal);
      return Promise.all(PROVIDERS.map(async provider => {
        const stored = await options.credentials?.read(provider.id, { signal });
        const connection = stored?.type === "oauth" ? "oauth" : stored?.type === "api_key" ? (provider.method === "local" ? "local" : "key") : configured.has(provider.id) ? "environment" : "none";
        return { ...provider, connection } as ProviderAccess;
      }));
    },
    resolve(selector, options) {
      const normalized = selector.includes("/") ? selector : `openai/${selector}`;
      const slash = normalized.indexOf("/");
      const provider = normalized.slice(0, slash);
      if (!models.getProvider(provider)) requireAuth(provider);
      const id = normalized.slice(slash + 1);
      if (provider === "ollama") {
        if (options?.requireAuth !== false) {
          requireAuth(provider);
          const refusal = ollama.refusal(id);
          if (refusal) throw new AgentRunError(refusal);
        }
        return ollama.model(id);
      }
      // Un même identifiant peut exister dans les deux catalogues : le modèle de chat passe d'abord.
      const model = models.getModel(provider, id);
      if (!model && models.getModelOfType("classifier", provider, id)) {
        throw new AgentRunError(`${normalized} is a decision model and cannot run an agent. Use decide(…) from Python.`);
      }
      if (!model) throw new AgentRunError(`Unknown model in the Pi catalog: ${normalized}. See --models.`);
      if (options?.requireAuth !== false) requireAuth(provider);
      return model;
    },
    availableWorkers: async (provider, signal) => (await models.getAvailable(provider, { signal })).filter(model => !batchOnly(model)),
    list: (options) => {
      const open = options?.configuredOnly ? reachable() : () => true;
      return models.getModels().filter(model => open(model) && !batchOnly(model));
    },
    resolveClassifier(selector, options) {
      const slash = selector.indexOf("/");
      if (slash <= 0 || slash === selector.length - 1) {
        throw new AgentRunError(`Expected a decision model selector in provider/id format, got ${selector}. See await decide.models().`);
      }
      const provider = selector.slice(0, slash), id = selector.slice(slash + 1);
      if (!models.getProvider(provider)) requireAuth(provider);
      const model = models.getModelOfType("classifier", provider, id);
      if (!model) throw new AgentRunError(models.getModel(provider, id)
        ? `${selector} is a chat model. decide only accepts a decision model. See await decide.models().`
        : `Unknown decision model in the Pi catalog: ${selector}. See await decide.models().`);
      if (options?.requireAuth !== false) requireClassifierAuth(selector, provider);
      return model;
    },
    // L'accès réel compte : Pi retire les modèles qu'une connexion ne peut pas appeler (gpt-6-luna sous ChatGPT).
    listClassifiers: async (options) => options?.configuredOnly
      ? models.getAvailableOfType("classifier", undefined, { signal: options.signal })
      : models.getModelsOfType("classifier"),
    async classify(model, context, options) {
      const generation = meter.generation(model.provider);
      const own = options?.onResponse;
      // Même câblage que `stream` : clé du fournisseur, essais du réglage, en-têtes de limite et usage comptés.
      const result = await models.classify(model, context, {
        ...options, apiKey: undefined,
        maxRetries: options?.maxRetries ?? retry().maxRetries, maxRetryDelayMs: options?.maxRetryDelayMs ?? retry().maxRetryDelayMs,
        async onResponse(response, requested) {
          try { if (generation === meter.generation(model.provider)) meter.response(model.provider, response.status, response.headers); } catch { /* Voir `ProviderUsageMeter.response`. */ }
          await own?.(response, requested);
        },
      });
      meter.consumed(model.provider, model.id, result.usage);
      return result;
    },
    stream: meterStream((model, context, options) => models.streamSimple(model, context, {
      // Pi still fits this native output capacity into the remaining context window.
      ...options, apiKey: undefined, maxTokens: options?.maxTokens ?? model.maxTokens,
      // Même câblage que `pi-coding-agent` : l'option de l'appel d'abord, puis le réglage.
      maxRetries: options?.maxRetries ?? retry().maxRetries, maxRetryDelayMs: options?.maxRetryDelayMs ?? retry().maxRetryDelayMs,
      fetch: shellFetch(model.provider, options?.headers, options?.fetch),
      // Pi vient de résoudre l’accès. Ne pas emporter une extension sur une connexion remplacée en cours de tour.
      transformHeaders(headers) {
        const base = models.getModel(model.provider, model.id);
        if (base && model.contextWindow > base.contextWindow && model.contextWindow > (contextLimits(base)?.maximum ?? base.contextWindow))
          throw new AgentRunError("Extended context is no longer verified. Check the connection and try again.");
        return headers;
      },
    }), meter),
    credentialVersion, prepareContext, initialChatGPT,
    contextLimits,
    providerUsage: () => meter.snapshot(),
    async readProviderUsage() {
      const quota = configured.has("opencode-go") ? await goUsage.read().catch(() => undefined) : undefined;
      const usage = meter.snapshot();
      if (!quota) return usage;
      const seen = usage.providers.find(provider => provider.id === "opencode-go");
      if (seen) seen.quota = quota; else usage.providers.push({ id: "opencode-go", quota, models: [] });
      return usage;
    },
  };
}
