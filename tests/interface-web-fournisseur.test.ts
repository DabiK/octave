import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { parseFrame } from "../gui/src/protocol/frames.ts";
import type { Frame } from "../gui/src/protocol/frames.ts";
import { NO_LIMITS, providerChip, providerView, resetIn } from "../gui/src/lib/provider-usage.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { GO_USAGE_URL, OTHER_HEADERS, OTHER_VALUE_CHARS, ProviderUsageMeter, meterStream, readGoUsage, readLimitHeaders } from "../src/provider-usage.ts";
import type { ProviderUsage } from "../src/provider-usage.ts";
import { SessionLog } from "../src/session-log.ts";

const at = Date.parse("2026-12-16T10:00:00.000Z");
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const byId = <T extends { id: string }>(items: T[]) => Object.fromEntries(items.map(item => [item.id, item]));

class Peer implements EnginePeer {
  frames: EngineMessage[] = [];
  send(json: string): void { this.frames.push(JSON.parse(json) as EngineMessage); }
  close(): void {}
  buffered(): number { return 0; }
}

function respond(model: Parameters<StreamFn>[0], usage: unknown) {
  const message = { role: "assistant", content: [{ type: "text", text: "ok" }], api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: 1, usage } as AssistantMessage;
  const events = createAssistantMessageEventStream();
  events.push({ type: "done", message, reason: "stop" });
  events.end();
  return events;
}
const context = (messages: unknown[] = []) => ({ messages }) as unknown as Parameters<StreamFn>[1];
const counts = (input: number, output: number, cacheRead = 0, cacheWrite = 0) =>
  ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

test("le moteur range les en-têtes de limite d'une réponse en fenêtres de quota", () => {
  // Famille documentée par OpenAI : limite, restant et délai de remise à zéro, en requêtes et en jetons.
  const rate = readLimitHeaders({
    "x-ratelimit-limit-requests": "60", "x-ratelimit-remaining-requests": "59", "x-ratelimit-reset-requests": "1s",
    "x-ratelimit-limit-tokens": "150000", "x-ratelimit-remaining-tokens": "149984", "x-ratelimit-reset-tokens": "6m0s",
    "X-RateLimit-Limit-Project-Tokens": "60000", "x-ratelimit-remaining-project-tokens": "57000", "x-ratelimit-reset-project-tokens": "illisible",
  }, at);
  assert.deepEqual(rate.windows, [
    { id: "requests", label: "Requests (rate limit)", unit: "requests", limit: 60, remaining: 59, resetsAt: "2026-12-16T10:00:01.000Z" },
    { id: "tokens", label: "Tokens (rate limit)", unit: "tokens", limit: 150_000, remaining: 149_984, resetsAt: "2026-12-16T10:06:00.000Z" },
    { id: "project-tokens", label: "Project tokens (rate limit)", unit: "tokens", limit: 60_000, remaining: 57_000 },
  ]);
  assert.deepEqual(rate.other, [{ name: "x-ratelimit-reset-project-tokens", value: "illisible" }], "une remise à zéro illisible n'est pas devinée : elle reste visible telle quelle");

  // Fenêtres en pourcentage utilisé, telles que le client Codex les lit : le libellé vient de la durée annoncée, jamais du rang.
  const windows = readLimitHeaders({
    "x-codex-primary-used-percent": "42.5", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": "1797422400",
    "x-codex-secondary-used-percent": "7", "x-codex-secondary-window-minutes": "10080",
  }, at).windows;
  assert.deepEqual(windows, [
    { id: "codex:primary", label: "5 hours", unit: "percent", usedPercent: 42.5, windowMinutes: 300, resetsAt: new Date(1797422400 * 1000).toISOString() },
    { id: "codex:secondary", label: "Week", unit: "percent", usedPercent: 7, windowMinutes: 10_080 },
  ]);
  const unnamed = readLimitHeaders({ "x-codex-primary-used-percent": "12", "x-codex-secondary-used-percent": "abc", "x-codex-secondary-window-minutes": "43200" }, at);
  assert.deepEqual(unnamed.windows, [{ id: "codex:primary", label: "Primary window", unit: "percent", usedPercent: 12 }], "sans durée annoncée, aucun nom de fenêtre n'est supposé");
  assert.deepEqual(readLimitHeaders({ "x-codex-primary-used-percent": "1", "x-codex-primary-window-minutes": "43200" }, at).windows[0]?.label, "30 days");
  assert.deepEqual(readLimitHeaders({ "x-codex-primary-used-percent": "1", "x-codex-primary-window-minutes": "90" }, at).windows[0]?.label, "90 min");

  const meter = new ProviderUsageMeter();
  assert.deepEqual(meter.snapshot(), { providers: [] });
  meter.response("openai", 200, { "x-ratelimit-limit-requests": "60", "x-ratelimit-remaining-requests": "12" }, at);
  meter.response("openai", 200, { "content-type": "text/event-stream" }, at + 5000);
  assert.deepEqual(meter.snapshot().providers, [{ id: "openai", models: [],
    limits: { at: "2026-12-16T10:00:00.000Z", status: 200, windows: [{ id: "requests", label: "Requests (rate limit)", unit: "requests", limit: 60, remaining: 12 }], other: [] } }]);
  // Un refus garde ses en-têtes : c'est souvent là que le fournisseur dit la limite atteinte.
  meter.response("openai", 429, { "x-ratelimit-limit-requests": "60", "x-ratelimit-remaining-requests": "0", "retry-after": "20" }, at + 9000);
  const refused = meter.snapshot().providers[0]!.limits!;
  assert.deepEqual([refused.status, refused.at, refused.windows[0]!.remaining, refused.other], [429, "2026-12-16T10:00:09.000Z", 0, [{ name: "retry-after", value: "20" }]]);
  // Un refus qui ne porte que `retry-after` garde les fenêtres déjà vues, datées de la réponse qui les portait.
  meter.response("openai", 429, { "retry-after": "45" }, at + 20_000);
  const kept = meter.snapshot().providers[0]!.limits!;
  assert.deepEqual([kept.at, kept.status, kept.windows.length, kept.other], ["2026-12-16T10:00:09.000Z", 429, 1, [{ name: "retry-after", value: "45" }]]);
  meter.response("opencode-go", 429, { "retry-after": "5" }, at);
  assert.deepEqual(meter.snapshot().providers[1]!.limits, { at: "2026-12-16T10:00:00.000Z", status: 429, windows: [], other: [{ name: "retry-after", value: "5" }] });
});

