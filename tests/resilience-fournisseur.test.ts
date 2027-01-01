import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, InMemoryCredentialStore, normalizeContext } from "@earendil-works/pi-ai";
import type { AssistantMessage, RetryPolicy } from "@earendil-works/pi-ai";
import { modelRetrySettings, parseSubagentsArgs } from "../src/cli-options.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { DEFAULT_MODEL_RETRY, DEFAULT_PROVIDER_RETRY, providerFailure, RetryCoordinator, withModelRetry } from "../src/model-retry.ts";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";
import { readPreferences, writePreferences } from "../src/preferences.ts";
import { PythonRuntime } from "../src/python-runtime.ts";
import { createPythonAgent } from "../src/repl-tool.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

const timeout = { timeout: 60000 };
const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
const selector = "openai/gpt-4.1-mini";
const MARKER = "MARQUEUR-BRUT-sk-test-0123456789";
/** Politique de Pi avec une attente d'une milliseconde : les essais ne dorment pas. */
const fast: RetryPolicy = { ...DEFAULT_MODEL_RETRY, baseDelayMs: 1 };
type Call = Parameters<StreamFn>;

function message(model: Call[0], content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"]): AssistantMessage {
  return { role: "assistant", content, stopReason, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}
function reply(model: Call[0], content: AssistantMessage["content"], stopReason: "stop" | "toolUse" = "stop") {
  const events = createAssistantMessageEventStream(), final = message(model, content, stopReason);
  queueMicrotask(() => { events.push({ type: "start", partial: { ...final, content: [] } }); events.push({ type: "done", reason: stopReason, message: final }); events.end(); });
  return events;
}
/** Échec du fournisseur : le statut passe par `onResponse` comme le fait le transport de Pi, le texte reste dans `errorMessage`. */
function failure(model: Call[0], options: Call[2], status: number | undefined, text: string, partial?: string) {
  const events = createAssistantMessageEventStream(), final = message(model, [], "error");
  final.errorMessage = text;
  queueMicrotask(async () => {
    if (status) await options?.onResponse?.({ status, headers: {} }, model);
    if (partial !== undefined) {
      const started = { ...final, content: [{ type: "text" as const, text: partial }], stopReason: "stop" as const, errorMessage: undefined };
      events.push({ type: "start", partial: { ...started, content: [] } });
      events.push({ type: "text_start", contentIndex: 0, partial: started });
      events.push({ type: "text_delta", contentIndex: 0, delta: partial, partial: started });
    }
    events.push({ type: "error", reason: "error", error: final });
    events.end();
  });
  return events;
}
const cell = (id: string, code: string): AssistantMessage["content"][number] => ({ type: "toolCall", id, name: "python_repl", arguments: { code } });
const text = (value: string): AssistantMessage["content"] => [{ type: "text", text: value }];

async function session(t: TestContext, stream: StreamFn, options: SessionOptions = {}, from = access, name = selector) {
  const root = mkdtempSync(join(tmpdir(), "octave-resilience-"));
  const log = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const traces: Record<string, unknown>[] = [];
  const started = await AgentSession.start({ ...from, stream }, name, undefined, { resourceDiscovery: "none", modelRetry: fast, ...options,
    onAgent(agent, id, runtime) { log.onAgent(agent, id); options.onAgent?.(agent, id, runtime); },
    onTrace(event) { traces.push(event); log.onTrace(event); options.onTrace?.(event); } });
  t.after(async () => { try { await started.close(); log.finish("finished"); } finally { rmSync(root, { recursive: true, force: true }); } });
  const journal = () => readFileSync(join(log.directory, "events.jsonl"), "utf8");
  const events = (type: string) => journal().trim().split("\n").map(line => JSON.parse(line) as { type: string; agentId?: string; data: Record<string, unknown> }).filter(event => event.type === type);
  return { session: started, log, traces, journal, events };
}

test("une erreur passagère est réessayée puis l'agent continue", timeout, async t => {
  let calls = 0;
  const { session: main, events } = await session(t, (model, _context, options) =>
    ++calls === 1 ? failure(model, options, 503, `API error (503): ${MARKER}`) : reply(model, text("réponse après essai")), { maxModelCalls: 1 });
  assert.equal(await main.run("demande"), "réponse après essai");
  assert.equal(calls, 2);
  assert.equal(events("model_started").length, 1);
  const [retry] = events("model_retry");
  assert.deepEqual({ ...retry!.data, callId: typeof retry!.data.callId },
    { callId: "string", purpose: "agent", attempt: 1, maxRetries: 3, delayMs: 1, category: "server", httpStatus: 503 });
  assert.deepEqual(events("assistant_message").map(event => event.data.stopReason), ["stop"]);
});

test("une interruption Responses avant la sortie est reprise dans le même appel via Pi", timeout, async t => {
  let requests = 0;
  const frames: string[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    const frame = ++requests === 1
      ? { type: "response.failed", response: { error: { code: "stream_disconnected", message: MARKER } } }
      : { type: "response.completed", response: { id: "resp_test", status: "completed", output: [] } };
    return new Response(`data: ${JSON.stringify(frame)}\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const send = withModelRetry(access.stream, fast);
  const stream = await send(access.resolve(selector), normalizeContext({ messages: [{ role: "user", content: "test", timestamp: 0 }] }), {
    onProviderStreamEvent(event) { frames.push((event as { type: string }).type); },
  });
  const events = [];
  for await (const event of stream) events.push(event);
  assert.equal((await stream.result()).stopReason, "stop");
  assert.deepEqual(events.map(event => event.type), ["start", "done"]);
  assert.doesNotMatch(JSON.stringify(events), new RegExp(MARKER), "Pi enrichit après coup le message du premier start");
  assert.deepEqual(frames, ["response.failed", "response.completed"]);
  assert.equal(requests, 2);
});

test("une cause de transport enveloppée ne rejoue ni la cellule ni la demande", timeout, async t => {
  let calls = 0, tools = 0;
  const { session: main, events, journal } = await session(t, (model, context) => {
    if (++calls === 1) return reply(model, [cell("once", "print('ok')")], "toolUse");
    assert.equal(context.messages.filter(item => item.role === "toolResult").length, 1);
    if (calls === 2) throw new Error(MARKER, { cause: new Error("wrapper", { cause: { code: "UND_ERR_SOCKET" } }) });
    return reply(model, text("fin"));
  }, { maxModelCalls: 2, onAgent(agent) { agent.subscribe(event => { if (event.type === "tool_execution_start") tools++; }); } });
  assert.equal(await main.runTurn("demande"), "fin");
  assert.deepEqual([calls, tools, events("model_started").length], [3, 1, 2]);
  assert.equal(events("model_retry")[0]!.data.category, "network");
  assert.doesNotMatch(journal(), new RegExp(MARKER));
});

test("les codes du flux survivent à la normalisation de Pi, sans diagnostic brut", timeout, async t => {
  let calls = 0;
  const { session: main, events, journal } = await session(t, (model, _, options) => {
    calls++;
    void options?.onResponse?.({ status: 200, headers: {} }, model);
    void options?.onProviderStreamEvent?.({ type: "response.failed", response: { error: { code: "stream_disconnected", message: MARKER } } }, model);
    return failure(model, options, undefined, `https://local.invalid/${MARKER}`);
  });
  const expected = "Provider error after 3 retries: network or stream interrupted (stream_disconnected). Check provider status before continuing.";
  await assert.rejects(main.runTurn("demande"), { message: expected });
  assert.equal(calls, 4);
  assert.equal(events("assistant_message")[0]!.data.error, expected);
  assert.doesNotMatch(journal(), /local\.invalid|MARQUEUR/);
});

test("ni une réponse entamée ni un appel d’outil ne sont rejoués", timeout, async t => {
  for (const content of [text("début"), [cell("c1", "print(1)")]]) {
    let calls = 0;
    const issue = issuing(t, model => {
      calls++;
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "error", reason: "error", error: { ...message(model, content, "error"), errorMessage: "terminated" } });
      return stream;
    });
    assert.equal(providerFailure(await issue())?.category, "network");
    assert.equal(calls, 1);
  }
});

