import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatewayHandler } from "../tools/bench-code/gateway.ts";
import { makeCodeSpec } from "../tools/bench-code/specs.ts";
import { makeSpec } from "../tools/bench/adapters.ts";
import { createModelAccess } from "../src/models.ts";
import { normalizeContext } from "@earendil-works/pi-ai";

test("gateway observes each native output-cap spelling without rewriting the payload", async () => {
  const observations: unknown[] = [], forwarded: unknown[] = [];
  const server = createServer(gatewayHandler({ key: "fixture-only", model: "fixture-model", observe: row => observations.push(row.maxOutput),
    transport: async (_url, options) => { forwarded.push(JSON.parse(String(options?.body))); return new Response("ok"); } }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const bodies = [{ model: "fixture-model", max_output_tokens: 11000 }, { model: "fixture-model", max_completion_tokens: 22000 },
    { model: "fixture-model", max_tokens: 33000 }, { model: "fixture-model" }];
  try {
    for (const body of bodies) {
      const response: Response = await fetch(`http://127.0.0.1:${address.port}/openai/v1/chat/completions`, { method: "POST", body: JSON.stringify(body) });
      assert.equal(await response.text(), "ok");
    }
    assert.deepEqual(observations, [11000, 22000, 33000, null]); assert.deepEqual(forwarded, bodies);
  } finally { server.close(); server.closeAllConnections(); }
});

test("native local Pi transport keeps its own session and identity through the gateway with dummy caller auth", async () => {
  let observed: Headers | undefined;
  const server = createServer(gatewayHandler({ key: "fixture-real-gateway-only", model: "deepseek-v4.1-flash",
    transport: async (_url, options) => {
      observed = new Headers(options!.headers);
      return new Response(JSON.stringify({ error: { message: "controlled-offline-response", type: "test_error" } }), { status: 400, headers: { "content-type": "application/json" } });
    } }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    const access = createModelAccess({ OPENCODE_GO_API_KEY: "fixture-caller-dummy" });
    const model = { ...access.resolve("opencode-go/deepseek-v4.1-flash"), baseUrl: `http://127.0.0.1:${address.port}/openai/v1` };
    const stream = await access.stream(model, normalizeContext({ messages: [{ role: "user", content: "offline header fixture", timestamp: 0 }] }),
      { sessionId: "fixture-native-pi-session", maxRetries: 0 });
    assert.equal((await stream.result()).stopReason, "error");
    assert.ok(observed);
    assert.equal(observed.get("x-opencode-session"), "fixture-native-pi-session");
    assert.equal(observed.get("authorization"), "Bearer fixture-real-gateway-only");
    assert.ok(observed.get("user-agent"));
  } finally { server.close(); server.closeAllConnections(); }
});

test("gateway preserves the native Go session header for every API without synthesizing an ID", async () => {
  const seen: (string | null)[] = [];
  const server = createServer(gatewayHandler({ key: "fixture-upstream-key", model: "fixture-model",
    transport: async (_url, options) => {
      const session = new Headers(options!.headers).get("x-opencode-session"); seen.push(session);
      return new Response(session ? "ok" : "MissingSessionID", { status: session ? 200 : 400 });
    } }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    for (const [index, path] of ["/openai/v1/responses", "/anthropic/v1/messages", "/openai/v1/chat/completions"].entries()) {
      const response: Response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method: "POST",
        headers: { "x-opencode-session": `fixture-native-session-${index}` }, body: JSON.stringify({ model: "fixture-model" }) });
      assert.equal(response.status, 200, await response.text());
    }
    assert.deepEqual(seen, ["fixture-native-session-0", "fixture-native-session-1", "fixture-native-session-2"]);
    const absent = await fetch(`http://127.0.0.1:${address.port}/openai/v1/responses`, { method: "POST", body: JSON.stringify({ model: "fixture-model" }) });
    assert.equal(absent.status, 400); assert.equal(seen.at(-1), null);
  } finally { server.close(); server.closeAllConnections(); }
});

test("gateway forwards native identity/session/trace/cache/provider metadata, returns response metadata, isolates auth and logs", async () => {
  const seen: Headers[] = [], observations: unknown[] = [];
  const key = "fixture-gateway-real-key-only";
  const native: Record<string, string> = {
    "user-agent": "fixture-coding-agent/1.0", "x-opencode-session": "fixture-go-session", "session_id": "fixture-codex-session",
    "conversation_id": "fixture-conversation", "x-session-id": "fixture-claude-session", "x-client-request-id": "fixture-request",
    "traceparent": "00-11111111111111111111111111111111-2222222222222222-01", "tracestate": "fixture=state",
    "baggage": "fixture=value", "cache-control": "no-cache", "openai-beta": "responses=experimental",
    "anthropic-version": "2023-06-01", "anthropic-beta": "fixture-beta", "x-stainless-lang": "js", "originator": "codex_cli_rs",
    "x-codex-turn-state": "fixture-turn-state",
  };
  const server = createServer(gatewayHandler({ key, model: "fixture-model", observe: row => observations.push(row),
    transport: async (url, options) => {
      assert.match(String(url), /^https:\/\/opencode\.ai\/inference\/go\/(?:openai|anthropic)\//);
      assert.equal(options!.redirect, "error"); seen.push(new Headers(options!.headers));
      return new Response("data: fixture-terminal\n\n", { headers: {
        "content-type": "text/event-stream", "cache-control": "no-cache", "x-request-id": "fixture-server-request", "retry-after": "3",
        "x-ratelimit-remaining-tokens": "10", "anthropic-ratelimit-requests-remaining": "9",
        "authorization": `Bearer ${key}`, "x-api-key": key, "set-cookie": "credential=fixture-secret", "location": "https://evil.invalid/",
        "connection": "keep-alive, tracestate", "tracestate": "hop-by-hop-state",
      } });
    } }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    for (const route of ["/openai/v1/responses", "/anthropic/v1/messages", "/openai/v1/chat/completions"]) {
      const response: Response = await fetch(`http://127.0.0.1:${address.port}${route}`, { method: "POST", headers: {
        ...native, "authorization": "Bearer fixture-caller-key", "x-api-key": "fixture-caller-key", "proxy-authorization": "fixture-proxy-key",
        "cookie": "session=fixture-secret", "x-arbitrary-auth": "fixture-secret", "host": "evil.invalid", "x-forwarded-host": "evil.invalid",
        "connection": "keep-alive",
      }, body: JSON.stringify({ model: "fixture-model", reasoning: { effort: "max" }, max_tokens: 4096 }) });
      assert.equal(await response.text(), "data: fixture-terminal\n\n");
      for (const [name, value] of Object.entries({ "x-request-id": "fixture-server-request", "retry-after": "3", "cache-control": "no-cache",
        "x-ratelimit-remaining-tokens": "10", "anthropic-ratelimit-requests-remaining": "9" })) assert.equal(response.headers.get(name), value);
      for (const name of ["authorization", "x-api-key", "set-cookie", "location", "tracestate"]) assert.equal(response.headers.get(name), null);
    }
    for (const [index, headers] of seen.entries()) {
      for (const [name, value] of Object.entries(native)) assert.equal(headers.get(name), value, name);
      assert.equal(headers.get("authorization"), `Bearer ${key}`);
      assert.equal(headers.get("x-api-key"), index === 1 ? key : null);
      for (const name of ["proxy-authorization", "cookie", "x-arbitrary-auth", "host", "x-forwarded-host", "connection"])
        assert.equal(headers.get(name), null, name);
    }
    assert.equal(seen.length, 3);
    assert.doesNotMatch(JSON.stringify(observations), /fixture-gateway-real-key-only|fixture-caller-key|fixture-secret|fixture-go-session|fixture-codex-session|fixture-claude-session/);
  } finally { server.close(); server.closeAllConnections(); }
});

test("gateway permits only fixed Go model POST routes and replaces credentials; no CONNECT/open proxy/redirects", async () => {
  const requests: { url: string; options: RequestInit }[] = [], observations: unknown[] = [];
  const server = createServer(gatewayHandler({ key: "fixture-real-gateway-only", model: "fixture-model",
    transport: async (url, options) => { requests.push({ url: String(url), options: options! }); return new Response("data: terminal\n\n", { headers: { "content-type": "text/event-stream" } }); },
    observe: row => observations.push(row) }));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    for (const [path, method, model] of [["/openai/v1/responses?url=https://evil.invalid", "POST", "fixture-model"], ["/health", "GET", "fixture-model"],
      ["/openai/v1/responses", "GET", "fixture-model"], ["/openai/v1/responses", "POST", "other-model"], ["/http://evil.invalid", "POST", "fixture-model"]]) {
      const response = await fetch(base + path, { method, ...(method === "POST" ? { body: JSON.stringify({ model }) } : {}) }); assert.equal(response.status, 403);
    }
    assert.equal(requests.length, 0);
    for (const path of ["/openai/v1/responses", "/openai/v1/chat/completions", "/anthropic/v1/messages"]) {
      const response = await fetch(base + path, { method: "POST", headers: { authorization: "Bearer candidate-dummy", "x-api-key": "candidate-dummy", "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: "fixture-model", reasoning: { effort: "max" }, max_tokens: 4096 }) });
      assert.equal(await response.text(), "data: terminal\n\n");
    }
    assert.equal(requests.length, 3);
    for (const request of requests) {
      assert.ok(request.url.startsWith("https://opencode.ai/inference/go/"));
      assert.equal(request.options.redirect, "error");
      const headers = new Headers(request.options.headers);
      assert.equal(headers.get("authorization"), "Bearer fixture-real-gateway-only");
      assert.doesNotMatch(JSON.stringify(observations), /fixture-real-gateway-only|candidate-dummy/);
    }
  } finally { server.close(); server.closeAllConnections(); }
});

test("container-only profiles request max and disable only inner Codex sandbox; host documentary profile stays read-only", async () => {
  const root = await mkdtemp(join(tmpdir(), "code-spec-"));
  try {
    for (const adapter of ["codex", "opencode", "claude", "local"] as const) {
      const spec = await makeCodeSpec(adapter, "deepseek-v4.1-flash", join(root, adapter), true, "on", "fixture-trial");
      assert.ok(!JSON.stringify(spec.env).includes(root));
      assert.ok(!JSON.stringify(spec).includes("dangerously"));
      if (adapter === "codex") { assert.equal(spec.args[spec.args.indexOf("--sandbox") + 1], "danger-full-access"); assert.ok(spec.args.includes('model_reasoning_effort="max"')); }
      if (adapter === "opencode") { assert.ok(spec.args.includes("opencode-go/deepseek-v4.1-flash#max")); assert.match(spec.env.OPENCODE_CONFIG_CONTENT!, /http:\/\/gateway/); }
      if (adapter === "claude") { assert.equal(spec.args[spec.args.indexOf("--effort") + 1], "max"); assert.ok(spec.args.includes("--safe-mode")); }
      if (adapter === "local") { assert.equal(spec.env.CODEBENCH_COMPACTION, "on"); assert.equal(spec.args[0], "/opt/harness/tools/bench-code/local-worker.ts"); }
    }
    const nav = await makeCodeSpec("codex", "deepseek-v4.1-flash", join(root, "nav"), false, "off", "fixture");
    assert.equal(nav.args[nav.args.indexOf("--sandbox") + 1], "danger-full-access");
    const original = await makeSpec("codex", "deepseek-v4.1-flash", root, join(root, "original"), "read", { OPENCODE_GO_API_KEY: "fixture" });
    assert.equal(original.args[original.args.indexOf("--sandbox") + 1], "read-only");
    assert.ok(!original.args.includes('model_reasoning_effort="max"'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("le banc écarte une synthèse tardive sans interrompre la requête suivante", { timeout: 5000 }, async t => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  }
  const started = deferred<AbortSignal>();
  const late = deferred<Response>();
  const released = deferred<void>();
  const observations: number[] = [];
  let calls = 0;
  const server = createServer(gatewayHandler({
    key: "fixture", model: "fixture", observe: row => observations.push(row.status),
    transport: async (_, options) => {
      if (++calls === 1) {
        started.resolve(options!.signal!);
        return late.promise;
      }
      return new Response("reprise");
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const post = (signal?: AbortSignal) => fetch(`http://127.0.0.1:${address.port}/openai/v1/responses`,
    { method: "POST", body: JSON.stringify({ model: "fixture" }), signal });
  const local = new AbortController();
  const first = post(local.signal);
  const upstream = await started.promise;
  const cancelled = once(upstream, "abort");
  local.abort();
  await assert.rejects(first, { name: "AbortError" });
  await cancelled;
  assert.equal(await (await post()).text(), "reprise");
  late.resolve(new Response(new ReadableStream({ cancel() { released.resolve(); } }), { status: 201 }));
  await released.promise;
  assert.deepEqual(observations, [200]);
});
