import type { Agent } from "@earendil-works/pi-agent-core";
import type { UserMessage } from "@earendil-works/pi-ai";
import type { TaskCompletion } from "./task-result.ts";
import { failureMessage, providerFailure } from "./model-retry.ts";
import type { ProviderFailure } from "./model-retry.ts";

export class AgentRunError extends Error {}
/** Échec d'un appel au modèle, nommé par sa catégorie : le message du fournisseur n'y figure jamais. */
export class ProviderFailureError extends AgentRunError {
  readonly failure: ProviderFailure;
  constructor(failure: ProviderFailure) { super(failureMessage(failure)); this.failure = failure; }
}
const OPENAI_QUOTA_MESSAGE = "Crédits ou quota API OpenAI épuisés. Vérifiez la facturation : https://platform.openai.com/settings/organization/billing/";

const OPENCODE_GO_KEY_EXPIRED_MESSAGE = "Clé API OpenCode Go expirée. Créez une nouvelle clé et remplacez la clé configurée : https://opencode.ai/console/account#api-keys";

export const MODEL_CALL_LIMIT_MESSAGE = "Limite d’appels modèle par agent atteinte.";

export async function runPrompt(agent: Agent, prompt: string | UserMessage, completion?: TaskCompletion): Promise<string> {
  if (typeof prompt === "string") await agent.prompt(prompt);
  else await agent.prompt(prompt);
  if (agent.hasQueuedMessages()) throw new AgentRunError("Correction non transmise avant la fin du tour. Renvoyez-la.");
  const last = agent.state.messages.findLast(message => message.role === "assistant");
  if (last?.role !== "assistant") throw new AgentRunError("La boucle s'est terminée sans réponse finale.");
  if (last.stopReason === "aborted") throw new AgentRunError("Exécution interrompue.");
  // Ne pas recopier une erreur fournisseur brute : elle peut contenir des données sensibles.
  if (last.stopReason === "error" && last.errorMessage === MODEL_CALL_LIMIT_MESSAGE) throw new AgentRunError(MODEL_CALL_LIMIT_MESSAGE);
  if (last.stopReason === "error" && last.provider === "openai"
    && /\b(?:insufficient_quota|you have no credits remaining)\b/i.test(last.errorMessage ?? "")) {
    throw new AgentRunError(OPENAI_QUOTA_MESSAGE);
  }
  if (last.stopReason === "error" && last.provider === "opencode-go"
    && /\bapi_key_expired\b/i.test(last.errorMessage ?? "")) {
    throw new AgentRunError(OPENCODE_GO_KEY_EXPIRED_MESSAGE);
  }
  const failure = providerFailure(last);
  if (failure) throw new ProviderFailureError(failure);
  if (last.stopReason === "error") throw new AgentRunError("Échec du fournisseur. Vérifiez la clé, l'accès au modèle et le réseau.");
  if (last.stopReason === "length") throw new AgentRunError("Réponse incomplète : limite de sortie atteinte.");
  completion?.assertSuccess();
  if (completion?.result) return JSON.stringify(completion.result);
  if (last.stopReason !== "stop") throw new AgentRunError("La boucle s'est terminée sans réponse finale complète.");
  return last.content.filter(block => block.type === "text").map(block => block.text).join("");
}
