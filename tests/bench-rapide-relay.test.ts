import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { createModelAccess } from "../src/models.ts";
import { costOf, sendThrough, startRelay, UsageScanner, type Send } from "../tools/bench-rapide/relay.ts";

const done = (input: number, cached: number, output: number) => "event: response.completed\ndata: " + JSON.stringify({ type: "response.completed",
  response: { status: "completed", usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: output, output_tokens_details: { reasoning_tokens: 1 } } } }) + "\n\n";
const reply = (body: string, headers: Record<string, string> = {}, status = 200): Response => new Response(body, { status, headers: { "content-type": "text/event-stream", ...headers } });
const body = (extra: object = {}) => JSON.stringify({ model: "gpt-6.2-sol", stream: true, reasoning: { effort: "medium" }, input: [{ role: "user", content: "SECRET-CONTENT" }], ...extra });
async function setup(t: { after(run: () => Promise<void>): void }, send: Send, options: { capPoints?: number; spentPoints?: number; model?: string } = {}) {
  const relay = await startRelay({ send, capPoints: options.capPoints ?? 10, spentPoints: options.spentPoints });
  t.after(() => relay.stop());
  const path = relay.open({ id: "essai-1", model: options.model ?? "gpt-6.2-sol", effort: "medium" });
  const post = (payload: string, route = "/responses") => fetch(`http://127.0.0.1:${relay.port}${path}${route}`, { method: "POST", body: payload });
  return { relay, post, path };
}

/** Attend une condition, et échoue au lieu de laisser la suite tourner sans fin. */
async function until(check: () => boolean): Promise<void> {
  for (const limit = Date.now() + 10_000; !check();) {
    if (Date.now() > limit) assert.fail("La condition attendue n'est jamais venue");
    await new Promise(next => setTimeout(next, 2));
  }
}

test("le relais transmet la requête et le flux sans les modifier, et ne garde que des compteurs", async t => {
  const seen: unknown[] = [], stream = "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"SECRET-OUTPUT\"}\n\n" + done(1000, 400, 50);
  const { relay, post } = await setup(t, async payload => { seen.push(payload); return reply(stream, { "x-codex-primary-used-percent": "12" }); });
  const response = await post(body());
  assert.equal(await response.text(), stream);
  assert.deepEqual(seen, [JSON.parse(body())]);
  assert.deepEqual(relay.rows.map(({ at, ms, ...row }) => row), [{ run: "essai-1", status: 200, kind: "call", effort: "medium", end: "completed",
    usage: { input: 1000, output: 50, cacheRead: 400, cacheWrite: 0, reasoning: 1 }, usd: 0.00174, points: 0.00174 / 4.7, quota: { "x-codex-primary-used-percent": "12" } }]);
  assert.doesNotMatch(JSON.stringify(relay.rows), /SECRET/);
});

