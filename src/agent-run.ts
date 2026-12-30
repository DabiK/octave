import type { Agent } from "@earendil-works/pi-agent-core";
import type { UserMessage } from "@earendil-works/pi-ai";
import type { TaskCompletion } from "./task-result.ts";
import { failureMessage, providerFailure } from "./model-retry.ts";
import type { ProviderFailure } from "./model-retry.ts";

export class AgentRunError extends Error {}
/** Issue d'un tour que quelqu'un a arrêté. */
export const TURN_INTERRUPTED = "Turn interrupted.";
/** Échec d'un appel au modèle, nommé par sa catégorie : le message du fournisseur n'y figure jamais. */
export class ProviderFailureError extends AgentRunError {
  readonly failure: ProviderFailure;
  constructor(failure: ProviderFailure, note = "") { super(failureMessage(failure) + note); this.failure = failure; }
}
const OPENAI_QUOTA_MESSAGE = "Your OpenAI API credits or quota have run out. Check billing at https://platform.openai.com/settings/organization/billing/";

const OPENCODE_GO_KEY_EXPIRED_MESSAGE = "Your OpenCode Go API key has expired. Create a new key at https://opencode.ai/console/account#api-keys and replace the configured key.";

export const MODEL_CALL_LIMIT_MESSAGE = "Per-agent model call limit reached.";

export async function runPrompt(agent: Agent, prompt: string | UserMessage, completion?: TaskCompletion): Promise<string> {
  if (typeof prompt === "string") await agent.prompt(prompt);
  else await agent.prompt(prompt);
  const last = agent.state.messages.findLast(message => message.role === "assistant");
  if (last?.role !== "assistant") throw new AgentRunError("The loop ended without a final answer.");
  if (last.stopReason === "aborted") throw new AgentRunError("Execution interrupted.");
  // La panne explique l'échec ; la correction qu'elle a empêché de lire reste à renvoyer.
  const unread = agent.hasQueuedMessages() ? " Your correction was not read. Please send it again." : "";
  // Ne pas recopier une erreur fournisseur brute : elle peut contenir des données sensibles.
  if (last.stopReason === "error" && last.errorMessage === MODEL_CALL_LIMIT_MESSAGE) throw new AgentRunError(MODEL_CALL_LIMIT_MESSAGE);
  if (last.stopReason === "error" && last.provider === "openai"
    && /\b(?:insufficient_quota|you have no credits remaining)\b/i.test(last.errorMessage ?? "")) {
    throw new AgentRunError(OPENAI_QUOTA_MESSAGE + unread);
  }
  if (last.stopReason === "error" && last.provider === "opencode-go"
    && /\bapi_key_expired\b/i.test(last.errorMessage ?? "")) {
    throw new AgentRunError(OPENCODE_GO_KEY_EXPIRED_MESSAGE + unread);
  }
  const failure = providerFailure(last);
  if (failure) throw new ProviderFailureError(failure, unread);
  if (last.stopReason === "error") throw new AgentRunError("Provider error. Check your key, model access and network connection." + unread);
  if (unread) throw new AgentRunError("Your correction did not reach the agent before the turn ended. Please send it again.");
  if (last.stopReason === "length") throw new AgentRunError("Incomplete answer. Output limit reached.");
  completion?.assertSuccess();
  if (completion?.result) return JSON.stringify(completion.result);
  if (last.stopReason !== "stop") throw new AgentRunError("The loop ended without a complete final answer.");
  return last.content.filter(block => block.type === "text").map(block => block.text).join("");
}
