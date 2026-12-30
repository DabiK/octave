// Appel de modèle du service, pour la consolidation des bots : aucun outil, aucune session, les mêmes accès que les moteurs.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { clampThinkingLevel, normalizeContext } from "@earendil-works/pi-ai";
import { AgentRunError } from "../../src/agent-run.ts";
import { createModelAuth } from "../../src/model-auth.ts";
import { withModelRetry, DEFAULT_MODEL_RETRY } from "../../src/model-retry.ts";
import { createModelAccess } from "../../src/models.ts";
import type { BotsOptions } from "./bots.ts";

const CALL_MS = 10 * 60_000;

/** Les clés sont relues à chaque passage : une connexion faite entre-temps compte sans redémarrer le service. */
export function modelAsk({ settings, envFile, environment = process.env }: { settings: string; envFile: string; environment?: NodeJS.ProcessEnv }): BotsOptions["ask"] {
  return async (selector, instructions, input, signal) => {
    let keys: NodeJS.Dict<string> = {};
    try { keys = parseEnv(readFileSync(envFile, "utf8")); } catch { /* Aucun fichier de clés. */ }
    // Comme `--env-file` : une variable déjà posée garde sa valeur.
    const access = createModelAccess({ ...keys, ...environment }, { ...await createModelAuth(settings) });
    await access.initialize(signal);
    const model = access.resolve(selector), limit = AbortSignal.any([AbortSignal.timeout(CALL_MS), ...(signal ? [signal] : [])]);
    const reasoning = clampThinkingLevel(model, "medium");
    const stream = await withModelRetry(access.stream, DEFAULT_MODEL_RETRY)(model, normalizeContext({ systemPrompt: instructions, messages: [{ role: "user", content: input, timestamp: Date.now() }] }),
      { signal: limit, cacheRetention: "none", ...(reasoning === "off" ? {} : { reasoning }) });
    const message = await stream.result();
    // Le message d'erreur d'un fournisseur peut citer la demande : seule la nature de l'échec est gardée.
    if (message.stopReason === "aborted" || limit.aborted) throw new AgentRunError("The model did not answer in time.");
    if (message.stopReason === "error") throw new AgentRunError(`The model ${selector} refused or failed the call.`);
    const text = message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
    if (!text.trim()) throw new AgentRunError("The model returned no text.");
    return { text, cost: message.usage.cost.total };
  };
}
