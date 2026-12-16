import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { readWorkflows } from "../gui/server/workflows.ts";
import { parseWorkflows } from "../gui/src/protocol/workflows.ts";
import { loadAgentResources } from "../src/agent-resources.ts";

const lab = resolve("showcase/factory");
const python = resolve(".venv/bin/python");
function setup(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "octave-observation-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const skill = join(cwd, ".agents/skills/factory");
  cpSync(join(lab, ".agents/skills/factory"), skill, { recursive: true });
  const dir = join(cwd, ".harness-state/workflows");
  const env = { PATH: process.env.PATH, PYTHONPATH: skill };
  const run = (code: string) => execFileSync(python, ["-c", code], { cwd, env, timeout: 10000 });
  const list = async () => parseWorkflows(await readWorkflows(cwd));
  return { cwd, dir, env, skill, run, list };
}

test("Les quatre modèles de fonctions se composent dans une copie autonome du skill", async t => {
  const { cwd, run, list } = setup(t);
  const resources = await loadAgentResources(cwd, "project", false);
  assert.match(resources.prompt, /factory\/SKILL.md/);
  assert.doesNotMatch(resources.prompt, /pipeline_monitor\.py/);
  run(`
from templates.bugfix import repair
from templates.refactor import refactor
from templates.review import review
from templates.pipeline_monitor import monitor
def fix(value):
    clean = repair(value, lambda v: v.isdigit(), lambda v, i: v.strip())
    new = refactor(clean, int, lambda x, y: int(x) == y)
    return review(new, {"positif":lambda n:n>0, "pair": lambda n:n%2==0})
assert monitor([" 3 ", " 3 ", " 3 ", "0", " 4 ", " 4 "], fix, threshold=2, is_green=str.isdigit) == [
    {"positif":True,"pair":False}, {"positif":True,"pair":True}]
`);
  const result = await list();
  assert.equal(result.runs.length, 1);
  const steps = result.runs[0]!.steps;
  assert.equal(steps.filter(s => s.kind === "workflow").length, 7);
  assert.ok(steps.every(s => s.status === "done"));
  assert.equal(steps.find(s => s.detail === "repair()")!.parent, 2);
});

test("Deux tâches concurrentes conservent leurs parents sans publier leurs données", async t => {
  const { run, list, dir } = setup(t);
  run(`
import asyncio
from observe import observe
@observe(kind="validation")
async def child(flag):
    await asyncio.sleep(.01)
    if flag: raise ValueError("exception-privée")
    return "résultat-privé"
@observe()
async def branch(flag):
    return await child(flag)
@observe(kind="workflow")
async def main():
    return await asyncio.gather(branch(True), branch(False), return_exceptions=True)
assert asyncio.run(main())[1] == "résultat-privé"
`);
  const steps = (await list()).runs[0]!.steps;
  assert.deepEqual(steps.map(s => s.parent), [null, 1, 2, 1, 4]);
  assert.deepEqual(steps.map(s => s.status), ["done", "failed", "failed", "done", "done"]);
  assert.ok(steps.every(s => s.ended! >= s.started!));
  assert.doesNotMatch(readFileSync(join(dir, readdirSync(dir)[0]!), "utf8"), /privé|flag/);
});

test("Une observation en cours devient interrompue après la mort du processus", { timeout: 15000 }, async t => {
  const { cwd, env, list } = setup(t);
  const child = spawn(python, ["-c", `
from observe import observe
import time
@observe(kind="workflow")
def wait():
    print("ok",flush=True)
    time.sleep(20)
wait()
`], { cwd, env });
  const exit = once(child, "exit");
  try {
    await once(child.stdout, "data");
    assert.equal((await list()).runs[0]?.status, "running");
  } finally { child.kill("SIGKILL"); await exit; }
  assert.equal((await list()).runs[0]?.status, "interrupted");
});

test("Une panne du journal laisse intactes la valeur et l’exception métier", t => {
  const { run } = setup(t);
  run(`
import observe
from unittest.mock import patch
@observe.observe()
def fn(fail):
    if fail: raise LookupError("métier")
    return 17
with patch.object(observe.fcntl,"flock"), patch("builtins.open") as opened:
    opened.return_value.flush.side_effect = OSError("disque")
    opened.return_value.close.side_effect = OSError("disque")
    assert fn(False) == 17
    try: fn(True)
    except LookupError: pass
    else: raise AssertionError()
`);
});

test("La vue des workflows retrouve une correction en pause puis ses anciennes tentatives", async t => {
  const { cwd, list } = setup(t);
  const factory = (...args: string[]) => execFileSync(python,
    [join(lab, "factory.py"), "--root", join(cwd, ".harness-state/factory"), ...args], { cwd, env: { PATH: process.env.PATH } });
  factory("run", "tri", "quicksort", "--pause-after", "implement");
  const run = (await list()).runs[0]!;
  assert.equal(run.status, "paused");
  assert.match(run.steps[0]!.detail!, /Attendu.+-1, -1/);
  assert.match(run.steps[1]!.patch!, /\+.*<= pivot/);
  assert.equal(run.steps[2]!.status, "pending");
  factory("resume", "tri", "--pause-after", "validate");
  factory("resume", "tri", "--from", "validate");
  const done = (await list()).runs[0]!;
  assert.equal(done.status, "done");
  assert.equal(done.previous?.length, 1);
  assert.equal(done.previous?.[0]?.kind, "validate");
  assert.match(done.steps.at(-1)!.detail!, /364/);
});

test("Le lecteur écarte les liens et les observations invalides sans charger le projet", async t => {
  const { cwd, list, dir } = setup(t);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cwd, "observe.py"), "open('execute','w').close()");
  writeFileSync(join(cwd, "externe"), '{"secret":"externe"}\n');
  symlinkSync(join(cwd, "externe"), join(dir, "a".repeat(32)+".jsonl"));
  writeFileSync(join(dir, "b".repeat(32)+".jsonl"), "invalide\n");
  assert.deepEqual(await list(), { runs: [], ignored: 1 });
  assert.equal(existsSync(join(cwd, "execute")), false);
  assert.deepEqual(parseWorkflows({ runs: [{ status: "done" }], ignored: 0 }), { runs: [], ignored: 1 });
});

test("Le score distingue un décorateur quelconque d’une instrumentation complète", t => {
  const { cwd, skill } = setup(t);
  cpSync(join(skill, "observe.py"), join(cwd, "observe.py"));
  writeFileSync(join(cwd, "solution.py"), `
from observe import observe
from functools import cache
@cache
def select(item): return item
@observe()
def group(data): raise LookupError()
@observe()
def slow(data): return data
@observe(kind="workflow")
def run(data):
    try: group(data)
    except LookupError: pass
    return slow(["a","b"] if len(data)==5 else [])
`);
  execFileSync(python, ["-IS", join(lab, "experiments/score.py"), "latency"], { cwd, env: {} });
  const result = JSON.parse(readFileSync(join(cwd,"score.json"), "utf8"));
  assert.equal(result.valid, true);
  assert.equal(result.complete, false);
  assert.deepEqual(result.executed, ["group", "run", "slow"]);
});

test("Le correcteur de composition distingue plusieurs modules des appels répétés", () => {
  execFileSync(python, ["-SB", join(lab, "experiments/composition/check.py")], { env: {}, timeout: 15000 });
});
