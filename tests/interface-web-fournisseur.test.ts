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
import { NO_LIMITS, providerChip, providerView, resetIn } from "../gui/src/provider-usage.ts";
import { initialState, reduce } from "../gui/src/store/reducer.ts";
import { EngineHub } from "../src/engine/hub.ts";
import type { EnginePeer } from "../src/engine/hub.ts";
import { parseCommand } from "../src/engine/protocol.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { OTHER_HEADERS, OTHER_VALUE_CHARS, ProviderUsageMeter, meterStream, readLimitHeaders } from "../src/provider-usage.ts";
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
    { id: "requests", label: "Requêtes (limite de débit)", unit: "requests", limit: 60, remaining: 59, resetsAt: "2026-12-16T10:00:01.000Z" },
    { id: "tokens", label: "Jetons (limite de débit)", unit: "tokens", limit: 150_000, remaining: 149_984, resetsAt: "2026-12-16T10:06:00.000Z" },
    { id: "project-tokens", label: "Jetons du projet (limite de débit)", unit: "tokens", limit: 60_000, remaining: 57_000 },
  ]);
  assert.deepEqual(rate.other, [{ name: "x-ratelimit-reset-project-tokens", value: "illisible" }], "une remise à zéro illisible n'est pas devinée : elle reste visible telle quelle");

  // Fenêtres en pourcentage utilisé, telles que le client Codex les lit : le libellé vient de la durée annoncée, jamais du rang.
  const windows = readLimitHeaders({
    "x-codex-primary-used-percent": "42.5", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": "1797422400",
    "x-codex-secondary-used-percent": "7", "x-codex-secondary-window-minutes": "10080",
  }, at).windows;
  assert.deepEqual(windows, [
    { id: "codex:primary", label: "5 heures", unit: "percent", usedPercent: 42.5, windowMinutes: 300, resetsAt: new Date(1797422400 * 1000).toISOString() },
    { id: "codex:secondary", label: "Semaine", unit: "percent", usedPercent: 7, windowMinutes: 10_080 },
  ]);
  const unnamed = readLimitHeaders({ "x-codex-primary-used-percent": "12", "x-codex-secondary-used-percent": "abc", "x-codex-secondary-window-minutes": "43200" }, at);
  assert.deepEqual(unnamed.windows, [{ id: "codex:primary", label: "Fenêtre principale", unit: "percent", usedPercent: 12 }], "sans durée annoncée, aucun nom de fenêtre n'est supposé");
  assert.deepEqual(readLimitHeaders({ "x-codex-primary-used-percent": "1", "x-codex-primary-window-minutes": "43200" }, at).windows[0]?.label, "30 jours");
  assert.deepEqual(readLimitHeaders({ "x-codex-primary-used-percent": "1", "x-codex-primary-window-minutes": "90" }, at).windows[0]?.label, "90 min");

  const meter = new ProviderUsageMeter();
  assert.deepEqual(meter.snapshot(), { providers: [] });
  meter.response("openai", 200, { "x-ratelimit-limit-requests": "60", "x-ratelimit-remaining-requests": "12" }, at);
  meter.response("openai", 200, { "content-type": "text/event-stream" }, at + 5000);
  assert.deepEqual(meter.snapshot().providers, [{ id: "openai", models: [],
    limits: { at: "2026-12-16T10:00:00.000Z", status: 200, windows: [{ id: "requests", label: "Requêtes (limite de débit)", unit: "requests", limit: 60, remaining: 12 }], other: [] } }]);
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
  assert.deepEqual(meter.snapshot().providers[0]!.limits!.windows, [{ id: "tokens", label: "Jetons (limite de débit)", unit: "tokens", limit: 150_000, remaining: 149_984 }],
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
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "a", ok: false, reason: "Analytique du fournisseur indisponible sur ce moteur." });
  hub.bindProviderUsage(() => meter.snapshot());
  // Lecture de l'état JavaScript : elle reste possible pendant un tour.
  hub.handle(asker, JSON.stringify({ type: "send", id: "s", text: "bonjour" }));
  await tick();
  hub.handle(asker, JSON.stringify({ type: "provider_usage", id: "b" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "b", ok: true });
  assert.deepEqual(asker.frames.at(-2), { type: "provider_usage", request: "b", usage: { providers: [{ id: "openai",
    limits: { at: "2026-12-16T10:00:00.000Z", status: 200, windows: [{ id: "codex:primary", label: "5 heures", unit: "percent", usedPercent: 40, windowMinutes: 300 }],
      other: [{ name: "x-quota-note", value: "[REDACTED]" }] },
    models: [{ model: "gpt-4.1-mini", calls: 1, input: 10, output: 5, cacheRead: 20, cacheWrite: 0 }] }] } });
  assert.ok(!other.frames.slice(replayed).some(frame => frame.type === "provider_usage" || frame.type === "ack"), "l'autre client ne reçoit rien");
  hub.bindProviderUsage(() => { throw new Error("panne"); });
  hub.handle(asker, JSON.stringify({ type: "provider_usage", id: "c" }));
  assert.deepEqual(asker.frames.at(-1), { type: "ack", id: "c", ok: false, reason: "Lecture de l’analytique du fournisseur échouée." });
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
      { id: "codex:primary", label: "5 heures", unit: "percent", usedPercent: 42.5, windowMinutes: 300, resetsAt: "2026-12-16T12:05:00.000Z" },
      { id: "requests", label: "Requêtes (limite de débit)", unit: "requests", limit: 60, remaining: 15, resetsAt: "2026-12-16T10:00:40.000Z" },
      { id: "tokens", label: "Jetons (limite de débit)", unit: "tokens", limit: 150_000, remaining: 149_984 },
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
    { id: "codex:primary", label: "5 heures", percent: 42.5, detail: "43 % utilisés", reset: "remise à zéro dans 2 h 04" },
    { id: "requests", label: "Requêtes (limite de débit)", percent: 75, detail: "15 / 60 restantes", reset: "remise à zéro dans 30 s" },
    { id: "tokens", label: "Jetons (limite de débit)", percent: 0, detail: "150 k / 150 k restants", reset: "" },
    { id: "seule", label: "Restant seul", percent: undefined, detail: "1,2 k restants", reset: "" },
  ]);
  assert.deepEqual(view.other, [{ name: "retry-after", value: "20" }]);
  assert.deepEqual(view.models, [
    { model: "gpt-essai", calls: "3 appels", input: "119,2 k", output: "300", cache: "118 k" },
    { model: "gpt-autre", calls: "1 appel", input: "10", output: "5", cache: "0" },
  ]);
  assert.deepEqual([view.seen, view.status, view.empty], ["reçues il y a 10 s", 200, undefined]);
  assert.equal(providerChip(view, "ChatGPT"), "ChatGPT · 75 %", "l'indicateur donne la fenêtre la plus entamée");
  assert.deepEqual([resetIn("2026-12-16T10:00:05.000Z", now), resetIn("2026-12-19T10:00:10.000Z", now), resetIn("2026-12-16T10:45:10.000Z", now), resetIn("x", now)],
    ["remise à zéro échue", "remise à zéro dans 3 jours", "remise à zéro dans 45 min", ""]);

  // Aucune limite reçue : la page le dit, et ne montre que la consommation qu'elle connaît.
  const go = providerView(state.providerUsage, "opencode-go", now);
  assert.deepEqual([go.windows, go.other, go.models, go.empty], [[], [], [], NO_LIMITS]);
  assert.equal(NO_LIMITS, "Aucune limite reçue de ce fournisseur pour l’instant : elles apparaissent après le premier appel, si le fournisseur les envoie.");
  assert.equal(providerChip(go, "OpenCode Go"), "OpenCode Go");
  assert.equal(providerView(undefined, "openai", now).empty, NO_LIMITS);
  assert.equal(providerView(state.providerUsage, "inconnu", now).empty, NO_LIMITS);

  assert.equal(parseFrame(JSON.stringify({ type: "provider_usage", request: "r", usage: { providers: "x" } })), undefined);
  assert.equal(parseFrame(JSON.stringify({ type: "provider_usage", usage })), undefined);
  reduce(state, hello("s2"));
  assert.equal(state.providerUsage, undefined, "une autre session repart sans analytique");
  assert.equal(state.dropped, 0);
});