test("les refus enveloppés et les codes de quota priment sur les indices passagers", timeout, async t => {
  for (const [cause, category] of [
    [{ statusCode: 403, code: "UND_ERR_SOCKET" }, "auth"],
    [{ response: { status: 400 } }, "invalid_request"],
    [{ status: 429, error: { code: "usage_limit_reached" } }, "quota"],
    [{ status: 429, error: { message: `Monthly usage limit reached ${MARKER}` } }, "quota"],
    [{ status: 429, type: "GoUsageLimitError" }, "quota"],
    [{ code: "invalid_api_key" }, "auth"],
    [{ code: "invalid_request_error" }, "invalid_request"],
    [{ name: "AbortError" }, undefined],
  ] as const) {
    let calls = 0;
    const issue = issuing(t, () => { calls++; throw new Error("service unavailable", { cause }); });
    const result = await issue();
    assert.equal(result.stopReason, category ? "error" : "aborted");
    assert.equal(providerFailure(result)?.category, category);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(MARKER));
    assert.equal(calls, 1);
  }
});

test("un code inconnu et des nombres dans le diagnostic ne suffisent pas pour réessayer", timeout, async t => {
  let calls = 0;
  const { session: main, journal } = await session(t, (model, _, options) => {
    calls++;
    void options?.onProviderStreamEvent?.({ type: "error", code: MARKER }, model);
    return failure(model, options, undefined, `request 500 https://local.invalid/${MARKER}`);
  });
  await assert.rejects(main.runTurn("demande"), { message: "Provider error: unclassified error. No automatic retry. Check provider status and any completed actions before continuing." });
  assert.equal(calls, 1);
  assert.doesNotMatch(journal(), /local\.invalid|MARQUEUR/);
});

test("un délai dans une cause enveloppée reste partagé et plafonné", timeout, async t => {
  let calls = 0;
  const issue = issuing(t, () => {
    calls++;
    throw new Error("wrapper", { cause: { status: 503, headers: new Headers({ "retry-after": "3600" }) } });
  });
  const first = providerFailure(await issue());
  assert.equal(first?.status, 503);
  assert.ok(first?.retryAt && first.retryAt > Date.now());
  assert.equal(providerFailure(await issue())?.retryAt, first.retryAt);
  assert.equal(calls, 1);
});

test("le type de refus structuré du flux prime sur un indice passager", timeout, async t => {
  for (const [type, category] of [["insufficient_quota", "quota"], ["authentication_error", "auth"]]) {
    const issue = issuing(t, (model, _, options) => {
      void options?.onProviderStreamEvent?.({ type: "error", error: { type, code: "rate_limit_exceeded" } }, model);
      return failure(model, options, undefined, "service unavailable");
    });
    const result = providerFailure(await issue());
    assert.deepEqual([result?.category, result?.retries], [category, 0]);
  }
});

test("un code numérique opaque n’est pas un statut HTTP", timeout, async t => {
  const issue = issuing(t, () => { throw { code: "503", message: "opaque" }; });
  assert.deepEqual(providerFailure(await issue()), { category: "unknown", retries: 0 });
});

test("les deux niveaux HTTP d’une même exception conservent le refus et le délai maximal", timeout, async t => {
  for (const status of [403, 503]) {
    let calls = 0;
    const issue = issuing(t, () => {
      calls++;
      throw { status: 503, headers: {}, response: { status, headers: { "retry-after": "3600" } } };
    });
    const result = providerFailure(await issue());
    if (status === 403) assert.deepEqual(result, { category: "auth", status, retries: 0 });
    else {
      assert.equal(result?.category, "server");
      assert.ok(result?.retryAt && result.retryAt > Date.now());
      assert.equal(providerFailure(await issue())?.retryAt, result.retryAt);
    }
    assert.equal(calls, 1);
  }
});

