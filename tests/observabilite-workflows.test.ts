import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { groupStatus, summarize, turnReport } from "../gui/src/store/workflow-summary.ts";
import { initialState } from "../gui/src/store/state.ts";
import type { Workflow } from "../gui/src/protocol/workflows.ts";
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

test("Les 62 appels du suivi de pipelines se lisent en deux étapes dépliables", async t => {
  const { run, list } = setup(t);
  run(`
from observe import observe
from templates.review import review
from templates.pipeline_monitor import monitor
@observe(kind="workflow")
def pipelines():
    for _ in range(14):
        review(1, {"tests":bool,"couverture":bool,"latence":bool})
    monitor([False, True, False], str)
    monitor([False], str)
pipelines()
`);
  const result = (await list()).runs[0]!;
  const { stages, metrics } = summarize(result);
  assert.equal(result.steps.length, 62);
  assert.deepEqual(stages.map(s => [s.name, s.calls.length]), [["Revue par critères",14],["Surveillance des incidents",2]]);
  assert.deepEqual(metrics.map(m => [m.label, m.count]), [["revues",14],["critères vérifiés",42],["incidents traités",3]]);
  assert.deepEqual(stages.flatMap(s => s.calls.flatMap(c => c.steps.map(step => step.id))), result.steps.slice(1).map(s => s.id));
  assert.equal(stages[0]?.calls[0]?.steps.length, 4);
  assert.equal(stages[1]?.calls[1]?.steps.length, 2);
});

test("Le suivi distingue les passages successifs et les échecs imbriqués", () => {
  const run: Workflow = { id:"x", name:"Lot", origin:"python", status:"running", started:10, truncated:false, steps:[
    { id:1, name:"Lot", kind:"workflow", depth:0, status:"running" },
    { id:2, name:"Lire", kind:"step", depth:1, parent:1, status:"done" },
    { id:3, name:"Lire", kind:"step", depth:1, parent:1, status:"running" },
    { id:4, name:"Vérifier", kind:"step", depth:2, parent:2, status:"failed" },
    { id:5, name:"Préparer", kind:"step", depth:1, parent:1, status:"done" },
    { id:6, name:"Lire", kind:"step", depth:1, parent:1, status:"running" },
  ] };
  const { stages } = summarize(run);
  assert.deepEqual(stages.map(g => g.name), ["Lire","Préparer","Lire"]);
  assert.deepEqual(stages[0]?.calls[0]?.steps.map(s => s.id), [2,4]);
  assert.equal(stages[0]?.issues, 1);
  assert.equal(groupStatus([run.steps[2]!,run.steps[3]!]), "running");
  assert.equal(groupStatus([run.steps[1]!,run.steps[3]!]), "failed");
  assert.equal(stages[0]?.status, "running");
  assert.equal(summarize({...run, steps:run.steps.slice(0,1)}).stages.length, 0);
});

test("Le compte rendu du tour reste distinct des résultats d’une exécution", () => {
  const state = initialState();
  const cell = { key:"c", number:5, turnId:"t", host:false, label:"", agentId:"main", status:"ok",
    startedAt:new Date(1000).toISOString(), endedAt:new Date(2000).toISOString(),
    codeTruncated:false, output:"omitted", outputs:{}, outputTruncated:false, received:{} } as const;
  state.cells.c = cell;
  state.results.t = true;
  state.thread.push({kind:"assistant", key:"a", turnId:"t", text:"Bilan", truncated:false},
    {kind:"assistant", key:"b", turnId:"autre", text:"Autre", truncated:false});
  assert.equal(turnReport(state, 1.1)?.message.text, "Bilan");
  assert.equal(turnReport(state, 1.5)?.cell, 5);
  assert.equal(turnReport(state, 2.2), undefined);
  state.failures.t = 0;
  assert.equal(turnReport(state, 1.1), undefined);
  delete state.failures.t;
  state.interrupted.t = "";
  assert.equal(turnReport(state, 1.1), undefined);
  delete state.interrupted.t;
  state.cells.other = {...cell, key:"other", agentId:"sous-agent"};
  assert.equal(turnReport(state, 1.5), undefined);
});

test("Les grandes étapes se mettent à jour avant la fin du workflow", { timeout: 15000 }, async t => {
  const { cwd, env, list } = setup(t);
  const child = spawn(python, ["-c", `
from observe import observe
@observe()
def lire(): pass
@observe()
def produire():
    print("ok",flush=True)
    input()
@observe(kind="workflow")
def main():
    lire()
    produire()
main()
`], { cwd, env });
  const exit = once(child, "exit");
  try {
    await once(child.stdout, "data");
    const running = (await list()).runs[0]!;
    assert.equal(running.status, "running");
    assert.deepEqual(summarize(running).stages.map(s => s.status), ["done", "running"]);
    child.stdin.end("\n");
    await exit;
    const done = (await list()).runs[0]!;
    assert.equal(done.id, running.id);
    assert.deepEqual(summarize(done).stages.map(s => s.status), ["done", "done"]);
  } finally { if (child.exitCode === null) child.kill(); }
});
