import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import { ArenaCache, fetchArena, type Snapshot } from "../src/routing/arena.ts";
import { readRouting } from "../src/routing/config.ts";
import { WorkerRouter } from "../src/routing/router.ts";
import { DecisionService } from "../src/decisions.ts";
import { createModelAccess, DEFAULT_MODEL } from "../src/models.ts";

const access = createModelAccess({ OPENCODE_GO_API_KEY: "fixture", OPENAI_API_KEY: "fixture" }, { usage: { fetch: async () => new Response(null, { status: 503 }) } });
const parent = access.resolve(DEFAULT_MODEL);
const luna = "opencode-go/gpt-6-luna";
function dir(t: TestContext) {
  const d = mkdtempSync(join(tmpdir(), "octave-router-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}
function sample(): Snapshot {
  const rows = ["GPT-6 Luna (Max)", "GPT-6 Luna (Medium)", "DeepSeek-V4.1-Flash-20261214 (Max)"].map((name, i) => ({
    name,
    rank: i + 1,
    date: "2026-12-18",
    score: 1200 - i * 50,
    lower: 1190 - i * 50,
    upper: 1210 - i * 50,
    sessions: 1500,
  }));
  return { revision: "a".repeat(40), fetched: Date.now(), rows: { code: rows, tools: rows, work: rows } };
}

test("Arena synchronise une seule fois, réutilise le cache et conserve le dernier instantané valide", async (t) => {
  const file = join(dir(t), "cache.json");
  let calls = 0;
  const cache = new ArenaCache(file, async () => {
    calls++;
    return sample();
  });
  const views = await Promise.all([cache.get(), cache.get()]);
  assert.equal(calls, 1);
  const cold = new ArenaCache(file, async () => {
    throw Error();
  });
  assert.deepEqual(await cold.get(), views[0]);
  const old = { ...sample(), fetched: 0 };
  writeFileSync(file, JSON.stringify(old));
  const broken = new ArenaCache(file, async () => ({ ...sample(), revision: "bad" }));
  assert.deepEqual(await broken.get(), { status: "stale", data: old });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), old);
  writeFileSync(file, "{");
  assert.equal(
    (
      await new ArenaCache(file, async () => {
        throw Error();
      }).get()
    ).status,
    "offline",
  );
});

test("un instantané Arena de la veille sert aussitôt pendant un seul rafraîchissement en arrière-plan", { timeout: 5000 }, async (t) => {
  const root = dir(t);
  const file = join(root, "cache.json");
  const old = { ...sample(), fetched: Date.now() - 25 * 3600_000 };
  const loads: { resolve(data: Snapshot): void; reject(error: Error): void }[] = [];
  const load = () => new Promise<Snapshot>((resolve, reject) => loads.push({ resolve, reject }));
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  writeFileSync(file, JSON.stringify(old));
  const cache = new ArenaCache(file, load);
  const views = await Promise.all([cache.get(), cache.get(), new ArenaCache(file, load).get()]);
  for (const view of views) assert.deepEqual(view, { data: old, status: "stale" });
  assert.equal(loads.length, 1);

  // Un rejet tardif laisse l'instantané en place et n'est pas retenté avant le délai.
  loads[0]!.reject(Error("timeout"));
  await turn();
  assert.deepEqual(await cache.get(), { data: old, status: "stale" });
  assert.equal(loads.length, 1);

  const next = new ArenaCache(file, load);
  assert.equal((await next.get()).status, "stale");
  assert.equal(loads.length, 2);
  const data = { ...sample(), revision: "b".repeat(40) };
  loads[1]!.resolve(data);
  while ((await next.get()).status === "stale") await turn();
  assert.deepEqual(await next.get(), { data, status: "fresh" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), data);
  assert.equal(loads.length, 2);

  // Sans aucun instantané, la première décision attend toujours le chargement.
  const first = new ArenaCache(join(root, "vide.json"), load).get();
  assert.equal(await Promise.race([first, turn().then(() => "en attente")]), "en attente");
  loads[2]!.resolve(data);
  assert.deepEqual(await first, { data, status: "fresh" });
});

test("Arena refuse une page incomplète et les révisions mélangées, sans transmettre de mission", async () => {
  for (const mode of ["ok", "missing", "revision", "duplicate", "total"]) {
    const fake: typeof fetch = async (url) => {
      const u = new URL(String(url));
      assert.equal(u.origin, "https://datasets-server.huggingface.co");
      assert.deepEqual([...u.searchParams.keys()], ["dataset", "config", "split", "where", "offset", "length"]);
      const category = u.searchParams.get("where")!.split("'")[1];
      const rows = sample().rows.code.map((r) => ({
        row: {
          category,
          model_name: r.name,
          rank: r.rank,
          index_score: r.score,
          index_score_ci_lower: r.lower,
          index_score_ci_upper: r.upper,
          session_count: r.sessions,
          leaderboard_publish_date: r.date,
        },
      }));
      const offset = Number(u.searchParams.get("offset"));
      const page = mode === "duplicate" ? rows.slice(0, 1) : rows.slice(offset, offset + 1);
      return Response.json(
        { rows: mode === "missing" ? [] : page, num_rows_total: mode === "total" && !offset ? 4 : 3 },
        { headers: { "x-revision": (mode === "revision" && category === "work" ? "b" : "a").repeat(40) } },
      );
    };
    if (mode === "ok") assert.deepEqual((await fetchArena(fake)).rows, sample().rows);
    else await assert.rejects(fetchArena(fake));
  }
});

test("le catalogue distingue les efforts, ne devine pas les dates et exclut les fournisseurs étrangers", async (t) => {
  const cache = new ArenaCache(join(dir(t), "s"), async () => sample());
  const router = new WorkerRouter({}, cache);
  const max = await router.catalog(access, parent, "max");
  assert.deepEqual(
    max.candidates.map((x) => [x.selector, x.scores.coding]),
    [[luna, 100]],
  );
  assert.equal((await router.catalog(access, parent, "medium")).candidates[0]?.scores.coding, 50);
  const manual = new WorkerRouter({ models: { [DEFAULT_MODEL]: { arena: sample().rows.code[2]!.name } } }, cache);
  assert.ok(
    (await manual.catalog(access, parent, "max")).candidates.some((x) => x.selector === DEFAULT_MODEL && x.scores.coding === 0),
  );
});

test("le projet personnalise les compétences du profil global sans activer les transferts externes", async (t) => {
  const root = dir(t),
    home = dir(t);
  for (const d of [home, root]) mkdirSync(join(d, ".octave"));
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "src"));
  const file = join(root, ".octave", "routing.json");
  writeFileSync(
    join(home, ".octave", "routing.json"),
    JSON.stringify({ sync: false, models: { [luna]: { scores: { coding: 92 } } } }),
  );
  writeFileSync(
    file,
    JSON.stringify({
      skills: { triage: { description: "Group CI failures", minimum: 70 }, vision: null },
      models: { [luna]: { scores: { triage: 80 } } },
    }),
  );
  const router = new WorkerRouter(readRouting(join(root, "src"), home));
  assert.equal(router.skills.vision, undefined);
  const { candidates } = await router.catalog(access, parent, "max");
  assert.deepEqual(
    candidates.map((c) => c.scores),
    [{ coding: 92, triage: 80 }],
  );
  for (const bad of [
    { crossProvider: true },
    { skills: { custom: { description: "missing minimum" } } },
    { models: { [luna]: { scores: { coding: 105 } } } },
    { allow: "*" },
    { enabled: 1 },
  ]) {
    writeFileSync(file, JSON.stringify(bad));
    assert.throws(() => readRouting(root, home), /Invalid or unreadable/);
  }
});