test("un corps qui ne vient pas après un refus ne transforme pas le refus en délai transitoire", timeout, async t => {
  const issue = issuing(t, (model, _, options) => {
    void options?.onResponse?.({ status: 403, headers: {} }, model);
    return createAssistantMessageEventStream();
  }, { ...fast, idleMs: 20 });
  assert.deepEqual(providerFailure(await issue()), { category: "auth", status: 403, retries: 0 });
});

test("un 403 du SDK prime sur un 503 de la passerelle", timeout, async t => {
  for (const thrown of [false, true]) {
    const issue = issuing(t, (model, _, options) => {
      const text = "OpenAI API error (403): service unavailable";
      if (thrown) throw Object.assign(new Error(text), { status: 503 });
      return failure(model, options, 503, text);
    });
    assert.deepEqual(providerFailure(await issue()), { category: "auth", status: 403, retries: 0 });
  }
});

test("la limite d’abonnement 1308 reste un quota dans une cause ou une trame", timeout, async t => {
  for (const code of [1308, "1308"]) for (const thrown of [false, true]) {
    const issue = issuing(t, (model, _, options) => {
      if (thrown) throw new Error("wrapper", { cause: { status: 429, error: { code } } });
      void options?.onProviderStreamEvent?.({ type: "error", code }, model);
      return failure(model, options, undefined, "rate limit");
    });
    const result = providerFailure(await issue());
    assert.deepEqual([result?.category, result?.retries], ["quota", 0]);
  }
});

test("le message et les diagnostics bruts de Pi restent hors du flux final", timeout, async () => {
  const send = withModelRetry(model => {
    const stream = createAssistantMessageEventStream();
    const error = { ...message(model, [], "error"), errorMessage: `https://local.invalid/${MARKER}`,
      diagnostics: [{ type: "provider_transport_failure", timestamp: 0, details: { raw: MARKER } }] };
    stream.push({ type: "error", reason: "error", error });
    return stream;
  }, fast);
  const stream = await send(access.resolve(selector), normalizeContext({ messages: [] }), {});
  const result = await stream.result();
  assert.deepEqual(providerFailure(result), { category: "unknown", retries: 0 });
  assert.doesNotMatch(JSON.stringify(result), /local\.invalid|MARQUEUR/);
  for await (const event of stream) assert.doesNotMatch(JSON.stringify(event), /local\.invalid|MARQUEUR/);
});

test("un conflit, un statut permanent ou le refus derrière une passerelle restent sans reprise", timeout, async t => {
  for (const [status, cause, category] of [
    [409, undefined, "invalid_request"], [501, undefined, "invalid_request"], [503, { status: 401 }, "auth"],
  ] as const) {
    let calls = 0;
    const issue = issuing(t, () => { calls++; throw Object.assign(new Error("service unavailable", { cause }), { status }); });
    const result = providerFailure(await issue());
    assert.deepEqual([result?.category, result?.status, calls], [category, cause?.status ?? status, 1]);
  }
});

test("les codes d’abonnement du flux ne sont pas des limites de débit", timeout, async t => {
  for (const code of ["subscription_sharing_usage_limit_exceeded", "subscription_sharing_workplace_individual_usage_limit_exceeded"]) {
    let calls = 0;
    const issue = issuing(t, (model, _, options) => {
      calls++;
      void options?.onResponse?.({ status: 200, headers: {} }, model);
      void options?.onProviderStreamEvent?.({ type: "response.failed", response: { error: { code } } }, model);
      return failure(model, options, undefined, "rate limit exceeded");
    });
    assert.equal(providerFailure(await issue())?.category, "quota");
    assert.equal(calls, 1);
  }
});

test("une URL avant le code de quota ne masque pas le refus", timeout, async t => {
  const raw = JSON.stringify({ error: { message: `See https://local.invalid/${MARKER}`, code: "insufficient_quota" } });
  const issue = issuing(t, (model, _, options) => failure(model, options, 429, raw));
  assert.deepEqual(providerFailure(await issue()), { category: "quota", status: 429, retries: 0, code: "insufficient_quota" });
});

test("le refus SDK enveloppé garde son statut sans transporter sa cause", timeout, async () => {
  const send = withModelRetry(() => {
    throw new Error("wrapper:", { cause: new Error(`OpenAI API error (403): service unavailable https://local.invalid/${MARKER}`) });
  }, fast);
  const stream = await send(access.resolve(selector), normalizeContext({ messages: [] }), {});
  const result = await stream.result();
  assert.deepEqual(providerFailure(result), { category: "auth", status: 403, retries: 0 });
  assert.doesNotMatch(JSON.stringify(result), /local\.invalid|MARQUEUR/);
  for await (const event of stream) assert.doesNotMatch(JSON.stringify(event), /local\.invalid|MARQUEUR/);
});

test("le détail d’une exception réseau épuisée reste hors du résultat", timeout, async t => {
  const issue = issuing(t, () => { throw new Error("wrapper", { cause: { code: "UND_ERR_SOCKET", message: `https://local.invalid/${MARKER}` } }); });
  const result = await issue();
  assert.deepEqual(providerFailure(result), { category: "network", code: "UND_ERR_SOCKET", retries: 3 });
  assert.doesNotMatch(JSON.stringify(result), /local\.invalid|MARQUEUR/);
});

test("les événements Responses non projetés par Pi ne laissent ni outil à rejouer ni ancien code", timeout, async t => {
  for (const first of [
    { type: "response.web_search_call.in_progress" },
    { type: "response.output_item.added", item: { type: "web_search_call" } },
    { type: "error", code: "websocket_connection_limit_reached" },
  ]) {
    let calls = 0;
    const issue = issuing(t, (model, _, options) => {
      calls++;
      void options?.onProviderStreamEvent?.(first, model);
      const code = first.type !== "error" ? "stream_disconnected" : MARKER;
      void options?.onProviderStreamEvent?.({ type: "response.failed", response: { error: { code } } }, model);
      return failure(model, options, undefined, "Codex response failed");
    });
    const result = providerFailure(await issue());
    assert.equal(result?.category, first.type !== "error" ? "network" : "unknown");
    assert.equal(result?.partial, first.type !== "error" ? true : undefined);
    assert.equal(calls, 1);
  }
});

