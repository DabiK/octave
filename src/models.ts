import { clampThinkingLevel, createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, CredentialStore, AuthInteraction, LoginOptions } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { AgentRunError } from "./agent-run.ts";
import { ProviderUsageMeter, UsageEndpoint, meterStream } from "./provider-usage.ts";
import type { ProviderUsage } from "./provider-usage.ts";
import { DEFAULT_PROVIDER_RETRY } from "./model-retry.ts";
import type { ProviderRetry } from "./model-retry.ts";

export const DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash";
export const REQUESTED_THINKING_LEVEL = "max";
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Common policy for the principal, children and compaction-enabled agents. */
export function thinkingPolicy(model: Model<Api>, requested: ModelThinkingLevel = REQUESTED_THINKING_LEVEL) {
  const effectiveThinkingLevel = clampThinkingLevel(model, requested);
  const supportedThinkingLevels = getSupportedThinkingLevels(model);
  return {
    requestedThinkingLevel: requested,
    effectiveThinkingLevel,
    supportedThinkingLevels,
    thinkingLimitation: effectiveThinkingLevel === requested ? null
      : `${requested} indisponible pour ${model.provider}/${model.id} ; ${requested === "max" ? "maximum pris en charge par Pi" : "niveau retenu par Pi"} : ${effectiveThinkingLevel} (niveaux : ${supportedThinkingLevels.join(", ")}).`,
  };
}

export interface ModelAccess {
  resolve(selector: string, options?: { requireAuth?: boolean }): Model<Api>;
  list(options?: { configuredOnly?: boolean }): readonly Model<Api>[];
  stream: StreamFn;
}

interface ModelEnvironment {
  OPENAI_API_KEY?: string;
  OPENCODE_GO_API_KEY?: string;
  OPENCODE_API_KEY?: string;
}

export interface ModelAccessCheck {
  state: "verified" | "unverified" | "denied" | "missing";
  note?: string;
}

export interface ManagedModelAccess extends ModelAccess {
  initialize(signal?: AbortSignal): Promise<void>;
  verifyAccess(model: Model<Api>, signal: AbortSignal): Promise<ModelAccessCheck>;
  login(provider: string, interaction: AuthInteraction): Promise<void>;
  logout(provider: string, signal?: AbortSignal): Promise<void>;
  /** Enregistre une clé API dans le stockage Harness. Seul opencode-go en accepte une : chez openai, elle remplacerait la connexion ChatGPT. */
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
  method: "oauth" | "key";
  connection: "oauth" | "key" | "environment" | "none";
}
/** Fournisseurs proposés aux interfaces. ChatGPT n'a qu'une entrée, `openai` ; `openai-codex` reste résolu pour les sessions qui le nomment. */
export const PROVIDERS = [{ id: "openai", name: "ChatGPT", method: "oauth" }, { id: "opencode-go", name: "OpenCode Go", method: "key" }] as const;

