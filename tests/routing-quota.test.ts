import test from "node:test";
import assert from "node:assert/strict";
import { createModelAccess } from "../src/models.ts";
import { DecisionService } from "../src/decisions.ts";
import { WorkerRouter } from "../src/routing/router.ts";
import type { ProviderUsage, QuotaWindow } from "../src/provider-usage.ts";
import type { RoutingConfig } from "../src/routing/config.ts";

const astra = "openai/gpt-6.3-astra",
  terra = "openai/gpt-6.1-terra",
  go = "opencode-go/minimax-m4";
const base = createModelAccess(
  { OPENAI_API_KEY: "fixture", OPENCODE_GO_API_KEY: "fixture" },
  {
    usage: {
      fetch: async () => {
        throw Error("offline");
      },
    },
  },
);
const windowFor = (usedPercent: number, extra: Partial<QuotaWindow> = {}): QuotaWindow => ({
  id: "codex:primary",
  label: "primary",
  unit: "percent",
  usedPercent,
  ...extra,
});
function limits(windows: QuotaWindow[], provider = "openai", age = 0): ProviderUsage {
  return {
    providers: [
      {
        id: provider,
        models: [],
        limits: { at: new Date(Date.now() - age).toISOString(), windows, status: 200, other: [] },
      },
    ],
  };
}
function setup(usage: ProviderUsage, config: RoutingConfig = {}, after?: ProviderUsage) {
  const state = { calls: 0 };
  const access = {
    ...base,
    providerUsage: () => (state.calls && after ? after : usage),
    readProviderUsage: async () => usage,
  };
  const service = new DecisionService(access, 1);
  service.handle = async () => {
    state.calls++;
    return { answers: { skill: { choice: "coding", confidence: 1 } } };
  };
  const router = new WorkerRouter({
    sync: false,
    crossProvider: true,
    exploration: 1,
    models: { [terra]: { scores: { coding: 99 } }, [go]: { scores: { coding: 80 } }, [astra]: { scores: { coding: 98 } } },
    ...config,
  });
  const run = () =>
    router.select(
      access,
      service,
      access.resolve(astra),
      "max",
      "fix",
      "main",
      undefined,
      new AbortController().signal,
      false,
    );
  return { run, state };
}
test("à 1 % la fenêtre la plus basse exclut le fournisseur avant le classement et l’exploration", async () => {
  const { run } = setup(limits([windowFor(10), windowFor(99, { id: "codex:secondary" })]));
  const result = await run();
  assert.equal(result.selector, go);
  assert.equal(result.routing.quota_excluded, 2);
  assert.equal(result.routing.quota_status, "unknown");
});
test("aucun repli automatique ne peut consommer la réserve du parent", async () => {
  const { run, state } = setup(limits([windowFor(99)]), { allow: [terra] });
  await assert.rejects(run, /quota reserve/i);
  assert.equal(state.calls, 0);
  await assert.rejects(setup(limits([windowFor(99)]), { crossProvider: false }).run, /quota reserve/i);
});
test("le quota de JEV est vérifié avant de lui confier la mission", async () => {
  const { run, state } = setup(limits([windowFor(99, { id: "go:weekly" })], "opencode-go"));
  const result = await run();
  assert.equal(result.selector, astra);
  assert.equal(result.routing.reason, "decision_quota_reserve");
  assert.equal(state.calls, 0);
});

test("Fable à 1 % est écarté sans affecter une réserve distincte du même fournisseur", async () => {
  const { quotaGuard } = await import("../src/routing/quota.ts");
  const source: ProviderUsage = {
    providers: [
      {
        id: "anthropic",
        models: [],
        quota: {
          source: "usage-endpoint",
          at: new Date().toISOString(),
          windows: [windowFor(99, { id: "weekly", model: "fable" }), windowFor(20, { id: "shared" })],
        },
      },
    ],
  };
  const quota = await quotaGuard({ ...base, providerUsage: () => source, readProviderUsage: async () => source }, {}, true);
  assert.equal(quota.status("anthropic/fable"), "reserved");
  assert.equal(quota.status("anthropic/sonnet"), "available");
  assert.equal(quota.status("another/fable"), "unknown");
});