test("le code sûr seul précise le délai ou la coupure et un refus ne devient pas une panne", timeout, async t => {
  for (const [raw, category, code, retries] of [
    [`socket (${MARKER}) (UND_ERR_HEADERS_TIMEOUT)`, "timeout", "UND_ERR_HEADERS_TIMEOUT", 3],
    ["WebSocket stream closed before response.completed", "network", undefined, 3],
    ["OpenAI API error (403): service unavailable", "auth", undefined, 0],
    ["Error Code usage_limit_reached: rate limit", "quota", "usage_limit_reached", 0],
    ["opaque https://local.invalid/timeout/UND_ERR_SOCKET", "unknown", undefined, 0],
    ["Your account has been terminated", "auth", undefined, 0],
    ["Unterminated string in JSON", "unknown", undefined, 0],
    ["terminated", "network", undefined, 3],
    ["request_id=req_503_abc", "unknown", undefined, 0],
    ["Provider returned error", "unknown", undefined, 0],
    ["invalid_api_key: service unavailable", "auth", "invalid_api_key", 0],
  ] as const) {
    let calls = 0;
    const issue = issuing(t, (model, _, options) => { calls++; return failure(model, options, undefined, raw); });
    const details = providerFailure(await issue());
    assert.deepEqual([details?.category, details?.code, details?.retries, calls], [category, code, retries, retries + 1], raw);
  }
});

test("le démarrage d’un outil bloque la reprise même sans contenu final", timeout, async t => {
  let calls = 0;
  const issue = issuing(t, model => {
    calls++;
    const stream = createAssistantMessageEventStream();
    const partial = message(model, [cell("c1", "")], "pending");
    stream.push({ type: "start", partial: { ...partial, content: [] } });
    stream.push({ type: "toolcall_start", contentIndex: 0, partial });
    stream.push({ type: "error", reason: "error", error: { ...message(model, [], "error"), errorMessage: "terminated" } });
    return stream;
  });
  assert.equal(providerFailure(await issue())?.partial, true);
  assert.equal(calls, 1);
});

test("un flux coupé après un delta visible ne repart pas", timeout, async t => {
  let calls = 0, starts = 0;
  const { session: main, events } = await session(t, (model, _context, options) =>
    ++calls === 1 ? failure(model, options, undefined, "terminated", "début perdu") : reply(model, text("réponse entière")),
  { onAgent(agent) { agent.subscribe(event => { if (event.type === "message_start" && event.message.role === "assistant") starts++; }); } });
  await assert.rejects(main.runTurn("demande"), { message: "Provider error: network or stream interrupted. Output started. No automatic retry. Check completed actions before continuing." });
  assert.equal(calls, 1);
  const assistants = main.agent.state.messages.filter(item => item.role === "assistant");
  assert.equal(assistants.length, 1);
  assert.doesNotMatch(JSON.stringify(assistants), /début perdu/);
  assert.equal(starts, 1);
  assert.equal(events("model_retry").length, 0);
  assert.equal(events("assistant_message")[0]!.data.category, "network");
  assert.equal("httpStatus" in events("assistant_message")[0]!.data, false);
});

test("des erreurs passagères répétées finissent en échec avec leur catégorie", timeout, async t => {
  let calls = 0;
  const { session: main, events } = await session(t, (model, _context, options) => { calls++; return failure(model, options, 429, "429 Too Many Requests"); });
  await assert.rejects(main.run("demande"), { message: "Provider error after 3 retries: rate limit (429)." });
  assert.equal(calls, 4);
  assert.deepEqual(events("model_retry").map(event => [event.data.attempt, event.data.delayMs]), [[1, 1], [2, 2], [3, 4]]);
  const [failed] = events("assistant_message");
  assert.deepEqual([failed!.data.error, failed!.data.category, failed!.data.httpStatus, failed!.data.retries],
    ["Provider error after 3 retries: rate limit (429).", "rate_limit", 429, 3]);
});

test("une erreur définitive n'est pas réessayée", timeout, async t => {
  for (const [status, raw, expected] of [
    [401, "401 Incorrect API key provided", "Provider error: access denied (401)."],
    [429, "429 GoUsageLimitError: usage limit reached", "Provider error: quota or subscription exhausted (429)."],
    [400, "400 This model's maximum context length is 1000 tokens. However, your messages resulted in 5000 tokens", "Provider error: context too long (400)."],
    [400, "400 Invalid schema for function", "Provider error: request rejected (400)."],
    // Un texte qui ressemble à une panne passagère ne relance pas un statut définitif.
    [400, "400 max_tokens must be at most 500", "Provider error: request rejected (400)."],
    [401, "401 internal error validating key", "Provider error: access denied (401)."],
    [403, "403 request timeout", "Provider error: access denied (403)."],
    [404, "404 model not found, service unavailable", "Provider error: request rejected (404)."],
    [undefined, "panne sans motif connu", "Provider error: unclassified error. No automatic retry. Check provider status and any completed actions before continuing."],
  ] as const) {
    let calls = 0;
    const { session: main, events } = await session(t, (model, _context, options) => { calls++; return failure(model, options, status, raw); });
    await assert.rejects(main.run("demande"), { message: expected });
    assert.equal(calls, 1, raw);
    assert.equal(events("model_retry").length, 0);
  }
});

test("l'interruption coupe l'attente d'un nouvel essai", timeout, async t => {
  let calls = 0;
  const context = await session(t, (model, _context, options) => { calls++; return failure(model, options, 503, "503 overloaded"); },
    { modelRetry: { ...DEFAULT_MODEL_RETRY, baseDelayMs: 60_000 }, onTrace(event) { if (event.type === "model_retry") setTimeout(() => context.session.interrupt(), 10); } });
  const started = Date.now();
  await assert.rejects(context.session.runTurn("demande"), /interrupted/i);
  assert.ok(Date.now() - started < 10_000);
  assert.equal(calls, 1);
  assert.deepEqual(context.events("assistant_message").map(event => event.data.stopReason), ["aborted"]);
});