test("un en-tête d'authentification, d'identifiant ou de cookie n'est jamais retenu", () => {
  const secrets = { authorization: "Bearer SECRET-JETON", "set-cookie": "session=SECRET-COOKIE; Path=/", cookie: "SECRET-COOKIE-2", "x-request-id": "req_SECRET-ID",
    "openai-organization": "org-SECRET-ORG", "chatgpt-account-id": "SECRET-COMPTE", "x-api-key": "SECRET-CLE", "x-ratelimit-session-token": "SECRET-SESSION",
    "x-quota-user": "SECRET-USER", "cf-ray": "SECRET-RAY", "x-ratelimit-request-id": "SECRET-REQ" };
  const meter = new ProviderUsageMeter();
  meter.response("openai", 200, { ...secrets, "x-ratelimit-remaining-tokens": "149984", "x-ratelimit-limit-tokens": "150000" }, at);
  const kept = JSON.stringify(meter.snapshot());
  for (const [name, value] of Object.entries(secrets)) {
    assert.ok(!kept.includes(name), `nom écarté : ${name}`);
    assert.ok(!kept.includes(value) && !kept.includes("SECRET"), `valeur écartée : ${name}`);
  }
  assert.deepEqual(meter.snapshot().providers[0]!.limits!.windows, [{ id: "tokens", label: "Tokens (rate limit)", unit: "tokens", limit: 150_000, remaining: 149_984 }],
    "« tokens » dans un nom de limite ne le fait pas prendre pour un jeton d'accès");
  assert.deepEqual(readLimitHeaders(secrets, at), { windows: [], other: [] });
});

test("les en-têtes de limite non reconnus sont gardés bornés", () => {
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`x-quota-inconnu-${String(index).padStart(2, "0")}`, String(index)]));
  const read = readLimitHeaders({ ...many, "x-ratelimit-limit-images": "x".repeat(500), "content-type": "application/json", "x-envoy-upstream-service-time": "12", server: "cloudflare" }, at);
  assert.equal(read.windows.length, 0);
  assert.equal(read.other.length, OTHER_HEADERS);
  assert.ok(read.other.every(header => header.value.length <= OTHER_VALUE_CHARS && header.name.length <= 64));
  assert.ok(!read.other.some(header => ["content-type", "server", "x-envoy-upstream-service-time"].includes(header.name)), "un en-tête sans rapport avec une limite est écarté");
  const odd = readLimitHeaders({ "X-RateLimit-Limit-Images": "x".repeat(500), "retry-after": "30", "x-codex-rate-limit-reached-type": "rate_limit_reached\u0007\n",
    "x-ratelimit-limit-requests": "soixante", ["x-ratelimit-" + "n".repeat(100)]: "1" }, at);
  assert.deepEqual(odd.windows, []);
  assert.deepEqual(odd.other, [
    { name: "retry-after", value: "30" }, { name: "x-codex-rate-limit-reached-type", value: "rate_limit_reached" },
    { name: "x-ratelimit-limit-images", value: "x".repeat(OTHER_VALUE_CHARS - 1) + "…" }, { name: "x-ratelimit-limit-requests", value: "soixante" },
  ], "noms en minuscules, triés ; valeur coupée ; un nom démesuré est écarté ; une valeur connue mais illisible reste visible");
});

