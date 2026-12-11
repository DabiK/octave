import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, statSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { createModelAuth } from "../src/model-auth.ts";

const credential: OAuthCredential = { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 3_600_000,
  clientId: "fixture-issued-client", scopes: ["chatgpt.tokens.use.direct"] };
const context = () => normalizeContext({ messages: [{ role: "user", content: "offline", timestamp: 0 }] });

test("vrai login Pi : URL, retour manuel, stockage privé Harness et connexion après redémarrage", async t => {
  const root = mkdtempSync(join(tmpdir(), "harness-auth-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const auth = await createModelAuth(root);
  const id = auth.login.getDeviceId!();
  let url: URL | undefined;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    assert.equal(request.url, "https://auth.openai.com/api/accounts/oauth/token");
    const body = new URLSearchParams(await request.text());
    assert.equal(body.get("client_id"), "fixture-issued-client");
    assert.equal(body.get("code"), "fixture-code");
    return Response.json({ access_token: credential.access, refresh_token: credential.refresh, expires_in: 3600,
      scope: "openid chatgpt.tokens.use.direct", id_token: "fixture-id-token" });
  });
  const access = createModelAccess({}, auth);
  await access.login("openai", {
    notify(event) { if (event.type === "auth_url") url = new URL(event.url); },
    async prompt(prompt) {
      assert.equal(prompt.type, "manual_code");
      assert.equal(url?.searchParams.get("agent_name_hint"), "Harness");
      assert.equal(url?.searchParams.get("ext_agent_host_id"), `urn:uuid:${id}`);
      return `http://127.0.0.1:1455/auth/callback?code=fixture-code&state=${url!.searchParams.get("state")}&client_id=fixture-issued-client`;
    },
  });
  assert.equal(access.resolve("openai/gpt-6.2-sol").provider, "openai");
  const restartedAuth = await createModelAuth(root);
  assert.equal(restartedAuth.login.getDeviceId!(), id);
  const restarted = createModelAccess({}, restartedAuth);
  await restarted.initialize();
  assert.equal(restarted.resolve("openai/gpt-6.2-sol").provider, "openai");
  assert.deepEqual(await restartedAuth.credentials.list(), [{ providerId: "openai", type: "oauth" }]);
  if (process.platform !== "win32") {
    assert.equal(statSync(root).mode & 0o777, 0o700);
    for (const file of ["auth.json", "device-id"]) assert.equal(statSync(join(root, file)).mode & 0o777, 0o600);
    chmodSync(join(root, "auth.json"), 0o644);
    await assert.rejects(createModelAuth(root), /Stockage de connexion Harness indisponible/);
  }
});

test("OAuth Pi : refresh concurrent sérialisé entre deux stores, aucune clé API de secours", async t => {
  const root = mkdtempSync(join(tmpdir(), "harness-refresh-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = await createModelAuth(root), second = await createModelAuth(root);
  await first.credentials.modify("openai", async () => ({ ...credential, expires: 0 }));
  let refreshes = 0;
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname === "auth.openai.com") {
      refreshes++;
      assert.equal(new URLSearchParams(await request.text()).get("refresh_token"), credential.refresh);
      return Response.json({ access_token: "refreshed-access", refresh_token: "rotated-refresh", expires_in: 3600, scope: "chatgpt.tokens.use.direct" });
    }
    requests.push(request);
    return Response.json({ error: { message: "controlled" } }, { status: 400 });
  });
  const accesses = [first, second].map(auth => createModelAccess({ OPENAI_API_KEY: "sk-env-must-not-be-used" }, auth));
  await Promise.all(accesses.map(access => access.initialize()));
  await Promise.all(accesses.map(async access => {
    const stream = await access.stream(access.resolve("openai/gpt-6.2-sol"), context(), { maxRetries: 0, apiKey: "sk-override-must-not-be-used" });
    await stream.result();
  }));
  assert.equal(refreshes, 1);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.url, "https://api.openai.com/v1/responses");
    assert.equal(request.headers.get("authorization"), "Bearer refreshed-access");
    const payload = JSON.parse(await request.text());
    assert.equal(payload.store, false); assert.equal(payload.stream, true);
    assert.equal(payload.max_output_tokens, undefined, "Pi omits fields unsupported by ChatGPT plan usage");
  }
  assert.equal((await second.credentials.read("openai"))?.type, "oauth");
  assert.equal((await second.credentials.read("openai") as OAuthCredential).refresh, "rotated-refresh");
  await first.credentials.modify("openai", async () => ({ ...credential, expires: 0 }));
  requests.length = 0;
  let failures = 0;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    failures++;
    assert.equal(new URL(new Request(input, init).url).hostname, "auth.openai.com", "failed refresh must not fall back to paid inference");
    return Response.json({ error: "invalid_grant" }, { status: 401 });
  });
  const stream = await accesses[0]!.stream(accesses[0]!.resolve("openai/gpt-6.2-sol"), context(), { maxRetries: 0 });
  assert.equal((await stream.result()).stopReason, "error");
  assert.equal(failures, 1);
  assert.equal(requests.length, 0);
  assert.equal((await first.credentials.read("openai") as OAuthCredential).refresh, credential.refresh, "failed refresh preserves the stored credential");
});

test("store : seuls les jetons et clés longs, imbriqués compris, sont signalés comme secrets", async t => {
  const root = mkdtempSync(join(tmpdir(), "harness-secrets-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reported = new Set<string>();
  const auth = await createModelAuth(root, values => { for (const value of values) reported.add(value); });
  await auth.credentials.modify("openai", async () => ({ ...credential, plan: "plus", account: { id: "fixture-account-0123456789" } }));
  await auth.credentials.modify("openai-codex", async () => ({ type: "api_key", env: { CODEX_KEY: "fixture-nested-key-0123456789" } }));
  assert.ok(reported.has(credential.access) && reported.has(credential.refresh));
  assert.ok(reported.has("fixture-account-0123456789") && reported.has("fixture-nested-key-0123456789"));
  for (const value of ["plus", "oauth", "fixture-issued-client", "chatgpt.tokens.use.direct"]) assert.ok(!reported.has(value), value);
});