/** Le principal délègue puis affiche la remise ; le worker se reconnaît à sa mission. */
function delegating(child: (model: Call[0], options: Call[2], call: number) => ReturnType<StreamFn>): { stream: StreamFn; seen: () => string } {
  let mainCalls = 0, childCalls = 0, seen = "";
  return { seen: () => seen, stream(model, context, options) {
    const users = JSON.stringify(context.messages.filter(item => item.role === "user"));
    if (users.includes("mission-enfant")) return child(model, options, ++childCalls);
    if (++mainCalls === 1) return reply(model, [cell("c1", "h = await task.spawn('mission-enfant', name='ouvrier')\nr = await task.wait(h)\nprint(r.status, '|', r.error, '|', r.answer_text)")], "toolUse");
    seen = JSON.stringify(context.messages.filter(item => item.role === "toolResult"));
    return reply(model, text("fin"));
  } };
}

test("un sous-agent est sauvé par un nouvel essai", timeout, async t => {
  const { stream, seen } = delegating((model, options, call) => call === 1 ? failure(model, options, 503, "503 Service Unavailable") : reply(model, text("travail fait")));
  const { session: main, events } = await session(t, stream);
  assert.equal(await main.run("demande principale"), "fin");
  assert.match(seen(), /unstructured \| None \| travail fait/);
  const [retry] = events("model_retry");
  assert.deepEqual([retry!.agentId === "main", retry!.data.category, retry!.data.httpStatus], [false, "server", 503]);
  assert.deepEqual(events("agent_settled").filter(event => event.agentId !== "main").map(event => event.data.status), ["done"]);
});

test("un sous-agent en échec rend la catégorie au parent", timeout, async t => {
  const { stream, seen } = delegating((model, options) => failure(model, options, 429, `429 rate limit ${MARKER}`));
  const { session: main, events, journal } = await session(t, stream);
  assert.equal(await main.run("demande principale"), "fin");
  assert.match(seen(), /error \| Provider error after 3 retries: rate limit \(429\)\. The worker's Python runtime has closed\. Delegate again to continue\./);
  const settled = events("agent_settled").find(event => event.agentId !== "main")!;
  assert.deepEqual([settled.data.status, settled.data.category, settled.data.httpStatus], ["error", "rate_limit", 429]);
  assert.doesNotMatch(journal(), new RegExp(MARKER));
});

test("la compaction profite des mêmes nouveaux essais", timeout, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  let calls = 0;
  const retries: unknown[] = [];
  const model = access.resolve(selector);
  const agent = createPythonAgent(runtime, model, (current, _context, options) =>
    ++calls === 1 ? failure(current, options, 503, "503 overloaded") : reply(current, text("synthèse")),
  { modelRetry: fast, observe(event) { if (event.type === "model_retry") retries.push([event.purpose, event.attempt, event.category]); },
    compaction: { options: {}, notice: () => undefined, agentCallEnded: () => ({}),
      async transform(messages: unknown[], signal: AbortSignal | undefined, summarize: (request: { context: unknown; signal?: AbortSignal; maxTokens: number }) => Promise<AssistantMessage>) {
        if (calls === 0) assert.equal((await summarize({ context: normalizeContext({ messages: [{ role: "user", content: "résume", timestamp: 0 }] }), signal, maxTokens: 100 })).stopReason, "stop");
        return messages;
      } } as never });
  await agent.prompt("demande");
  assert.equal(calls, 3);
  assert.deepEqual(retries, [["compaction", 1, "server"]]);
});

