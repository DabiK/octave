import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryCredentialStore, normalizeContext } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { catalogLimits } from "../src/context-catalog.ts";
import { resolveBudget, thresholds } from "../src/context-budget.ts";
import { parseCommand } from "../src/engine/protocol.ts";

const slug = "gpt-6.3-astra", row = { slug, context_window: 272_000, max_context_window: 872_000, effective_context_window_percent: 95 };
const catalog = createModelAccess();
const codex = catalog.resolve(`openai-codex/${slug}`, { requireAuth: false });
const api = catalog.resolve(`openai/${slug}`, { requireAuth: false });

test("Codex : catalogue OAuth du seul compte courant, sans déduction depuis la sortie ni les tarifs", async () => {
  const credentials = new InMemoryCredentialStore();
  let account = "first", reads = 0;
  const oauth = { type: "oauth" as const, refresh: "test", access: "fixture", accountId: account, expires: Date.now() + 600_000 };
  for (const provider of ["openai-codex", "openai"]) await credentials.modify(provider, async () => oauth);
  const access = createModelAccess({}, { credentials, account: () => account, catalogFetch: async (url, init) => {
    reads++;
    assert.equal(new URL(String(url)).pathname, "/backend-api/codex/models");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("ChatGPT-Account-Id"), account);
    return Response.json({ models: account === "first" ? [row] : [] });
  } });
  await access.prepareContext!("openai");
  assert.equal(access.contextLimits!(api), undefined);
  assert.equal(reads, 0);
  await access.prepareContext!(codex.provider);
  const limits = access.contextLimits!(codex);
  assert.equal(limits?.maximum, 872_000);
  assert.equal(resolveBudget(codex, limits, {}, {}).window, 272_000);
  const b = resolveBudget(codex, limits, { windowChoice: "max", compactTarget: "100%" }, {});
  assert.deepEqual([b.window, b.automatic, b.limit, b.compactAt], [872_000, 741_200, 828_400, 828_400]);
  assert.match(b.compactReason!, /input/);
  account = "second";
  assert.equal(access.contextLimits!(codex), undefined);
  await access.prepareContext!(codex.provider);
  assert.equal(access.contextLimits!(codex), undefined);
  assert.equal(reads, 2);
});

test("les métadonnées contradictoires, une autre route ou un autre modèle ne donnent aucune extension", () => {
  for (const rows of [[row, row], [{ ...row, slug: "other" }], [{ ...row, context_window: 400_000 }],
    [{ ...row, max_context_window: "872000" }], [{ ...row, effective_context_window_percent: 120 }], [], undefined]) {
    const limits = catalogLimits(codex, "oauth", rows);
    assert.equal(limits?.maximum, undefined);
    const b = resolveBudget(codex, limits, { windowChoice: 500_000 }, {});
    assert.equal(b.window, 272_000);
    assert.match(b.windowReason!, /No verified/);
  }
  for (const maximum of [undefined, 272_000]) {
    const limits = catalogLimits(codex, "oauth", [{ ...row, max_context_window: maximum }]);
    const budget = resolveBudget(codex, limits, { compactTarget: "100%" }, {});
    assert.deepEqual([budget.maxWindow, budget.window, budget.limit], [undefined, 272_000, 258_400]);
  }
  assert.equal(catalogLimits(api, "oauth", [row]), undefined);
  assert.equal(catalogLimits({ ...api, baseUrl: "https://example.org" }, "api_key"), undefined);
  const other = { ...api, provider: "other", maxContextWindow: 640_000 };
  const b = resolveBudget(other, catalogLimits(other), { windowChoice: "max", compactTarget: "90%" }, {});
  assert.deepEqual([b.window, b.compactAt], [640_000, 576_000]);
  assert.equal(catalogLimits({ ...other, max_context_window: 600_000 } as typeof other), undefined);
  const capped = resolveBudget(other, catalogLimits(other), { windowChoice: "max", compactTarget: 610_000 }, { windowCap: 150_000 });
  assert.deepEqual([capped.window, capped.compactAt], [150_000, 141_808]);
  assert.match(capped.windowReason!, /OCTAVE/);
  assert.match(capped.compactReason!, /reply/);
});

test("filet réglable, invitation proportionnelle et réserve non cumulée", () => {
  for (const [target, expected] of [["50%", 136_000], ["70%", 190_400], ["90%", 244_800], [250_000, 250_000], ["100%", 263_808]] as const) {
    const p = thresholds(272_000, { compactTarget: target });
    assert.equal(p.threshold, expected);
    assert.equal(p.invitation, Math.floor(expected * 60 / 85));
  }
  assert.equal(thresholds(32_000, { compactTarget: "90%" }).threshold, 27_392);
  assert.equal(resolveBudget(api, undefined, { windowChoice: 10_000 }, {}).automatic, 5392);
  assert.equal(thresholds(272_000, { compactTarget: "1%" }).threshold, 10_000);
  assert.equal(thresholds(272_000, { compactAt: 250_000 }).threshold, 231_200);
  assert.equal(thresholds(272_000, { net: 70, compactTarget: "90%" }).automatic, 190_400);
  assert.equal(thresholds(272_000, { compactTarget: "100%", inputLimit: 240_000 }, 12_000).threshold, 240_000);
});

test("les deux commandes refusent les unités ambiguës et les limites invalides, zéro réinitialise", () => {
  for (const type of ["configure", "set_default"]) {
    const parse = (change: object) => parseCommand(JSON.stringify({ type, id: "c", ...change }));
    for (const value of [null, -1, 1, 10_000.5, 10_000_001, "500k", "0%", "-2%", "101%", "99.5%", "90% ", "90000", []]) {
      assert.equal(parse({ compactTarget: value }).type, "ack");
      assert.equal(parse({ windowChoice: value }).type, "ack");
    }
    assert.equal(parse({ compactTarget: "50%", compactAt: 50_000 }).type, "ack");
    for (const change of [{ windowChoice: "max", compactTarget: "90%" }, { windowChoice: 0, compactTarget: 0 }])
      assert.deepEqual(parse(change), { type, id: "c", ...change });
  }
});

test("Pi ajuste la sortie à la fenêtre reçue et refuse une extension devenue orpheline avant envoi", async t => {
  const outputs: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    outputs.push(JSON.parse(await new Request(input, init).text()).max_output_tokens);
    return Response.json({ error: { message: "fixture" } }, { status: 400 });
  });
  let account = "a";
  const access = createModelAccess({ OPENAI_API_KEY: "sk-test-only" }, { account: () => account });
  await access.prepareContext!("openai");
  const run = async (contextWindow: number, content = "hello") => {
    const stream = await access.stream({ ...api, contextWindow }, normalizeContext({ messages: [{ role: "user", content, timestamp: 0 }] }), { maxRetries: 0 });
    return stream.result();
  };
  await run(32_000, "x".repeat(27_392 * 3.5));
  await run(500_000);
  assert.equal(outputs[0], 512, "la marge fixe de Pi laisse encore de la place pour la réponse");
  assert.equal(outputs[1], 128_000);
  account = "b";
  assert.equal((await run(500_000)).stopReason, "error");
  assert.equal(outputs.length, 2);
});