test("échec, absence de JEV et refus inter-fournisseurs préservent le modèle hérité", async () => {
  let calls = 0;
  const failing = {
    ...access,
    classify: async () => {
      calls++;
      throw Error("not exposed");
    },
  };
  const service = new DecisionService(failing, 1);
  const router = new WorkerRouter({ sync: false, models: { [luna]: { scores: { coding: 80 } } } });
  const run = (model = parent, signal = new AbortController().signal) =>
    router.select(failing, service, model, "max", "code", "main", undefined, signal, false);
  assert.equal((await run(access.resolve("openai/gpt-6.3-astra"))).routing.reason, "provider_boundary");
  assert.equal(calls, 0);
  assert.equal((await run()).selector, DEFAULT_MODEL);
  assert.equal(calls, 1);
  await assert.rejects(run(parent, AbortSignal.abort()), { name: "AbortError" });
  const noKey = createModelAccess();
  assert.equal(
    (await router.select(noKey, service, parent, "max", "code", "main", undefined, new AbortController().signal, false)).routing
      .reason,
    "routing_unavailable",
  );
  assert.equal(calls, 1);
});

test("le projet ne peut pas élargir les autorisations de routage personnel", (t) => {
  const root = dir(t),
    home = dir(t);
  for (const d of [home, root]) mkdirSync(join(d, ".octave"));
  writeFileSync(
    join(home, ".octave", "routing.json"),
    JSON.stringify({
      sync: false,
      enabled: false,
      skills: { vision: null },
      allow: [luna],
      models: { [luna]: { disabled: true } },
    }),
  );
  writeFileSync(
    join(root, ".octave", "routing.json"),
    JSON.stringify({
      sync: true,
      enabled: true,
      skills: { vision: { minimum: 10 } },
      allow: [DEFAULT_MODEL, luna],
      models: { [luna]: { disabled: false } },
    }),
  );
  const cfg = readRouting(root, home);
  assert.deepEqual(cfg.allow, [luna]);
  assert.equal(cfg.sync, false);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.models?.[luna]?.disabled, true);
  assert.equal(cfg.skills?.vision, null);
});