test("le délai demandé par le fournisseur est respecté et borné", timeout, async t => {
  let requests = 0, headers: Record<string, string> = { "retry-after-ms": "120" };
  t.mock.method(globalThis, "fetch", async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => {
    if (++requests === 1) return new Response(JSON.stringify({ error: { message: "rate limit", type: "rate_limit" } }), { status: 429, headers: { "content-type": "application/json", ...headers } });
    const chunk = { id: "t", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  // Horloge simulée : l'attente du transport de Pi ne dort pas réellement.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => { for (let turn = 0; turn < 50; turn++) await new Promise(resolve => setImmediate(resolve)); };
  const context = normalizeContext({ messages: [{ role: "user", content: "essai", timestamp: 0 }] });
  const call = async (access: ReturnType<typeof createModelAccess>) => (await (await access.stream(access.resolve(DEFAULT_MODEL), context, {})).result()).stopReason;
  try {
    const go = createModelAccess({ OPENCODE_GO_API_KEY: "test-go" }, { retry: { maxRetries: 2, maxRetryDelayMs: 1000 } });
    const first = call(go);
    await settle();
    t.mock.timers.tick(119);
    await settle();
    assert.equal(requests, 1, "la requête ne repart pas avant le délai demandé");
    t.mock.timers.tick(1);
    assert.equal(await first, "stop");
    assert.equal(requests, 2);
    // Au-delà de l'attente maximale, Pi rend l'erreur sans attendre.
    requests = 0; headers = { "retry-after": "3600" };
    assert.equal(await call(go), "error");
    assert.equal(requests, 1);
    // Sans réglage, comme chez Pi : le transport ne relance pas.
    requests = 0; headers = { "retry-after-ms": "1" };
    assert.equal(await call(createModelAccess({ OPENCODE_GO_API_KEY: "test-go" })), "error");
    assert.equal(requests, 1);
    assert.deepEqual(DEFAULT_PROVIDER_RETRY, { maxRetries: 0, maxRetryDelayMs: 60_000 });
  } finally { t.mock.timers.reset(); }
});

class Peer implements EnginePeer {
  raw = "";
  send(json: string): void { this.raw += json; }
  close(): void {}
  buffered(): number { return 0; }
}

test("le journal et les trames ne portent ni message brut ni secret", timeout, async t => {
  let hub: EngineHub | undefined;
  const pending: [string, unknown[]][] = [];
  const context = await session(t, (model, _context, options) => failure(model, options, 503, `503 overloaded ${MARKER}`), {
    onAgent(agent, id) { if (hub) hub.onAgent(agent, id); else pending.push(["agent", [agent, id]]); },
    onTrace(event) { hub?.onTrace(event); } });
  hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => Promise.resolve("") }, context.log);
  for (const [, args] of pending) hub.onAgent(...args as Parameters<EngineHub["onAgent"]>);
  const peer = new Peer();
  hub.attach(peer);
  await assert.rejects(context.session.runTurn("demande"), { message: "Provider error after 3 retries: server error (503)." });
  assert.equal(context.events("model_retry").length, 3);
  assert.match(peer.raw, /model_retry/);
  assert.doesNotMatch(context.journal(), new RegExp(MARKER));
  assert.doesNotMatch(peer.raw, new RegExp(MARKER));
  assert.doesNotMatch(context.journal() + peer.raw, /overloaded/);
});

test("les nouveaux essais se règlent par option, variable d'environnement et préférence", () => {
  const parsed = parseSubagentsArgs(["--model-retries", "5", "--model-retry-max-wait", "30", "--chat"]);
  assert.deepEqual([parsed.modelRetries, parsed.modelRetryMaxWait, parsed.args], [5, 30, ["--chat"]]);
  assert.throws(() => parseSubagentsArgs(["--model-retries", "onze"]), /--model-retries expects an integer from 0 to 10/);
  assert.throws(() => parseSubagentsArgs(["--model-retries", "1", "--model-retries", "2"]), /only once/);
  const env = { OCTAVE_MODEL_RETRIES: "2", OCTAVE_MODEL_RETRY_MAX_WAIT: "20" }, preferences = { modelRetries: 1, modelRetryMaxWait: 10 };
  assert.deepEqual(modelRetrySettings(parsed, env, preferences), {
    policy: { enabled: true, maxRetries: 5, baseDelayMs: 2000, maxAgentDelayMs: 30_000 }, provider: { maxRetries: 0, maxRetryDelayMs: 30_000 } });
  assert.deepEqual(modelRetrySettings({}, env, preferences).policy, { enabled: true, maxRetries: 2, baseDelayMs: 2000, maxAgentDelayMs: 20_000 });
  assert.deepEqual(modelRetrySettings({}, {}, preferences).policy, { enabled: true, maxRetries: 1, baseDelayMs: 2000, maxAgentDelayMs: 10_000 });
  // Sans réglage : les valeurs par défaut de `pi-coding-agent`, dont aucun essai du transport.
  assert.deepEqual(modelRetrySettings({}, {}), {
    policy: { enabled: true, maxRetries: 3, baseDelayMs: 2000, maxAgentDelayMs: 60_000 }, provider: { maxRetries: 0, maxRetryDelayMs: 60_000 } });
  assert.deepEqual(modelRetrySettings({}, { OCTAVE_MODEL_RETRIES: "0", OCTAVE_PROVIDER_RETRIES: "4" }),
    { policy: { enabled: false, maxRetries: 0, baseDelayMs: 2000, maxAgentDelayMs: 60_000 }, provider: { maxRetries: 0, maxRetryDelayMs: 60_000 } });
  assert.equal(modelRetrySettings({}, { OCTAVE_PROVIDER_RETRIES: "4" }).provider.maxRetries, 4);
  assert.throws(() => modelRetrySettings({}, { OCTAVE_MODEL_RETRIES: "-1" }), /OCTAVE_MODEL_RETRIES expects an integer from 0 to 10/);
  const directory = mkdtempSync(join(tmpdir(), "octave-preferences-"));
  try {
    writePreferences(directory, { modelRetries: 0, modelRetryMaxWait: 15 });
    assert.deepEqual(readPreferences(directory), { modelRetries: 0, modelRetryMaxWait: 15 });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("un statut transitoire et une exception réseau partagent le même budget", timeout, async t => {
  let calls = 0;
  const { session: main } = await session(t, (model, _, options) => {
    assert.equal(options?.maxRetries, 0);
    if (++calls === 1) return failure(model, options, 408, "délai");
    if (calls === 2) throw new Error("ECONNRESET");
    return reply(model, text("repris"));
  });
  assert.equal(await main.runTurn("test"), "repris");
  assert.equal(calls, 3);
});

test("le délai serveur trop long suspend aussi les appels suivants", timeout, async t => {
  let calls = 0;
  const { session: main } = await session(t, (model, _, options) => {
    calls++;
    void options?.onResponse?.({ status: 429, headers: { "Retry-After": "120" } }, model);
    return failure(model, options, undefined, "patientez");
  });
  await assert.rejects(main.runTurn("une fois"), /Next retry available at/);
  await assert.rejects(main.runTurn("encore"), /Next retry available at/);
  assert.equal(calls, 1);
});

test("un fournisseur silencieux libère le tour sans attendre sa réponse tardive", timeout, async t => {
  let calls = 0;
  const { session: main } = await session(t, model => ++calls === 1 ? createAssistantMessageEventStream() : reply(model, text("ok")),
    { modelRetry: { ...fast, maxRetries: 0, idleMs: 30, timeoutMs: 1000 } });
  await assert.rejects(main.runTurn("premier"), /timeout/);
  assert.equal(await main.runTurn("suivant"), "ok");
});

test("les appels simultanés partagent les essais supplémentaires du fournisseur", timeout, async () => {
  const { withModelRetry } = await import("../src/model-retry.ts");
  let calls = 0;
  const send = withModelRetry((model, _, options) => {
    calls++;
    return failure(model, options, 503, "occupé");
  }, fast);
  const context = normalizeContext({ messages: [{ role: "user", content: "essai", timestamp: 0 }] });
  await Promise.all(Array.from({ length: 5 }, async () => (await send(access.resolve(selector), context, {})).result()));
  assert.equal(calls, 8);
});

/** Appels directs au transport surveillé, tous dans la même session. La fin du test libère ceux qui restent. */
function issuing(t: TestContext, stream: StreamFn, policy: Parameters<typeof withModelRetry>[1] = fast, coordinator?: RetryCoordinator) {
  const send = withModelRetry(stream, policy, undefined, coordinator), context = normalizeContext({ messages: [{ role: "user", content: "essai", timestamp: 0 }] });
  const end = new AbortController();
  t.after(() => end.abort());
  return async (signal = end.signal) => (await send(access.resolve(selector), context, { signal })).result();
}

test("un succès rend le budget commun aux appels qui se chevauchent sans répit", timeout, async t => {
  const long = createAssistantMessageEventStream();
  let calls = 0;
  const issue = issuing(t, (model, _, options) => {
    if (++calls === 1) return long;
    return calls % 2 === 0 ? failure(model, options, 503, "occupé") : reply(model, text("ok"));
  });
  // Un agent génère pendant tout ce temps : le fournisseur n'est jamais sans appel en cours.
  const held = issue();
  for (let outage = 1; outage <= 5; outage++) assert.equal((await issue()).stopReason, "stop", `panne isolée ${outage}`);
  assert.equal(calls, 11);
  long.push({ type: "done", reason: "stop", message: message(access.resolve(selector), text("fin"), "stop") });
  long.end();
  assert.equal((await held).stopReason, "stop");
});

test("le délai fournisseur est partagé dès la réception des en-têtes", timeout, async () => {
  const { withModelRetry } = await import("../src/model-retry.ts");
  let calls = 0;
  const send = withModelRetry((model, _, options) => {
    calls++;
    void options?.onResponse?.({ status: 429, headers: { "Retry-After": "120" } }, model);
    return createAssistantMessageEventStream();
  }, { ...fast, maxRetries: 0, idleMs: 40 });
  const context = normalizeContext({ messages: [{ role: "user", content: "essai", timestamp: 0 }] });
  await Promise.all([1, 2].map(async () => (await send(access.resolve(selector), context, {})).result()));
  assert.equal(calls, 1);
});

test("une limite de quota structurée arrête les essais au premier refus", timeout, async t => {
  let calls = 0;
  const { session: main, events } = await session(t, () => {
    calls++;
    throw Object.assign(new Error("service unavailable"), { status: 429, code: "insufficient_quota" });
  });
  await assert.rejects(main.runTurn("essai"), /quota/);
  assert.equal(events("assistant_message")[0]?.data.category, "quota");
  assert.equal(calls, 1);
});

/** Réponse que le test fait avancer. */
function gated() {
  const model = access.resolve(selector), events = createAssistantMessageEventStream(), final = message(model, text("ok"), "stop");
  return { events,
    begin() { events.push({ type: "start", partial: { ...final, content: [] } }); events.push({ type: "text_start", contentIndex: 0, partial: final }); },
    finish() { events.push({ type: "done", reason: "stop", message: final }); events.end(); },
    fail(errorMessage: string) { events.push({ type: "error", reason: "error", error: { ...message(model, [], "error"), errorMessage } }); events.end(); } };
}
/** Laisse à tout ce qui peut avancer sans horloge l'occasion de le faire. */
const settle = async () => { for (let turn = 0; turn < 50; turn++) await new Promise(resolve => setImmediate(resolve)); };
const until = async (reached: () => boolean) => {
  for (const limit = Date.now() + 10_000; !reached(); await new Promise(resolve => setImmediate(resolve))) assert.ok(Date.now() < limit, `jamais atteint : ${reached}`);
};

/** Un fournisseur tombé, donc suspendu, puis revenu : ses réponses suivantes sont pilotées par le test, dans l'ordre des requêtes. */
async function afterOutage(t: TestContext, baseDelayMs = 5) {
  const answers: ReturnType<typeof gated>[] = [];
  let calls = 0;
  const coordinator = new RetryCoordinator(), policy = { ...fast, baseDelayMs };
  const stream: StreamFn = (model, _, options) => {
    if (++calls <= 4) return failure(model, options, 503, "occupé");
    answers.push(gated());
    return answers.at(-1)!.events;
  };
  const issue = issuing(t, stream, policy, coordinator);
  assert.equal(providerFailure(await issue())?.retries, 3);
  return { answers, issue, hurried: issuing(t, stream, { ...policy, timeoutMs: 100 }, coordinator) };
}

test("après des pannes répétées un seul appel vérifie le retour du fournisseur", timeout, async t => {
  const { answers, issue } = await afterOutage(t);
  const responses = Promise.all([issue(), issue(), issue()]);
  await until(() => answers.length > 0);
  await settle();
  assert.equal(answers.length, 1, "une seule requête avant le verdict");
  answers[0]!.finish();
  await until(() => answers.length === 3);
  for (const answer of answers.slice(1)) answer.finish();
  assert.deepEqual((await responses).map(response => response.stopReason), ["stop", "stop", "stop"]);
  const next = issue();
  await until(() => answers.length === 4);
  answers[3]!.finish();
  assert.equal((await next).stopReason, "stop");
});

test("le premier fragment du contrôle libère les autres appels, puis ce contrôle redevient un appel ordinaire", timeout, async t => {
  const { answers, issue } = await afterOutage(t);
  const probe = issue(), others = Promise.all([issue(), issue()]);
  await until(() => answers.length > 0);
  answers[0]!.begin();
  await until(() => answers.length === 3);
  for (const answer of answers.slice(1)) answer.finish();
  assert.deepEqual((await others).map(response => response.stopReason), ["stop", "stop"], "la génération du contrôle dure encore");
  answers[0]!.fail("terminated");
  assert.equal(providerFailure(await probe)?.retries, 0, "le contrôle a déjà émis du texte");
  assert.equal(answers.length, 3);
  const next = issue();
  await until(() => answers.length === 4);
  answers[3]!.finish();
  assert.equal((await next).stopReason, "stop");
});

test("un contrôle interrompu passe la main à un seul appel en attente", timeout, async t => {
  for (const sent of [false, true]) {
    const { answers, issue } = await afterOutage(t), stop = new AbortController();
    const probe = issue(stop.signal), others = Promise.all([issue(), issue()]);
    if (sent) await until(() => answers.length > 0);
    const taken = answers.length;
    stop.abort();
    assert.equal((await probe).stopReason, "aborted");
    await until(() => answers.length > taken);
    await settle();
    assert.equal(answers.length, taken + 1, "une seule relève à la fois");
    answers.at(-1)!.finish();
    await until(() => answers.length === taken + 2);
    answers.at(-1)!.finish();
    assert.deepEqual((await others).map(response => response.stopReason), ["stop", "stop"]);
  }
});

test("un contrôle raté fait échouer les appels en attente sans rien envoyer", timeout, async t => {
  const { answers, issue } = await afterOutage(t, 50);
  const responses = Promise.all([issue(), issue(), issue()]);
  await until(() => answers.length > 0);
  const failed = Date.now();
  answers[0]!.fail("terminated");
  const failures = (await responses).map(providerFailure);
  assert.deepEqual(failures.map(failure => failure?.category), ["network", "network", "network"]);
  for (const waiting of failures.slice(1)) assert.ok(waiting!.retryAt! >= failed + 200, "la date annoncée est celle du prochain contrôle");
  assert.equal(answers.length, 1);
});

test("un appel en attente du contrôle garde son propre arrêt et son propre délai", timeout, async t => {
  const { answers, issue, hurried } = await afterOutage(t), stop = new AbortController();
  const probe = issue(), stopped = issue(stop.signal), late = hurried();
  await until(() => answers.length > 0);
  stop.abort();
  assert.equal((await stopped).stopReason, "aborted");
  assert.equal(providerFailure(await late)?.category, "timeout");
  assert.equal(answers.length, 1);
  answers[0]!.finish();
  assert.equal((await probe).stopReason, "stop");
});

test("changer de compte ou de clé lève la suspension du fournisseur", timeout, async t => {
  for (const [name, change] of [
    [DEFAULT_MODEL, own => own.setKey("opencode-go", "nouvelle-cle-de-test")],
    [DEFAULT_MODEL, own => own.forget("opencode-go")],
    [selector, own => own.logout("openai")],
  ] as [string, (own: typeof access) => Promise<void>][]) {
    const own = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only" }, { credentials: new InMemoryCredentialStore() });
    let calls = 0;
    const { session: main } = await session(t, (model, _, options) => {
      if (++calls > 1) return reply(model, text("autre compte"));
      void options?.onResponse?.({ status: 429, headers: { "Retry-After": "10800" } }, model);
      return failure(model, options, undefined, "limite de cinq heures");
    }, {}, own, name);
    await assert.rejects(main.runTurn("ancien compte"), /Next retry available at/);
    await assert.rejects(main.runTurn("ancien compte encore"), /Next retry available at/);
    assert.equal(calls, 1);
    await change(own);
    assert.equal(await main.runTurn("nouveau compte"), "autre compte");
  }
});

test("une clé changée depuis une autre session lève aussi la suspension", timeout, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "octave-cle-partagee-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const open = async () => { const own = createModelAccess({}, await createModelAuth(directory)); await own.initialize(); return own; };
  const other = await open();
  await other.setKey("opencode-go", "premiere-cle-de-test");
  assert.match(other.credentialVersion!("opencode-go"), /^[0-9a-f]{64}$/, "la clé ne sort pas de l'accès aux modèles");
  let calls = 0;
  const { session: main } = await session(t, (model, _, options) => {
    if (++calls > 1) return reply(model, text("nouvelle clé"));
    void options?.onResponse?.({ status: 429, headers: { "Retry-After": "10800" } }, model);
    return failure(model, options, undefined, "limite de cinq heures");
  }, {}, await open(), DEFAULT_MODEL);
  await assert.rejects(main.runTurn("ancienne clé"), /Next retry available at/);
  await assert.rejects(main.runTurn("ancienne clé encore"), /Next retry available at/);
  assert.equal(calls, 1);
  await other.setKey("opencode-go", "seconde-cle-de-test");
  assert.equal(await main.runTurn("nouvelle clé"), "nouvelle clé");
});

test("un autre compte ChatGPT connecté depuis une autre session se distingue, un jeton renouvelé non", timeout, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "octave-compte-partage-")));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const own = createModelAccess({}, await createModelAuth(directory)), other = await createModelAuth(directory);
  const version = () => own.credentialVersion!("openai");
  // Ce que Pi garde d'une connexion ChatGPT : pas de compte, mais un client émis à chaque connexion et repris au renouvellement.
  const signIn = (clientId: string, token: string) => other.credentials.modify("openai", async () =>
    ({ type: "oauth", access: `acces-${token}`, refresh: `renouvellement-${token}`, expires: Date.now() + 3_600_000, clientId, scopes: [] }));
  const signedOut = version();
  await signIn("client-du-premier-compte", "un");
  const first = version();
  assert.notEqual(first, signedOut);
  await signIn("client-du-premier-compte", "deux");
  assert.equal(version(), first);
  await signIn("client-du-second-compte", "trois");
  assert.notEqual(version(), first);
});

test("un refus tardif de l'ancien compte ne suspend pas le nouveau", timeout, async t => {
  let calls = 0, version = 1, refuse = () => {};
  const issue = issuing(t, (model, _, options) => {
    if (++calls > 1) return reply(model, text("ok"));
    const answer = gated();
    refuse = () => { void options?.onResponse?.({ status: 429, headers: { "Retry-After": "120" } }, model); answer.fail("limite"); };
    return answer.events;
  }, fast, new RetryCoordinator(() => String(version)));
  const old = issue();
  version++;
  refuse();
  assert.equal((await old).stopReason, "error");
  assert.equal((await issue()).stopReason, "stop");
});
