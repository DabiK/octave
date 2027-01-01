import { Agent } from "@earendil-works/pi-agent-core";
import assert from "node:assert/strict";
import test from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, createModels } from "@earendil-works/pi-ai";
import type { AssistantMessage, AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { AgentRunError, ProviderFailureError, runPrompt } from "../src/agent-run.ts";
import { DEFAULT_MODEL_RETRY, withModelRetry } from "../src/model-retry.ts";

// Lookup local du catalogue : aucun appel fournisseur, aucune clé nécessaire.
const models = createModels();
models.setProvider(openaiProvider());
const model = models.getModel("openai", "gpt-4.1-mini");
assert.ok(model);

function message(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
  return {
    role: "assistant", content, stopReason,
    api: model!.api, provider: model!.provider, model: model!.id,
    timestamp: Date.now(),
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

// Flux simulé respectant le protocole Pi, y compris les blocs et deltas.
function stream(reply: AssistantMessage): AssistantMessageEventStream {
  const events = createAssistantMessageEventStream();
  queueMicrotask(() => {
    const partial: AssistantMessage = { ...reply, content: [], stopReason: "pending" };
    events.push({ type: "start", partial: structuredClone(partial) });
    reply.content.forEach((block, contentIndex) => {
      if (block.type === "text") {
        partial.content.push({ type: "text", text: "" });
        events.push({ type: "text_start", contentIndex, partial: structuredClone(partial) });
        partial.content[contentIndex] = block;
        events.push({ type: "text_delta", contentIndex, delta: block.text, partial: structuredClone(partial) });
        events.push({ type: "text_end", contentIndex, content: block.text, partial: structuredClone(partial) });
      } else if (block.type === "toolCall") {
        partial.content.push({ ...block, arguments: {} });
        events.push({ type: "toolcall_start", contentIndex, partial: structuredClone(partial) });
        partial.content[contentIndex] = block;
        events.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(block.arguments), partial: structuredClone(partial) });
        events.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: structuredClone(partial) });
      }
    });
    if (reply.stopReason === "error" || reply.stopReason === "aborted") {
      events.push({ type: "error", reason: reply.stopReason, error: reply });
    } else {
      assert.ok(reply.stopReason === "stop" || reply.stopReason === "toolUse" || reply.stopReason === "length");
      events.push({ type: "done", reason: reply.stopReason, message: reply });
    }
    events.end();
  });
  return events;
}

function testAgent(model: NonNullable<ReturnType<typeof models.getModel>>, streamFn: StreamFn) {
  return new Agent({ initialState: { model, tools: [] }, streamFn });
}

test("une erreur fournisseur termine la boucle sans réponse de succès", async () => {
  const reply = message([], "error");
  reply.errorMessage = "Erreur simulée du fournisseur";
  const agent = testAgent(model, () => stream(reply));
  await assert.rejects(runPrompt(agent, "Bonjour"), /Provider error/);
  assert.equal(agent.state.isStreaming, false);
});

test("une sortie tronquée est signalée comme incomplète", async () => {
  const agent = testAgent(model, () => stream(message([{ type: "text", text: "Début" }], "length")));
  await assert.rejects(runPrompt(agent, "Bonjour"), /Output limit reached/);
});

test("une interruption annule le flux et rend l'agent inactif", async () => {
  const agent = testAgent(model, (_model, _context, options) => {
    const events = createAssistantMessageEventStream();
    const onAbort = () => {
      events.push({ type: "error", reason: "aborted", error: message([], "aborted") });
      events.end();
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });
    queueMicrotask(() => agent.abort());
    return events;
  });
  await assert.rejects(runPrompt(agent, "Bonjour"), /Execution interrupted/);
  assert.equal(agent.state.isStreaming, false);
});

