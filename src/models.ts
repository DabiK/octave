import { clampThinkingLevel, createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { AgentRunError } from "./agent-run.ts";

export const DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash";
export const REQUESTED_THINKING_LEVEL = "max";

/** Common policy for the principal, children and compaction-enabled agents. */
export function thinkingPolicy(model: Model<Api>) {
  const effectiveThinkingLevel = clampThinkingLevel(model, REQUESTED_THINKING_LEVEL);
  const supportedThinkingLevels = getSupportedThinkingLevels(model);
  return {
    requestedThinkingLevel: REQUESTED_THINKING_LEVEL,
    effectiveThinkingLevel,
    supportedThinkingLevels,
    thinkingLimitation: effectiveThinkingLevel === REQUESTED_THINKING_LEVEL ? null
      : `max indisponible pour ${model.provider}/${model.id} ; maximum pris en charge par Pi : ${effectiveThinkingLevel} (niveaux : ${supportedThinkingLevels.join(", ")}).`,
  };
}

export interface ModelAccess {
  resolve(selector: string): Model<Api>;
  list(options?: { configuredOnly?: boolean }): readonly Model<Api>[];
  stream: StreamFn;
}

interface ModelEnvironment {
  OPENAI_API_KEY?: string;
  OPENCODE_GO_API_KEY?: string;
  OPENCODE_API_KEY?: string;
}

/** Catalogue installé et clés fournies explicitement ; aucune lecture d'auth globale. */
export function createModelAccess(environment: ModelEnvironment = {}): ModelAccess {
  const models = createModels();
  models.setProvider(openaiProvider());
  models.setProvider(opencodeGoProvider());
  const credentials = new Map([
    ["openai", {
      key: environment.OPENAI_API_KEY?.trim(),
      missing: "OPENAI_API_KEY absente pour openai.",
    }],
    ["opencode-go", {
      key: environment.OPENCODE_GO_API_KEY?.trim() || environment.OPENCODE_API_KEY?.trim(),
      missing: "OPENCODE_GO_API_KEY ou OPENCODE_API_KEY absente pour opencode-go.",
    }],
  ]);
  function keyFor(provider: string): string {
    const credential = credentials.get(provider);
    if (!credential) throw new AgentRunError(`Fournisseur non configuré : ${provider}. Fournisseurs pris en charge : openai, opencode-go.`);
    if (!credential.key) throw new AgentRunError(`${credential.missing} La commande charge .env.local s'il existe.`);
    return credential.key;
  }
  return {
    resolve(selector) {
      const normalized = selector.includes("/") ? selector : `openai/${selector}`;
      const slash = normalized.indexOf("/");
      const provider = normalized.slice(0, slash);
      if (!models.getProvider(provider)) keyFor(provider);
      const model = models.getModel(provider, normalized.slice(slash + 1));
      if (!model) throw new AgentRunError(`Modèle inconnu du catalogue Pi : ${normalized}. Voir --models.`);
      keyFor(provider);
      return model;
    },
    list: (options) => models.getModels().filter(model => !options?.configuredOnly || !!credentials.get(model.provider)?.key),
    stream: (model, context, options) => models.streamSimple(model, context, {
      // Pi still fits this native output capacity into the remaining context window.
      ...options, apiKey: keyFor(model.provider), maxTokens: options?.maxTokens ?? model.maxTokens,
    }),
  };
}