test("les fenêtres périmées, le débit minute et une autre famille ne bloquent pas un modèle", async () => {
  const { remainingPercent } = await import("../src/routing/quota.ts");
  for (const view of [
    limits([windowFor(99)], "openai", 301000),
    limits([windowFor(99, { resetsAt: new Date(Date.now() - 1).toISOString() })]),
    limits([windowFor(99, { id: "unrelated:secondary" })]),
    limits([{ id: "tokens", unit: "tokens", label: "rate", remaining: 1, limit: 100 }]),
  ])
    assert.equal(remainingPercent(view, astra), undefined);
  assert.equal(remainingPercent(limits([windowFor(10, { exhausted: true })]), astra), 0);
});
test("le changement de quota pendant la décision prime sur le prix et la préférence initiale", async () => {
  const result = await setup(
    limits([windowFor(20)]),
    { allow: [terra, astra, go] },
    limits([windowFor(99, { model: "minimax-m4" })], "opencode-go"),
  ).run();
  assert.equal(result.selector, terra);
  assert.equal(result.routing.quota_status, "available");
  assert.equal(result.routing.quota_excluded, 1);
});
test("la réserve est inclusive et personnalisable, le projet ne peut pas la réduire", async (t) => {
  const { readRouting, saveWorkerFilter } = await import("../src/routing/config.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const home = mkdtempSync(join(tmpdir(), "octave-quota-")),
    cwd = join(home, "project");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [dir, quotaReservePercent] of [
    [home, 10],
    [cwd, 1],
  ] as const) {
    mkdirSync(join(dir, ".octave"), { recursive: true });
    writeFileSync(join(dir, ".octave/routing.json"), JSON.stringify({ quotaReservePercent }));
  }
  saveWorkerFilter({ crossProvider: true, allow: null }, home);
  const cfg = readRouting(cwd, home);
  assert.equal(cfg.quotaReservePercent, 10);
  await assert.rejects(
    setup(limits([windowFor(90)]), { quotaReservePercent: cfg.quotaReservePercent, allow: [terra] }).run,
    /quota reserve/i,
  );
  const allowed = await setup(limits([windowFor(89.9)]), { quotaReservePercent: 10, allow: [terra] }).run();
  assert.equal(allowed.selector, terra);
  assert.equal(allowed.routing.quota_status, "available");
  writeFileSync(join(cwd, ".octave/routing.json"), '{"quotaReservePercent":-1}');
  assert.throws(() => readRouting(cwd, home), /Invalid/);
});
test("la consultation Go existante est partagée entre deux spawns et reste dans la frontière autorisée", async () => {
  let fetches = 0;
  const meter = (percent: number) => ({ status: "ok", percent, resetsAt: new Date(Date.now() + 3600000).toISOString() });
  const access = createModelAccess(
    { OPENAI_API_KEY: "fixture", OPENCODE_GO_API_KEY: "fixture" },
    {
      usage: {
        fetch: async () => {
          fetches++;
          return new Response(JSON.stringify({ usage: { monthly: meter(15), weekly: meter(99), rolling: meter(10) } }));
        },
      },
    },
  );
  const service = new DecisionService(access, 1);
  const run = (crossProvider: boolean) =>
    new WorkerRouter({ sync: false, crossProvider }).select(
      access,
      service,
      access.resolve(astra),
      "max",
      "code",
      "main",
      undefined,
      new AbortController().signal,
      false,
    );
  assert.equal((await run(false)).routing.reason, "provider_boundary");
  assert.equal(fetches, 0);
  const results = await Promise.all([run(true), run(true)]);
  assert.equal(fetches, 1);
  assert.ok(results.every((x) => x.routing.reason === "decision_quota_reserve"));
});

test("le quota local seul suffit même sans lecture du point Go", async () => {
  const { quotaGuard } = await import("../src/routing/quota.ts");
  const quota = await quotaGuard(
    {
      ...base,
      providerUsage: () => ({
        providers: [
          {
            id: "local",
            models: [],
            quota: {
              source: "usage-endpoint",
              at: new Date().toISOString(),
              windows: [windowFor(99, { id: "weekly" })],
            },
          },
        ],
      }),
    },
    {},
    false,
  );
  assert.equal(quota.status("local/model"), "reserved");
});

test("une réponse partielle ne masque ni ne rajeunit le quota hebdomadaire déjà observé", async () => {
  const { ProviderUsageMeter } = await import("../src/provider-usage.ts");
  const { remainingPercent } = await import("../src/routing/quota.ts");
  const meter = new ProviderUsageMeter();
  const now = Date.now();
  meter.response("openai", 200, { "x-codex-secondary-used-percent": "99" }, now);
  meter.response("openai", 200, { "x-ratelimit-remaining-requests": "100" }, now + 1000);
  assert.equal(remainingPercent(meter.snapshot(), astra, now + 1000), 1);
  meter.response("openai", 200, { "x-codex-primary-used-percent": "20" }, now + 250000);
  assert.equal(remainingPercent(meter.snapshot(), astra, now + 250000), 1);
  assert.equal(remainingPercent(meter.snapshot(), astra, now + 301000), 80);
  meter.response("openai", 200, { "x-codex-secondary-used-percent": "0" }, now + 302000);
  assert.equal(remainingPercent(meter.snapshot(), astra, now + 302000), 80);
  meter.resetLimits("openai");
  assert.equal(remainingPercent(meter.snapshot(), astra, now + 302000), undefined);
});