test("une correction en attente ne cache pas la vraie panne du fournisseur", async () => {
  const correction = { role: "user" as const, content: "plutôt en Rust", timestamp: 0 };
  const failing = testAgent(model, withModelRetry((_model, _context, options) => {
    failing.steer(correction);
    void options?.onResponse?.({ status: 401, headers: {} }, model);
    return stream({ ...message([], "error"), errorMessage: "401 clé refusée" });
  }, DEFAULT_MODEL_RETRY));
  await assert.rejects(runPrompt(failing, "Bonjour"), error => {
    assert.ok(error instanceof ProviderFailureError, String(error));
    assert.equal(error.message, "Provider error: access denied (401). Your correction was not read. Please send it again.");
    return true;
  });
  // Un tour qui finit normalement sans lire la correction garde son propre message.
  const finished = testAgent(model, () => stream(message([{ type: "text", text: "Fini" }], "stop")));
  finished.subscribe(event => { if (event.type === "agent_end") finished.steer(correction); });
  await assert.rejects(runPrompt(finished, "Bonjour"), { message: "Your correction did not reach the agent before the turn ended. Please send it again." });
});

test("runPrompt distingue crédits API épuisés, quota insuffisant et erreurs de débit sans exposer le diagnostic", async () => {
  const billingMessage = "Your OpenAI API credits or quota have run out. Check billing at https://platform.openai.com/settings/organization/billing/";
  const genericMessage = "Provider error: unclassified error. No automatic retry. Check provider status and any completed actions before continuing.";
  const cases = [
    ["You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.", billingMessage],
    ['{"error":{"code":"insufficient_quota","message":"private-diagnostic-sensitive"}}', billingMessage],
    ["rate_limit_exceeded: private-diagnostic-sensitive; retry after 10s", genericMessage],
    ["Erreur fournisseur : private-diagnostic-sensitive", genericMessage],
    ["unknown_code_insufficient_quota_suffix: private-diagnostic-sensitive", genericMessage],
  ];
  for (const [diagnostic, expected] of cases) {
    const reply = message([], "error");
    reply.errorMessage = diagnostic;
    const agent = testAgent(model, () => stream(reply));
    await assert.rejects(runPrompt(agent, "Bonjour"), error => {
      assert.ok(error instanceof AgentRunError);
      assert.equal(error.message, expected);
      assert.doesNotMatch(error.message, /private-diagnostic-sensitive|retry after/);
      return true;
    });
    assert.equal(agent.state.isStreaming, false);
  }
  // Un même texte chez un autre fournisseur ne doit pas pointer vers la facturation OpenAI.
  const otherProvider = message([], "error");
  otherProvider.provider = "other-provider";
  otherProvider.errorMessage = "insufficient_quota: private-diagnostic-sensitive";
  await assert.rejects(runPrompt(testAgent(model, () => stream(otherProvider)), "Bonjour"), { message: genericMessage });
});

test("une clé Go expirée produit un diagnostic constant sans exposer l'erreur brute", async () => {
  const diagnostic = '{"error":{"code":"api_key_expired","message":"private-diagnostic-sensitive"}}';
  const reply = message([], "error");
  reply.provider = "opencode-go";
  reply.errorMessage = diagnostic;
  await assert.rejects(runPrompt(testAgent(model, () => stream(reply)), "Bonjour"), error => {
    assert.ok(error instanceof AgentRunError);
    assert.equal(error.message, "Your OpenCode Go API key has expired. Create a new key at https://opencode.ai/console/account#api-keys and replace the configured key.");
    assert.doesNotMatch(error.message, /private-diagnostic-sensitive/);
    return true;
  });
  for (const [provider, errorMessage] of [["openai", diagnostic], ["opencode-go", "invalid_api_key: private-diagnostic-sensitive"]]) {
    const other = message([], "error");
    other.provider = provider!;
    other.errorMessage = errorMessage;
    await assert.rejects(runPrompt(testAgent(model, () => stream(other)), "Bonjour"), {
      message: "Provider error: unclassified error. No automatic retry. Check provider status and any completed actions before continuing.",
    });
  }
});