test("l’écran global modifie seulement le filtre personnel et les workers suivants le relisent", async (t) => {
  const { saveWorkerFilter, personalRouting } = await import("../src/routing/config.ts");
  const { projectRouter } = await import("../src/routing/router.ts");
  const { parseCommand } = await import("../src/engine/protocol.ts");
  const home = dir(t),
    root = dir(t);
  const file = join(home, ".octave", "routing.json");
  mkdirSync(join(home, ".octave"));
  const initial = {
    sync: false,
    skills: { review: { minimum: 80 } },
    models: { [luna]: { scores: { review: 90 } }, [DEFAULT_MODEL]: { scores: { review: 89 } } },
  };
  writeFileSync(file, JSON.stringify(initial));
  const live = projectRouter(root, home);
  const ids = async () => (await live().catalog(access, parent, "max")).candidates.map((m) => m.selector).sort();
  assert.deepEqual(await ids(), [luna, DEFAULT_MODEL].sort());
  const command = { type: "set_worker_filter", id: "1", allow: [luna], crossProvider: false, expected: { allow: null, crossProvider: false } };
  assert.deepEqual(parseCommand(JSON.stringify(command)), command);
  for (const allow of [[1], [""], ["bad"], {}, undefined])
    assert.notEqual(parseCommand(JSON.stringify({ ...command, allow })).type, "set_worker_filter");
  saveWorkerFilter({ allow: [luna], crossProvider: false }, home);
  assert.deepEqual(await ids(), [luna]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...initial, allow: [luna] });
  saveWorkerFilter({ allow: [], crossProvider: true }, home);
  assert.deepEqual(await ids(), []);
  const empty = await live().select(
    access,
    new DecisionService(access, 1),
    parent,
    "max",
    "read logs",
    "main",
    undefined,
    new AbortController().signal,
    false,
  );
  assert.equal(empty.routing.reason, "empty_allowlist");
  assert.equal(personalRouting(home).crossProvider, true);
  saveWorkerFilter({ allow: null, crossProvider: false }, home);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), initial);
  writeFileSync(file, "{broken");
  assert.throws(() => saveWorkerFilter({ allow: [], crossProvider: false }, home));
  assert.equal(readFileSync(file, "utf8"), "{broken");
});

test("un projet ne peut pas réactiver l'apprentissage ni augmenter le taux d'exploration personnel", (t) => {
  const home = dir(t), cwd = dir(t);
  const config = (path: string, value: object) => {
    mkdirSync(join(path, ".octave"), { recursive: true });
    writeFileSync(join(path, ".octave/routing.json"), JSON.stringify(value));
  };
  config(home, { learning: false, exploration: 0 });
  config(cwd, { learning: true, exploration: 0.5 });
  assert.equal(readRouting(cwd, home).learning, false);
  assert.equal(readRouting(cwd, home).exploration, 0);
  config(cwd, { exploration: 1.01 });
  assert.throws(() => readRouting(cwd, home), /Invalid/);
});

test("une fenêtre obsolète ne réactive pas l’autorisation inter-fournisseurs",async t=>{
  const {saveWorkerFilter,personalRouting}=await import("../src/routing/config.ts");
  const home=dir(t);
  const original={allow:null,crossProvider:true};
  saveWorkerFilter(original,home);
  saveWorkerFilter({allow:null,crossProvider:false},home,original);
  assert.throws(()=>saveWorkerFilter({allow:[luna],crossProvider:true},home,original),/changed elsewhere/);
  assert.deepEqual(personalRouting(home),{});
});
