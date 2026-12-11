import { clampThinkingLevel, createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, CredentialStore, AuthInteraction, LoginOptions } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { AgentRunError } from "./agent-run.ts";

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

export interface ManagedModelAccess extends ModelAccess {
  initialize(signal?: AbortSignal): Promise<void>;
  login(provider: string, interaction: AuthInteraction): Promise<void>;
  logout(provider: string, signal?: AbortSignal): Promise<void>;
}

/** No global Pi/Codex auth is read. CLI callers explicitly supply the Harness store. */
export function createModelAccess(environment: ModelEnvironment = {}, options: { credentials?: CredentialStore; login?: LoginOptions } = {}): ManagedModelAccess {
  const keys: Record<string, string | undefined> = {
    OPENAI_API_KEY: environment.OPENAI_API_KEY?.trim() || undefined,
    OPENCODE_API_KEY: environment.OPENCODE_GO_API_KEY?.trim() || environment.OPENCODE_API_KEY?.trim() || undefined,
  };
  const models = createModels({ credentials: options.credentials,
    authContext: { env: async name => keys[name], fileExists: async () => false } });
  models.setProvider(openaiProvider());
  models.setProvider(openaiCodexProvider());
  models.setProvider(opencodeGoProvider());
  const configured = new Set<string>([
    ...(keys.OPENAI_API_KEY ? ["openai"] : []), ...(keys.OPENCODE_API_KEY ? ["opencode-go"] : []),
  ]);
  function requireAuth(provider: string): void {
    if (!models.getProvider(provider)) throw new AgentRunError(`Fournisseur non configuré : ${provider}. Fournisseurs pris en charge : openai, openai-codex, opencode-go.`);
    if (configured.has(provider)) return;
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
      configured.delete(provider);
      if (await models.checkAuth(provider, { signal })) configured.add(provider);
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
    stream: (model, context, options) => models.streamSimple(model, context, {
      // Pi still fits this native output capacity into the remaining context window.
      ...options, apiKey: undefined, maxTokens: options?.maxTokens ?? model.maxTokens,
    }),
  };
}