test("le relais refuse un autre modèle, un outil hébergé, une autre route et un essai inconnu", async t => {
  const { relay, post } = await setup(t, async () => assert.fail("rien ne doit partir"));
  assert.equal((await post(body({ model: "gpt-5.6-luna" }))).status, 403);
  assert.equal((await post(body({ tools: [{ type: "web_search" }] }))).status, 403);
  assert.equal((await post(body({ input: [{ type: "additional_tools", tools: [{ type: "web_search" }] }] }))).status, 403);
  assert.equal((await post(body(), "/responses/compact")).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${relay.port}/r/autre/v1/responses`, { method: "POST", body: body() })).status, 404);
  assert.deepEqual(relay.rows.map(row => row.reason), ["model:gpt-5.6-luna", "hosted_tool:web_search", "hosted_tool:web_search", "route:/responses/compact"]);
});

test("le relais s'arrête au plafond estimé, en comptant ce qui a déjà été dépensé", async t => {
  let sent = 0;
  // 470 000 jetons de sortie de Sol valent 4,70 $, soit un point.
  const { relay, post } = await setup(t, async () => { sent++; return reply(done(0, 0, 470_000)); }, { capPoints: 10, spentPoints: 8 });
  for (const expected of [200, 200, 429, 429]) assert.equal((await post(body()).then(async r => { await r.text(); return r; })).status, expected);
  assert.equal(sent, 2);
  assert.equal(relay.halted(), "cap");
});

test("le relais s'arrête aussi quand le compteur du fournisseur avance plus vite que l'estimation", async t => {
  let used = 20;
  const { relay, post } = await setup(t, async () => reply(done(1, 0, 1), { "x-codex-primary-used-percent": String(used += 6) }), { capPoints: 10 });
  for (let i = 0; i < 3; i++) await (await post(body())).text();
  assert.equal(relay.halted(), "provider quota");
  assert.equal((await post(body())).status, 429);
});

test("un refus du fournisseur revient tel quel à l'outil", async t => {
  const { relay, post } = await setup(t, async () => reply("{\"error\":{\"code\":\"rate_limit\"}}", { "retry-after": "7", "content-type": "application/json" }, 429));
  const response = await post(body());
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "7");
  assert.equal(relay.rows[0]!.status, 429);
  assert.equal(relay.rows[0]!.usage, undefined);
});

test("les compteurs sont lus même coupés au milieu d'un caractère, et le long contexte coûte le double", () => {
  const scan = new UsageScanner(), bytes = new TextEncoder().encode("data: {\"type\":\"x\",\"t\":\"é\"}\n" + done(300_000, 0, 10).trimEnd());
  for (const byte of bytes) scan.push(Uint8Array.of(byte));
  scan.finish();
  assert.equal(scan.usage?.input, 300_000);
  assert.equal(costOf("gpt-6.2-sol", scan.usage!), (300_000 * 4 + 10 * 15) / 1e6);
});

test("le relais retire à tous les champs que la connexion ChatGPT refuse, et signale un autre effort que celui de l'essai", async t => {
  const seen: Record<string, unknown>[] = [];
  const { relay, post } = await setup(t, async payload => { seen.push(payload); return reply(done(1, 0, 1)); });
  await (await post(body({ max_output_tokens: 128000, temperature: 0, service_tier: "priority", prompt_cache_key: "k" }))).text();
  await (await post(body({ reasoning: { effort: "high" } }))).text();
  await (await post(body({ input: [{ type: "configuration_update", reasoning: { effort: "max" } }] }))).text();
  assert.deepEqual(seen[0], { ...JSON.parse(body()), prompt_cache_key: "k" });
  assert.deepEqual(relay.rows[0]!.stripped, ["max_output_tokens", "service_tier", "temperature"]);
  assert.deepEqual(relay.rows.map(row => [row.effort, row.effortMismatch]), [["medium", undefined], ["high", true], ["max", true]]);
});

test("un appel parti mais sans compteurs est compté au lieu d'être gratuit", async t => {
  const { relay, post } = await setup(t, async () => reply("event: response.created\ndata: {}\n\n"));
  await (await post(body())).text();
  assert.equal(relay.rows[0]!.usage, undefined);
  assert.ok(relay.spentPoints() > 0);
});

test("l'envoi par Pi garde la requête de l'outil, sans second essai, et rend une panne réseau au lieu d'attendre", async t => {
  const access = createModelAccess({ OPENAI_API_KEY: "fixture-not-an-api-key" }), seen: { url: string; body: unknown; auth: string | null }[] = [];
  let down = false;
  const send = sendThrough(access, async (url, init) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
    if (down) throw new TypeError("fetch failed");
    return reply(done(10, 0, 1));
  });
  const { relay, post } = await setup(t, send);
  assert.equal(await (await post(body())).text(), done(10, 0, 1));
  assert.deepEqual(seen, [{ url: "https://api.openai.com/v1/responses", body: JSON.parse(body()), auth: "Bearer fixture-not-an-api-key" }]);
  down = true;
  assert.equal((await post(body())).status, 502);
  assert.equal(seen.length, 2);
  assert.deepEqual(relay.rows.map(row => row.end), ["completed", "relay_failure"]);
});

test("le relais refuse tout outil hébergé, même rangé dans un espace de noms", async t => {
  const { relay, post } = await setup(t, async () => assert.fail("rien ne doit partir"));
  const types = ["web_search", "web_search_preview", "file_search", "code_interpreter", "computer", "computer_use_preview", "image_generation", "mcp"];
  for (const type of types) assert.equal((await post(body({ tools: [{ type }] }))).status, 403, type);
  assert.equal((await post(body({ tools: [{ type: "namespace", name: "web", tools: [{ type: "function", name: "ok" }, { type: "web_search" }] }] }))).status, 403);
  assert.equal((await post(body({ input: [{ type: "additional_tools", tools: [{ type: "namespace", name: "a", tools: [{ type: "namespace", name: "b", tools: [{ type: "mcp" }] }] }] }] }))).status, 403);
  assert.deepEqual(relay.rows.map(row => row.reason), [...types, "web_search", "mcp"].map(type => `hosted_tool:${type}`));
});

test("un appel en cours réserve sa part du plafond", async t => {
  const waiting: (() => void)[] = [];
  const { relay, post } = await setup(t, () => new Promise(resolve => waiting.push(() => resolve(reply(done(1, 0, 1))))), { capPoints: 10, spentPoints: 9.7, model: "gpt-6.3-astra" });
  const first = post(body({ model: "gpt-6.3-astra" }));
  await until(() => waiting.length > 0);
  let refused: number | undefined;
  const second = post(body({ model: "gpt-6.3-astra" })).then(response => { refused = response.status; });
  await until(() => refused !== undefined || waiting.length > 1);
  for (const send of waiting) send();
  await second;
  assert.equal(refused, 429);
  assert.equal((await first).status, 200);
  assert.equal(relay.halted(), "cap");
});

test("le relais s'arrête quand le fournisseur annonce 97 % du quota", async t => {
  const { relay, post } = await setup(t, async () => reply(done(1, 0, 1), { "x-codex-primary-used-percent": "97" }), { capPoints: 40 });
  await (await post(body())).text();
  assert.equal(relay.halted(), "provider quota");
});

test("le relais exige un flux, refuse le WebSocket et abandonne l'appel quand l'outil part", async t => {
  let aborted = false;
  const { relay, post, path } = await setup(t, (_payload, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); })));
  assert.equal((await post(body({ stream: false }))).status, 400);
  const upgrade = request({ host: "127.0.0.1", port: relay.port, path: `${path}/responses`, headers: { connection: "Upgrade", upgrade: "websocket" } });
  upgrade.end();
  const [answer] = await once(upgrade, "response");
  assert.equal(answer.statusCode, 426);
  answer.resume();
  const call = request({ host: "127.0.0.1", port: relay.port, path: `${path}/responses`, method: "POST" });
  call.on("error", () => {});
  call.end(body());
  setTimeout(() => call.destroy(), 50);
  await until(() => relay.rows.length > 1);
  assert.equal(aborted, true);
  assert.equal(relay.rows[1]!.end, "client_closed");
});

test("Astra est compté à son tarif et à son taux de quota", async t => {
  const usage = { input: 1_000, cacheRead: 600, cacheWrite: 100, output: 50, reasoning: 0 };
  assert.equal(costOf("gpt-6.3-astra", usage).toFixed(6), ((300 * 8 + 600 * 0.4 + 100 * 10 + 50 * 40) / 1e6).toFixed(6));
  const { relay, post } = await setup(t, async () => reply(done(0, 0, 48_250)), { model: "gpt-6.3-astra" });
  await (await post(body({ model: "gpt-6.3-astra" }))).text();
  assert.equal(relay.spentPoints().toFixed(6), "1.000000");
});

test("un appel au prix du plus cher déjà vu ne fait pas dépasser le plafond, et une réserve est rendue à la fin de l'appel", async t => {
  const dear = await setup(t, async () => reply(done(0, 0, 470_000)), { capPoints: 10, spentPoints: 8.5 });
  for (const expected of [200, 429]) { const response = await dear.post(body()); await response.text(); assert.equal(response.status, expected); }
  assert.equal(dear.relay.spentPoints(), 9.5);
  const cheap = await setup(t, async () => reply(done(1, 0, 1)), { capPoints: 10, spentPoints: 9.7, model: "gpt-6.3-astra" });
  for (let i = 0; i < 5; i++) { const response = await cheap.post(body({ model: "gpt-6.3-astra" })); await response.text(); assert.equal(response.status, 200); }
});

test("un outil qui part pendant un flux engorgé ne laisse pas l'appel ouvert", async t => {
  const chunk = new Uint8Array(1_000_000).fill(32);
  // Le flux ignore l'abandon : le relais doit s'arrêter de lui-même.
  const { relay, path } = await setup(t, async () => new Response(new ReadableStream({ pull: controller => controller.enqueue(chunk) }), { headers: { "content-type": "text/event-stream" } }));
  const call = request({ host: "127.0.0.1", port: relay.port, path: `${path}/responses`, method: "POST" });
  call.on("error", () => {});
  call.end(body());
  const [response] = await once(call, "response");
  response.on("error", () => {});
  response.pause();
  await new Promise(next => setTimeout(next, 50));
  call.destroy();
  await until(() => relay.rows.length > 0);
  assert.equal(relay.rows[0]!.end, "client_closed");
});

test("le compteur du fournisseur s'ajoute aux points déjà dépensés", async t => {
  let used = 17;
  const { relay, post } = await setup(t, async () => reply(done(1, 0, 1), { "x-codex-primary-used-percent": String(used += 3) }), { capPoints: 10, spentPoints: 8 });
  await (await post(body())).text();
  assert.equal(relay.halted(), undefined);
  await (await post(body())).text();
  assert.equal(relay.halted(), "provider quota");
});