test("le moteur compte la consommation de la session par fournisseur et par modèle", async t => {
  const access = createModelAccess({ OPENAI_API_KEY: "test-only", OPENCODE_GO_API_KEY: "test-only" });
  const mini = access.resolve("openai/gpt-4.1-mini"), flash = access.resolve("opencode-go/deepseek-v4.1-flash");
  const meter = new ProviderUsageMeter();
  const usages: unknown[] = [counts(100, 20, 300, 5), counts(50, 10), undefined, { input: -4, output: "x", cacheRead: 2.5, cacheWrite: 7 }, counts(1000, 200, 4000)];
  const seen: unknown[] = [];
  // Le principal et ses sous-agents passent par le même flux : chaque appel est compté sous son modèle.
  const stream = meterStream((model, _context, options) => {
    void options?.onResponse?.({ status: 200, headers: { "x-ratelimit-limit-requests": "60", "x-ratelimit-remaining-requests": "58" } }, model);
    return respond(model, usages.shift());
  }, meter);
  for (const model of [mini, mini, mini, mini]) await (await stream(model, context(), { onResponse: response => { seen.push(response.status); } })).result();
  await (await stream(flash, context())).result();
  await tick();
  const snapshot = byId(meter.snapshot().providers);
  assert.deepEqual(snapshot.openai!.models, [{ model: "gpt-4.1-mini", calls: 4, input: 150, output: 30, cacheRead: 300, cacheWrite: 12 }],
    "un usage absent ou illisible compte l'appel sans inventer de jetons");
  assert.deepEqual(snapshot["opencode-go"]!.models, [{ model: "deepseek-v4.1-flash", calls: 1, input: 1000, output: 200, cacheRead: 4000, cacheWrite: 0 }]);
  assert.deepEqual(seen, [200, 200, 200, 200], "le rappel de l'appelant reste servi");
  assert.equal(snapshot.openai!.limits!.windows[0]!.remaining, 58);
  // Un flux qui échoue ou un rappel qui lève ne gêne pas l'appel.
  const broken = meterStream((model, _context, options) => { void options?.onResponse?.({ status: 200, headers: null as unknown as Record<string, string> }, model); return respond(model, counts(1, 1)); }, meter);
  assert.equal((await (await broken(mini, context())).result()).stopReason, "stop");

  // Bout en bout, hors réseau : le transport de Pi remet les en-têtes de la réponse au moteur, qui les garde par fournisseur.
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init), body = JSON.parse(await request.text()) as { model: string };
    requests.push(new URL(request.url).host);
    const chunk = (delta: object, finish_reason: string | null, usage?: object) => ({ id: "essai", object: "chat.completion.chunk", created: 0, model: body.model,
      choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) });
    return new Response([chunk({ role: "assistant", content: "A" }, null), chunk({}, "stop", { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140,
      prompt_tokens_details: { cached_tokens: 100 }, completion_tokens_details: { reasoning_tokens: 0 } })].map(item => `data: ${JSON.stringify(item)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream", "x-ratelimit-limit-requests": "500", "x-ratelimit-remaining-requests": "499", "x-ratelimit-reset-requests": "2m30s",
      "x-request-id": "req_SECRET", "set-cookie": "session=SECRET" } });
  });
  const real = createModelAccess({ OPENCODE_GO_API_KEY: "cle-de-test-locale" });
  assert.deepEqual(real.providerUsage(), { providers: [] });
  const answer = await (await real.stream(real.resolve("opencode-go/deepseek-v4.1-flash"), context([{ role: "user", content: "Bonjour", timestamp: 1 }]))).result();
  assert.equal(answer.stopReason, "stop");
  await tick();
  assert.deepEqual(requests, ["opencode.ai"], "seule la requête interceptée est partie");
  const [go] = real.providerUsage().providers;
  assert.deepEqual([go!.id, go!.limits!.status, go!.limits!.other], ["opencode-go", 200, []]);
  const [window] = go!.limits!.windows;
  assert.deepEqual([window!.id, window!.limit, window!.remaining], ["requests", 500, 499]);
  assert.equal(Date.parse(window!.resetsAt!) - Date.parse(go!.limits!.at), 150_000);
  assert.deepEqual(go!.models, [{ model: "deepseek-v4.1-flash", calls: 1, input: 20, output: 20, cacheRead: 100, cacheWrite: 0 }]);
  assert.ok(!JSON.stringify(real.providerUsage()).includes("SECRET"));
});

test("le moteur rend l'analytique du fournisseur au seul client qui la demande", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-fournisseur-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/gpt-4.1-mini", environment: { TEST_SECRET: "valeur-tres-secrete" } });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const meter = new ProviderUsageMeter();
  meter.response("openai", 200, { "x-codex-primary-used-percent": "40", "x-codex-primary-window-minutes": "300", "x-quota-note": "valeur-tres-secrete" }, at);
  meter.consumed("openai", "gpt-4.1-mini", counts(10, 5, 20));
  let release = () => {};
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: () => new Promise<string>(resolve => { release = () => resolve("fini"); }) }, log);
  const asker = new Peer(), other = new Peer();
  hub.attach(asker);
  hub.attach(other);
  const replayed = other.frames.length;
  hub.handle(asker, JSON.stringify({ type: "provider_usage", id: "a" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "a", ok: false, reason: "Provider analytics are unavailable on this engine." });
  hub.bindProviderUsage(() => meter.snapshot());
  // Lecture de l'état JavaScript : elle reste possible pendant un tour.
  hub.handle(asker, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  await tick();
  hub.handle(asker, JSON.stringify({ type: "provider_usage", id: "b" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "b", ok: true });
  assert.deepEqual(asker.frames.at(-2), { type: "provider_usage", request: "b", usage: { providers: [{ id: "openai",
    limits: { at: "2026-12-16T10:00:00.000Z", status: 200, windows: [{ id: "codex:primary", label: "5 hours", unit: "percent", usedPercent: 40, windowMinutes: 300 }],
      other: [{ name: "x-quota-note", value: "[REDACTED]" }] },
    models: [{ model: "gpt-4.1-mini", calls: 1, input: 10, output: 5, cacheRead: 20, cacheWrite: 0 }] }] } });
  assert.ok(!other.frames.slice(replayed).some(frame => frame.type === "provider_usage" || frame.type === "ack"), "l'autre client ne reçoit rien");
  hub.bindProviderUsage(() => { throw new Error("panne"); });
  hub.handle(asker, JSON.stringify({ type: "provider_usage", id: "c" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "c", ok: false, reason: "Could not read provider analytics." });
  release();
  await hub.waitForTurn();
  assert.deepEqual(parseCommand(JSON.stringify({ type: "provider_usage", id: "d" })), { type: "provider_usage", id: "d" });
});

test("la page range les fenêtres de quota et la consommation du fournisseur", () => {
  const hello = (sessionId: string) => ({ type: "hello", protocol: 1, schemaVersion: 1, sessionId, model: "openai/gpt-essai", activity: "idle" }) as Frame;
  const state = initialState();
  reduce(state, hello("s1"));
  assert.equal(state.providerUsage, undefined);
  const usage = { providers: [
    { id: "openai", limits: { at: "2026-12-16T10:00:00.000Z", status: 200, windows: [
      { id: "codex:primary", label: "5 hours", unit: "percent", usedPercent: 42.5, windowMinutes: 300, resetsAt: "2026-12-16T12:05:00.000Z" },
      { id: "requests", label: "Requests (rate limit)", unit: "requests", limit: 60, remaining: 15, resetsAt: "2026-12-16T10:00:40.000Z" },
      { id: "tokens", label: "Tokens (rate limit)", unit: "tokens", limit: 150_000, remaining: 149_984 },
      { id: "seule", label: "Restant seul", unit: "tokens", remaining: 1200 },
      { id: "vide", label: "Sans chiffre", unit: "tokens" }, { id: "mauvaise", label: "Négative", unit: "tokens", limit: -3, remaining: 1 }, { label: "sans identifiant", unit: "tokens", limit: 1 }, "illisible",
    ], other: [{ name: "retry-after", value: "20" }, { name: 3, value: "x" }, "illisible"] },
      models: [{ model: "gpt-essai", calls: 3, input: 1200, output: 300, cacheRead: 118_000, cacheWrite: 0 }, { model: "gpt-autre", calls: 1, input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
        { model: "mauvais", calls: -1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, { calls: 1 }] },
    { id: "opencode-go", models: [] }, { models: [] }, "illisible",
  ] };
  const frame = parseFrame(JSON.stringify({ type: "provider_usage", request: "r", usage }))!;
  assert.equal(frame.type, "provider_usage");
  reduce(state, frame);
  const now = Date.parse("2026-12-16T10:00:10.000Z");
  const view = providerView(state.providerUsage, "openai", now);
  assert.deepEqual(view.windows, [
    { id: "codex:primary", label: "5 hours", percent: 42.5, detail: "43% used", reset: "resets in 2 h 04" },
    { id: "requests", label: "Requests (rate limit)", percent: 75, detail: "15 / 60 remaining", reset: "resets in 30 s" },
    { id: "tokens", label: "Tokens (rate limit)", percent: 0, detail: "150 k / 150 k remaining", reset: "" },
    { id: "seule", label: "Restant seul", percent: undefined, detail: "1.2 k remaining", reset: "" },
  ]);
  assert.deepEqual(view.other, [{ name: "retry-after", value: "20" }]);
  assert.deepEqual(view.models, [
    { model: "gpt-essai", calls: "3 calls", input: "119.2 k", output: "300", cache: "118 k" },
    { model: "gpt-autre", calls: "1 call", input: "10", output: "5", cache: "0" },
  ]);
  assert.deepEqual([view.seen, view.status, view.empty], ["received 10 s ago", 200, undefined]);
  assert.equal(providerChip(view, "ChatGPT"), "ChatGPT · 75%", "l'indicateur donne la fenêtre la plus entamée");
  assert.deepEqual([resetIn("2026-12-16T10:00:05.000Z", now), resetIn("2026-12-19T10:00:10.000Z", now), resetIn("2026-12-16T10:45:10.000Z", now), resetIn("x", now)],
    ["reset due", "resets in 3 days", "resets in 45 min", ""]);

  // Aucune limite reçue : la page le dit, et ne montre que la consommation qu'elle connaît.
  const go = providerView(state.providerUsage, "opencode-go", now);
  assert.deepEqual([go.windows, go.other, go.models, go.empty], [[], [], [], NO_LIMITS]);
  assert.equal(NO_LIMITS, "This provider has not reported any limits yet. They appear after the first call if the provider sends them.");
  assert.equal(providerChip(go, "OpenCode Go"), "OpenCode Go");
  assert.equal(providerView(undefined, "openai", now).empty, NO_LIMITS);
  assert.equal(providerView(state.providerUsage, "inconnu", now).empty, NO_LIMITS);

  assert.equal(parseFrame(JSON.stringify({ type: "provider_usage", request: "r", usage: { providers: "x" } })), undefined);
  assert.equal(parseFrame(JSON.stringify({ type: "provider_usage", usage })), undefined);
  reduce(state, hello("s2"));
  assert.equal(state.providerUsage, undefined, "une autre session repart sans analytique");
  assert.equal(state.dropped, 0);
});

// Point d'usage d'OpenCode Go : `fetch` et l'horloge sont injectés, rien ne part sur le réseau.
const GO_KEY = "cle-go-de-test-locale";
const goBody = (extra: object = {}) => ({ usage: {
  rolling: { status: "ok", percent: 30, resetsAt: "2026-12-16T15:00:00.000Z", note: "ignorée" },
  weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-12-21T00:00:00.000Z" },
  monthly: { status: "ok", percent: 50, resetsAt: "2027-01-01T00:00:00.000Z" }, daily: { status: "ok", percent: 1, resetsAt: "2026-12-17T00:00:00.000Z" } }, plan: "go", ...extra });
const GO_WINDOWS = [
  { id: "go:rolling", label: "5 hours", unit: "percent", usedPercent: 30, windowMinutes: 300, resetsAt: "2026-12-16T15:00:00.000Z" },
  { id: "go:weekly", label: "Week", unit: "percent", usedPercent: 100, windowMinutes: 10_080, resetsAt: "2026-12-21T00:00:00.000Z", exhausted: true },
  { id: "go:monthly", label: "Month", unit: "percent", usedPercent: 50, resetsAt: "2027-01-01T00:00:00.000Z" },
];
type Call = { url: string; init: RequestInit | undefined };
function goAccess(answer: (call: Call) => Response | Promise<Response>, environment: Record<string, string> = { OPENCODE_GO_API_KEY: GO_KEY }) {
  const calls: Call[] = [], clock = { now: at };
  const access = createModelAccess(environment, { usage: { now: () => clock.now, fetch: (async (input: unknown, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return answer(call);
  }) as typeof fetch } });
  return { access, calls, clock };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const goQuota = (usage: ProviderUsage) => usage.providers.find(provider => provider.id === "opencode-go")?.quota;

test("le moteur lit les trois fenêtres d'OpenCode Go à son point d'usage", async () => {
  const { access, calls } = goAccess(() => json(goBody()));
  const usage = await access.readProviderUsage();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://opencode.ai/inference/go/v1/usage");
  assert.equal(GO_USAGE_URL, calls[0]!.url);
  assert.equal(calls[0]!.init!.redirect, "error");
  assert.equal(calls[0]!.init!.method ?? "GET", "GET");
  assert.deepEqual(calls[0]!.init!.headers, { Authorization: `Bearer ${GO_KEY}` });
  assert.ok(calls[0]!.init!.signal instanceof AbortSignal, "la requête porte un délai");
  // Le fournisseur apparaît sans avoir encore servi d'appel au modèle, et ses fenêtres restent à part des limites des en-têtes.
  assert.deepEqual(usage, { providers: [{ id: "opencode-go", quota: { source: "usage-endpoint", at: "2026-12-16T10:00:00.000Z", windows: GO_WINDOWS }, models: [] }] });
  assert.deepEqual(readGoUsage(goBody()), GO_WINDOWS);
  assert.deepEqual(readGoUsage({ usage: { ...goBody().usage, rolling: { status: "ok", percent: 0, resetsAt: "2026-12-16T17:00:00+02:00" } } })![0],
    { ...GO_WINDOWS[0], usedPercent: 0 }, "une date ISO avec décalage est ramenée en UTC");
  assert.deepEqual(access.providerUsage(), { providers: [] }, "la lecture sans réseau ne porte que ce que les réponses ont appris");
});

test("un point d'usage qui refuse, se tait ou répond mal laisse une raison affichable", async t => {
  const reason = async (answer: () => Response | Promise<Response>) => {
    const { access, calls } = goAccess(answer);
    const quota = goQuota(await access.readProviderUsage());
    assert.equal(calls.length, 1);
    assert.deepEqual([quota!.source, quota!.at, quota!.windows], ["usage-endpoint", "2026-12-16T10:00:00.000Z", []]);
    return quota!.reason;
  };
  assert.equal(await reason(() => json({ type: "error" }, 401)), "Quotas unavailable: key rejected");
  assert.equal(await reason(() => json({ type: "error", error: { type: "EntitlementError", message: "OpenCode Go subscription required." } }, 403)), "Quotas unavailable: outside subscription");
  assert.equal(await reason(() => json({}, 500)), "Quotas unavailable: response 500");
  assert.equal(await reason(() => json({}, 429)), "Quotas unavailable: response 429");
  assert.equal(await reason(() => { throw new TypeError("fetch failed"); }), "Quotas unavailable: provider unreachable");
  assert.equal(await reason(() => Promise.reject(new DOMException("délai", "TimeoutError"))), "Quotas unavailable: provider unreachable");
  assert.equal(await reason(() => new Response("<html>", { status: 200 })), "Quotas unavailable: unreadable response");
  assert.equal(await reason(() => json({ usage: goBody().usage, padding: "x".repeat(70_000) })), "Quotas unavailable: unreadable response", "un corps trop long n'est pas lu jusqu'au bout");
  const broken = (meter: unknown) => json({ usage: { ...goBody().usage, weekly: meter } });
  for (const meter of [undefined, "x", { status: "ok", percent: 101, resetsAt: "2026-12-21T00:00:00.000Z" }, { status: "ok", percent: -1, resetsAt: "2026-12-21T00:00:00.000Z" },
    { status: "ok", percent: "30", resetsAt: "2026-12-21T00:00:00.000Z" }, { status: "ok", percent: NaN, resetsAt: "2026-12-21T00:00:00.000Z" }, { status: "limited", percent: 30, resetsAt: "2026-12-21T00:00:00.000Z" },
    { status: "ok", percent: 30, resetsAt: "demain" }, { status: "ok", percent: 30, resetsAt: 1_800_000_000 }, { status: "ok", percent: 30 }])
    assert.equal(await reason(() => broken(meter)), "Quotas unavailable: unreadable response", JSON.stringify(meter));
  for (const body of [null, [], "x", { usage: null }, { usage: [] }, { rolling: goBody().usage.rolling }]) assert.equal(readGoUsage(body), undefined);

  // Par le moteur : la réponse part quand même, avec la consommation et un accusé positif.
  const root = mkdtempSync(join(tmpdir(), "octave-fournisseur-"));
  const log = new SessionLog({ root, mode: "chat", model: "opencode-go/deepseek-v4.1-flash", environment: {} });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const { access } = goAccess(() => json({}, 403));
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: async () => "fini" }, log);
  const peer = new Peer();
  hub.attach(peer);
  hub.bindProviderUsage(() => access.readProviderUsage());
  hub.handle(peer, JSON.stringify({ type: "provider_usage", id: "a" }));
  await tick();
  assert.deepEqual(peer.frames.slice(-2), [{ type: "provider_usage", request: "a", usage: { providers: [{ id: "opencode-go",
    quota: { source: "usage-endpoint", at: "2026-12-16T10:00:00.000Z", windows: [], reason: "Quotas unavailable: outside subscription" }, models: [] }] } }, { type: "ack", id: "a", ok: true }]);
  hub.bindProviderUsage(() => Promise.reject(new Error("panne")));
  hub.handle(peer, JSON.stringify({ type: "provider_usage", id: "b" }));
  await tick();
  assert.deepEqual(peer.frames.at(-1), { type: "ack", id: "b", ok: false, reason: "Could not read provider analytics." });
  // Un client parti pendant la lecture ne reçoit plus rien.
  const gone = new Peer();
  hub.attach(gone);
  hub.bindProviderUsage(() => access.readProviderUsage());
  const before = gone.frames.length;
  hub.handle(gone, JSON.stringify({ type: "provider_usage", id: "c" }));
  hub.detach(gone);
  await tick();
  assert.equal(gone.frames.length, before);
});

test("un second appel dans la minute ne refait pas de requête au point d'usage", async () => {
  let release = (_: Response) => {};
  const { access, calls, clock } = goAccess(() => new Promise<Response>(resolve => { release = resolve; }));
  assert.deepEqual(access.providerUsage(), { providers: [] });
  await tick();
  assert.equal(calls.length, 0, "sans demande, aucune requête");
  // Deux demandes en même temps partagent la même requête.
  const both = Promise.all([access.readProviderUsage(), access.readProviderUsage()]);
  await tick();
  assert.equal(calls.length, 1);
  release(json(goBody()));
  const [first, second] = await both;
  assert.deepEqual(goQuota(first)!.windows, GO_WINDOWS);
  assert.deepEqual(second, first);
  clock.now = at + 59_000;
  assert.deepEqual(await access.readProviderUsage(), first, "dans la minute, le résultat gardé est rendu avec son heure de lecture");
  assert.equal(calls.length, 1);
  clock.now = at + 60_000;
  const third = access.readProviderUsage();
  await tick();
  assert.equal(calls.length, 2);
  release(json({}, 401));
  assert.equal(goQuota(await third)!.reason, "Quotas unavailable: key rejected");
  // Un échec borne le coût comme une réussite.
  clock.now = at + 119_000;
  assert.deepEqual(goQuota(await access.readProviderUsage()), { source: "usage-endpoint", at: "2026-12-16T10:01:00.000Z", windows: [], reason: "Quotas unavailable: key rejected" });
  assert.equal(calls.length, 2);
  clock.now = at + 120_000;
  const fourth = access.readProviderUsage();
  await tick();
  assert.equal(calls.length, 3);
  release(json(goBody()));
  assert.equal(goQuota(await fourth)!.at, "2026-12-16T10:02:00.000Z");
});

test("la clé d'OpenCode Go n'entre dans aucune trame", async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-fournisseur-"));
  // Le journal ne connaît pas la clé : son masque ne peut pas cacher une fuite.
  const log = new SessionLog({ root, mode: "chat", model: "opencode-go/deepseek-v4.1-flash", environment: {} });
  t.after(() => { log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  const bearer = (call: Call) => (call.init!.headers as Record<string, string>).Authorization!;
  const answers: ((call: Call) => Response)[] = [
    call => json(goBody({ key: bearer(call), usage: { ...goBody().usage, rolling: { ...goBody().usage.rolling, key: bearer(call) }, [bearer(call)]: goBody().usage.weekly } })),
    call => json({ type: "error", error: { type: "EntitlementError", message: `Clé ${bearer(call)} sans abonnement.` } }, 403),
    call => json({ type: "error", error: { message: bearer(call) } }, 401),
    call => json({ usage: { rolling: bearer(call) } }),
    call => { throw new Error(`échec avec ${bearer(call)}`); },
  ];
  const { access, calls, clock } = goAccess(call => answers[calls.length - 1]!(call));
  const hub = new EngineHub({ closed: false, interrupt() {}, runTurn: async () => "fini" }, log);
  const peer = new Peer();
  hub.attach(peer);
  hub.bindProviderUsage(() => access.readProviderUsage());
  for (const [index] of answers.entries()) {
    clock.now = at + index * 60_000;
    hub.handle(peer, JSON.stringify({ type: "provider_usage", id: `r${index}` }));
    await tick();
    assert.deepEqual(peer.frames.at(-1), { type: "ack", id: `r${index}`, ok: true });
  }
  assert.equal(calls.length, answers.length);
  const read = peer.frames.filter(frame => frame.type === "provider_usage");
  assert.equal(read.length, answers.length);
  assert.deepEqual((read[0] as { usage: ProviderUsage }).usage.providers[0]!.quota!.windows, GO_WINDOWS);
  assert.ok(!JSON.stringify(peer.frames).includes(GO_KEY), "la clé reste dans le moteur");
  assert.ok(!JSON.stringify(await access.readProviderUsage()).includes(GO_KEY));
});

test("aucun point d'usage n'est interrogé pour openai", async () => {
  const openai = goAccess(() => json(goBody()), { OPENAI_API_KEY: "sk-cle-openai-de-test" });
  openai.access.resolve("openai/gpt-4.1-mini");
  assert.deepEqual(await openai.access.readProviderUsage(), { providers: [] });
  assert.equal(openai.calls.length, 0);
  // Avec les deux accès, seul le point d'usage d'OpenCode Go est appelé.
  const both = goAccess(() => json(goBody()), { OPENAI_API_KEY: "sk-cle-openai-de-test", OPENCODE_GO_API_KEY: GO_KEY });
  assert.deepEqual((await both.access.readProviderUsage()).providers.map(provider => [provider.id, Boolean(provider.quota)]), [["opencode-go", true]]);
  assert.deepEqual(both.calls.map(call => new URL(call.url).host), ["opencode.ai"]);
  const none = goAccess(() => json(goBody()), {});
  assert.deepEqual(await none.access.readProviderUsage(), { providers: [] });
  assert.equal(none.calls.length, 0);
});

test("la page montre les fenêtres d'OpenCode Go, leur source et une limite atteinte", () => {
  const now = Date.parse("2026-12-16T10:00:20.000Z");
  const parse = (quota: unknown) => {
    const frame = parseFrame(JSON.stringify({ type: "provider_usage", request: "r", usage: { providers: [{ id: "opencode-go", quota, models: [] }] } }))!;
    assert.equal(frame.type, "provider_usage");
    return (frame as Extract<Frame, { type: "provider_usage" }>).usage;
  };
  const usage = parse({ source: "usage-endpoint", at: "2026-12-16T10:00:00.000Z", secret: "x", windows: [...GO_WINDOWS,
    { id: "go:mauvaise", label: "Hors bornes", unit: "percent", usedPercent: -4 }, { id: "go:drapeau", label: "Drapeau illisible", unit: "percent", usedPercent: 10, exhausted: "oui" }, "illisible"] });
  const view = providerView(usage, "opencode-go", now);
  assert.deepEqual(view.quota, { source: "Provider usage endpoint", seen: "read 20 s ago", reason: undefined, windows: [
    { id: "go:rolling", label: "5 hours", percent: 30, detail: "30% used", reset: "resets in 4 h 59" },
    { id: "go:weekly", label: "Week", percent: 100, detail: "100% used", reset: "resets in 4 days", exhausted: true },
    { id: "go:monthly", label: "Month", percent: 50, detail: "50% used", reset: "resets in 15 days" },
    { id: "go:drapeau", label: "Drapeau illisible", percent: 10, detail: "10% used", reset: "" },
  ] });
  assert.deepEqual([view.windows, view.empty], [[], undefined], "les fenêtres du point d'usage ne se mêlent pas aux limites des en-têtes, et le panneau n'est plus vide");
  assert.equal(providerChip(view, "OpenCode Go"), "OpenCode Go · 100%");

  const refused = providerView(parse({ source: "usage-endpoint", at: "2026-12-16T10:00:00.000Z", windows: [], reason: "Quotas unavailable: outside subscription" }), "opencode-go", now);
  assert.deepEqual(refused.quota, { source: "Provider usage endpoint", seen: "read 20 s ago", reason: "Quotas unavailable: outside subscription", windows: [] });
  assert.equal(refused.empty, undefined);
  assert.equal(providerChip(refused, "OpenCode Go"), "OpenCode Go");
  // Source inconnue, heure illisible ou raison mal formée : écartées.
  for (const quota of [{ source: "autre", at: "2026-12-16T10:00:00.000Z", windows: GO_WINDOWS }, { source: "usage-endpoint", at: 3, windows: GO_WINDOWS }, { source: "usage-endpoint", at: "hier", windows: GO_WINDOWS }, "x"])
    assert.equal(providerView(parse(quota), "opencode-go", now).quota, undefined, JSON.stringify(quota));
  assert.equal(providerView(parse({ source: "usage-endpoint", at: "2026-12-16T10:00:00.000Z", windows: [], reason: 3 }), "opencode-go", now).quota!.reason, undefined);
  assert.equal(providerView(parse(undefined), "opencode-go", now).empty, NO_LIMITS);
});

test("la page affiche l’âge propre de la fenêtre conservée après une réponse partielle", () => {
  const meter = new ProviderUsageMeter();
  meter.response("openai", 200, { "x-codex-secondary-used-percent": "99" }, at);
  meter.response("openai", 200, { "x-codex-primary-used-percent": "20" }, at + 240_000);
  const frame = parseFrame(JSON.stringify({ type: "provider_usage", request: "r", usage: meter.snapshot() }));
  assert.ok(frame?.type === "provider_usage");
  const view = providerView(frame.usage, "openai", at + 250_000);
  assert.equal(view.seen, "received 10 s ago");
  assert.equal(view.windows.find(w => w.id === "codex:secondary")?.detail, "99% used · received 4 min ago");
  assert.equal(view.windows.find(w => w.id === "codex:primary")?.detail, "20% used");
});

test("seul un refus explicite du plan ChatGPT traverse la trame, sans le message du fournisseur", async () => {
  const model = createModelAccess().resolve("openai/gpt-4.1-mini", { requireAuth: false });
  const meter = new ProviderUsageMeter();
  const run = async (code?: string, switchAccount = false) => {
    const stream = meterStream((model, _context, options) => {
      if (switchAccount) {
        meter.resetLimits("openai");
        void options?.onResponse?.({ status: 200, headers: { "x-codex-primary-used-percent": "87" } }, model);
      }
      if (!code) return respond(model, counts(1, 1));
      const events = createAssistantMessageEventStream();
      const error = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, stopReason: "error",
        errorMessage: `SECRET ${code}`, timestamp: 1, usage: counts(0, 0) } as AssistantMessage;
      events.push({ type: "error", reason: "error", error });
      events.end();
      return events;
    }, meter);
    await (await stream(model, context())).result();
    await tick();
    const json = JSON.stringify({ type: "provider_usage", request: "test", usage: meter.snapshot() });
    assert.ok(!json.includes("SECRET"));
    const frame = parseFrame(json);
    assert.ok(frame?.type === "provider_usage");
    return frame.usage.providers[0]?.planLimit;
  };
  assert.equal(await run("429 rate_limit_exceeded"), undefined);
  assert.equal(await run("subscription_sharing_usage_limit_exceeded"), "plan-or-app");
  assert.equal(providerChip(providerView(meter.snapshot(), "openai", at, "oauth"), "ChatGPT"), "ChatGPT · Limit reached");
  assert.equal(providerView(meter.snapshot(), "openai", at, "key").plan, undefined);
  assert.equal(await run(), undefined);
  assert.equal(await run("subscription_sharing_workplace_individual_usage_limit_exceeded"), "workspace");
  meter.resetLimits("openai");
  assert.equal(meter.snapshot().providers[0]?.planLimit, undefined);
  assert.equal(await run("subscription_sharing_usage_limit_exceeded", true), undefined);
  assert.equal(meter.snapshot().providers[0]?.limits, undefined, "réponse d’un ancien compte");
});

test("l’abonnement ChatGPT ne résume que les durées annoncées non échues", () => {
  const meter = new ProviderUsageMeter();
  meter.response("openai", 200, {
    "x-codex-spark-primary-used-percent": "98", "x-codex-spark-primary-window-minutes": "300",
    "x-codex-primary-used-percent": "0", "x-codex-primary-window-minutes": "10080",
    "x-codex-secondary-used-percent": "45", "x-codex-secondary-window-minutes": "300", "x-codex-secondary-reset-at": String(at / 1000 + 60),
    "x-ratelimit-limit-tokens": "100", "x-ratelimit-remaining-tokens": "1",
  }, at);
  const usage = meter.snapshot();
  const chip = (now: number) => providerChip(providerView(usage, "openai", now, "oauth"), "ChatGPT");
  assert.equal(chip(at), "ChatGPT · 5h 45% · Week 0%");
  assert.equal(chip(at + 60_000), "ChatGPT · Week 0%");
  assert.equal(providerChip(providerView(usage, "openai", at, "key"), "OpenAI"), "OpenAI · 99%");
  meter.resetLimits("openai");
  meter.response("openai", 200, { "x-openai-primary-used-percent": "20", "x-openai-primary-window-minutes": "300" }, at);
  assert.equal(providerChip(providerView(meter.snapshot(), "openai", at, "oauth"), "ChatGPT"), "ChatGPT · 5h 20%");
});

test("un changement de compte ChatGPT dans une autre session invalide les quotas et les réponses en vol", async () => {
  let account = "first";
  const meter = new ProviderUsageMeter(() => account);
  const model = createModelAccess().resolve("openai/gpt-4.1-mini", { requireAuth: false });
  const stream = meterStream((model, _context, options) => {
    void options?.onResponse?.({ status: 200, headers: { "x-codex-primary-used-percent": "87" } }, model);
    return respond(model, counts(1, 1));
  }, meter);
  await (await stream(model, context())).result();
  await tick();
  meter.chatGPTResult("error", "subscription_sharing_usage_limit_exceeded");
  assert.equal(meter.snapshot().providers[0]?.limits?.windows[0]?.usedPercent, 87);
  account = "second";
  const next = meter.snapshot().providers[0]!;
  assert.equal(next.limits, undefined);
  assert.equal(next.planLimit, undefined);
  assert.equal(next.models[0]?.calls, 1, "le compteur local reste celui du moteur");
  const late = meterStream((model, _context, options) => {
    account = "third";
    void options?.onResponse?.({ status: 200, headers: { "x-codex-primary-used-percent": "34" } }, model);
    return respond(model, counts(1, 1));
  }, meter);
  await (await late(model, context())).result();
  await tick();
  assert.equal(meter.snapshot().providers[0]?.limits, undefined);
});