/** No global Pi/Codex auth is read. CLI callers explicitly supply the Harness store. */
export function createModelAccess(environment: ModelEnvironment = {}, options: { credentials?: CredentialStore; login?: LoginOptions; oauthOnly?: boolean;
  /** Essais du transport de Pi et attente maximale qu'il accepte d'un `retry-after` ; par défaut `DEFAULT_PROVIDER_RETRY`. */
  retry?: Partial<ProviderRetry>;
  /** Pour les tests : transport et horloge du point d'usage d'OpenCode Go. */
  usage?: { fetch?: typeof fetch; now?: () => number } } = {}): ManagedModelAccess {
  const keys: Record<string, string | undefined> = {
    OPENAI_API_KEY: environment.OPENAI_API_KEY?.trim() || undefined,
    OPENCODE_API_KEY: environment.OPENCODE_GO_API_KEY?.trim() || environment.OPENCODE_API_KEY?.trim() || undefined,
  };
  const models = createModels({ credentials: options.credentials,
    authContext: { env: async name => keys[name], fileExists: async () => false } });
  models.setProvider(openaiProvider());
  models.setProvider(openaiCodexProvider());
  models.setProvider(opencodeGoProvider());
  // Lu à chaque appel : la ligne de commande fixe ce réglage après la création de l'accès.
  const retry = (): ProviderRetry => ({ ...DEFAULT_PROVIDER_RETRY, ...options.retry });
  const meter = new ProviderUsageMeter();
  // OpenAI n'a pas de point d'usage officiel documenté : seul OpenCode Go est interrogé.
  const goUsage = new UsageEndpoint({ ...options.usage, key: async signal => (await models.getAuth("opencode-go", { signal }))?.auth.apiKey });
  const configured = new Set<string>([
    ...(keys.OPENAI_API_KEY ? ["openai"] : []), ...(keys.OPENCODE_API_KEY ? ["opencode-go"] : []),
  ]);
  function requireAuth(provider: string): void {
    if (!models.getProvider(provider)) throw new AgentRunError(`Fournisseur non configuré : ${provider}. Fournisseurs pris en charge : openai, openai-codex, opencode-go.`);
    if (configured.has(provider)) return;
    if (options.oauthOnly) throw new AgentRunError(provider === "opencode-go"
      ? "Mode ChatGPT. Utilisez /login openai puis /model."
      : `Accès ChatGPT non configuré. Utilisez /login ${provider}.`);
    const missing = provider === "opencode-go" ? "OPENCODE_GO_API_KEY ou OPENCODE_API_KEY absente pour opencode-go."
      : provider === "openai" ? "OPENAI_API_KEY absente et aucune connexion ChatGPT pour openai."
      : "Aucune connexion ChatGPT pour openai-codex.";
    const action = provider === "opencode-go" ? "Configurez la clé Go, ou utilisez /login openai puis /model pour sélectionner OpenAI."
      : `Utilisez /login ${provider} dans le chat.`;
    throw new AgentRunError(`${missing} ${action} La commande charge .env.local s'il existe.`);
  }
  return {
    async initialize(signal) {
      for (const provider of models.getProviders()) {
        if (await models.checkAuth(provider.id, { signal })) configured.add(provider.id);
        else configured.delete(provider.id);
      }
    },
    async verifyAccess(model, signal) {
      const { provider } = model;
      const go = provider === "opencode-go";
      const probe = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      const unverified = { state: "unverified" } as const;
      let action = go ? "Vérifiez OPENCODE_GO_API_KEY ou OPENCODE_API_KEY." : "Vérifiez OPENAI_API_KEY ou utilisez /login openai.";
      const denied = (): ModelAccessCheck => ({ state: "denied", note: `Accès refusé pour ${provider}. ${action}` });
      try {
        const stored = await options.credentials?.read(provider, { signal: probe });
        if (options.oauthOnly || stored?.type === "oauth" || provider === "openai-codex") action = `Relancez /login ${provider}.`;
        const auth = await models.getAuth(provider, { signal: probe });
        if (!auth?.auth.apiKey) return { state: "missing", note: `Accès non configuré pour ${provider}. ${action}` };
        if (auth.source === "OAuth") {
          // Pi ne contacte le fournisseur que lorsqu'il renouvelle le jeton.
          const current = await options.credentials?.read(provider, { signal: probe });
          return stored?.type === "oauth" && current?.type === "oauth" && current.expires > stored.expires
            ? { state: "verified" } : unverified;
        }
        const url = go ? "https://opencode.ai/inference/go/openai/v1/models" : "https://api.openai.com/v1/models";
        const response = await fetch(url, { signal: probe, redirect: "error", headers: { Authorization: `Bearer ${auth.auth.apiKey}` } });
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) return denied();
        return response.ok ? { state: "verified" } : unverified;
      } catch (error) {
        signal.throwIfAborted();
        // Pi 1.8 transmet le statut du renouvellement dans le message de la cause.
        const cause = error instanceof Error ? error.cause : undefined;
        return cause instanceof Error && /^OpenAI (OAuth token request|Codex token refresh) failed \((400|401|403)\):/.test(cause.message)
          ? denied() : unverified;
      }
    },
    async login(provider, interaction) {
      if (!["openai", "openai-codex"].includes(provider)) throw new AgentRunError("Usage : /login [openai|openai-codex]");
      if (!options.credentials) throw new AgentRunError("Stockage de connexion non configuré.");
      await models.login(provider, "oauth", interaction, options.login);
      configured.add(provider);
    },
    async logout(provider, signal) {
      if (!["openai", "openai-codex"].includes(provider)) throw new AgentRunError("Usage : /logout [openai|openai-codex]");
      if (!options.credentials) throw new AgentRunError("Stockage de connexion non configuré.");
      await models.logout(provider, { signal });
      goUsage.reset();
      configured.delete(provider);
      if (await models.checkAuth(provider, { signal })) configured.add(provider);
    },
    async setKey(provider, key, signal) {
      if (provider !== "opencode-go") throw new AgentRunError("Seul opencode-go accepte une clé enregistrée.");
      if (!options.credentials) throw new AgentRunError("Stockage de connexion non configuré.");
      const value = key.trim();
      if (value.length < 12 || /\s/.test(value)) throw new AgentRunError("Clé API invalide.");
      await models.login(provider, "api_key", { signal, prompt: async () => value, notify() {} }, options.login);
      goUsage.reset();
      configured.add(provider);
    },
    async probeKey(provider, key, signal) {
      if (provider !== "opencode-go") throw new AgentRunError("Seul opencode-go accepte une clé enregistrée.");
      const value = key.trim();
      if (value.length < 12 || /\s/.test(value)) throw new AgentRunError("Clé API invalide.");
      try {
        const response = await fetch("https://opencode.ai/inference/go/openai/v1/models", { redirect: "error", headers: { Authorization: `Bearer ${value}` },
          signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(3000)]) });
        void response.body?.cancel().catch(() => {});
        return response.status === 401 || response.status === 403 ? "denied" : response.ok ? "verified" : "unverified";
      } catch { signal?.throwIfAborted(); return "unverified"; }
    },
    async forget(provider, signal) {
      // `openai-codex` n'est plus proposé, mais une connexion déjà enregistrée doit pouvoir se retirer.
      if (provider !== "openai-codex" && !PROVIDERS.some(item => item.id === provider)) throw new AgentRunError(`Fournisseur inconnu : ${provider}.`);
      if (!options.credentials) throw new AgentRunError("Stockage de connexion non configuré.");
      await models.logout(provider, { signal });
      goUsage.reset();
      configured.delete(provider);
      if (await models.checkAuth(provider, { signal })) configured.add(provider);
    },
    async providers(signal) {
      return Promise.all(PROVIDERS.map(async provider => {
        const stored = await options.credentials?.read(provider.id, { signal });
        const connection = stored?.type === "oauth" ? "oauth" : stored?.type === "api_key" ? "key" : configured.has(provider.id) ? "environment" : "none";
        return { ...provider, connection } as ProviderAccess;
      }));
    },
    resolve(selector, options) {
      const normalized = selector.includes("/") ? selector : `openai/${selector}`;
      const slash = normalized.indexOf("/");
      const provider = normalized.slice(0, slash);
      if (!models.getProvider(provider)) requireAuth(provider);
      const model = models.getModel(provider, normalized.slice(slash + 1));
      if (!model) throw new AgentRunError(`Modèle inconnu du catalogue Pi : ${normalized}. Voir --models.`);
      if (options?.requireAuth !== false) requireAuth(provider);
      return model;
    },
    list: (options) => models.getModels().filter(model => !options?.configuredOnly || configured.has(model.provider)),
    stream: meterStream((model, context, options) => models.streamSimple(model, context, {
      // Pi still fits this native output capacity into the remaining context window.
      ...options, apiKey: undefined, maxTokens: options?.maxTokens ?? model.maxTokens,
      // Même câblage que `pi-coding-agent` : l'option de l'appel d'abord, puis le réglage.
      maxRetries: options?.maxRetries ?? retry().maxRetries, maxRetryDelayMs: options?.maxRetryDelayMs ?? retry().maxRetryDelayMs,
    }), meter),
    providerUsage: () => meter.snapshot(),
    async readProviderUsage() {
      const usage = meter.snapshot();
      const quota = configured.has("opencode-go") ? await goUsage.read().catch(() => undefined) : undefined;
      if (!quota) return usage;
      const seen = usage.providers.find(provider => provider.id === "opencode-go");
      if (seen) seen.quota = quota; else usage.providers.push({ id: "opencode-go", quota, models: [] });
      return usage;
    },
  };
}
