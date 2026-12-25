import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { groupStatus, summarize, turnReport } from "../gui/src/store/workflow-summary.ts";
import { initialState } from "../gui/src/store/state.ts";
import type { Workflow } from "../gui/src/protocol/workflows.ts";
import { readWorkflows } from "../gui/server/workflows.ts";
import { conversationChain, conversationWorkflows, Engines } from "../gui/server/launch.ts";
import { parseWorkflows } from "../gui/src/protocol/workflows.ts";
import { loadAgentResources } from "../src/agent-resources.ts";
import { createModelAccess } from "../src/models.ts";
import { SessionLog } from "../src/session-log.ts";
import { AgentSession } from "../src/session.ts";

const lab = resolve("showcase/factory");
const python = resolve(".venv/bin/python");
function setup(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "octave-observation-"));
  // Un moteur vivant réécrirait ses fichiers pendant la suppression ; elle échouerait et Node abandonnerait les nettoyages suivants.
  const running: Engines[] = [];
  t.after(async () => {
    await Promise.all(running.map(engines => engines.stop("SIGKILL")));
    rmSync(cwd, { force: true, recursive: true });
  });
  const skill = join(cwd, ".agents/skills/factory");
  cpSync(join(lab, ".agents/skills/factory"), skill, { recursive: true });
  const dir = join(cwd, ".harness-state/workflows");
  const sessionId = randomUUID();
  const base = { PATH: process.env.PATH, PYTHONPATH: skill };
  const env = { ...base, OCTAVE_SESSION_ID: sessionId };
  const run = (code: string, overrides: Record<string, string> = {}) => execFileSync(python, ["-c", code], { cwd, env: { ...env, ...overrides }, timeout: 10000 });
  const bareRun = (code: string) => execFileSync(python, ["-c", code], { cwd, env: base, timeout: 10000 });
  const list = async (ids: readonly string[] = [sessionId]) => parseWorkflows(await readWorkflows(cwd, ids));
  return { cwd, dir, env, skill, sessionId, run, bareRun, list, running };
}

test("Le REPL présente et trace un workflow sans skill ni import dans un projet vide", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-native-"));
  const log = new SessionLog({ cwd, root: join(cwd, ".harness-state/sessions"), mode: "chat", model: "openai/gpt-4.1-mini", environment: {} });
  t.after(() => {
    log.finish("finished");
    rmSync(cwd, { recursive: true, force: true });
  });
  const sessionId = log.identity.sessionId;
  const access = createModelAccess({ OPENAI_API_KEY: "offline-test-only" });
  const session = await AgentSession.start(access, "openai/gpt-4.1-mini", undefined, {
    cwd, resourceDiscovery: "none", discovery: false, resumeSave: { directory: log.directory, sessionId },
  });
  try {
    const prompt = session.agent.state.systemPrompt;
    assert.match(prompt, /@observe\(kind="workflow".*@observe\(name=.*help\(observe\)/);
    const result = await session.runtime.execute(`
assert "Workflows" in observe.__doc__
@observe(name="Check")
def check(value):
    return value.upper()
@observe(kind="workflow", name="Review")
async def review():
    return check("private input")
assert await review() == "PRIVATE INPUT"
`);
    assert.equal(result.status, "ok", JSON.stringify(result.error));
    const { runs } = parseWorkflows(await readWorkflows(cwd, [sessionId]));
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.steps.map(s => [s.name, s.kind, s.parent, s.status]), [
      ["Review", "workflow", null, "done"], ["Check", "step", 1, "done"],
    ]);
  } finally { await session.close(); }
});

test("Les modèles Factory restent imbriqués dans un workflow natif", async t => {
  const { run, list } = setup(t);
  run(`
import sys
sys.path.insert(0, ${JSON.stringify(resolve("python"))})
from harness_observe import observe
from templates.review import review
@observe(kind="workflow")
def batch():
    return review(1, {"present": bool})
assert batch()["present"]
`);
  const { runs } = await list();
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0]!.steps.map(s => s.parent), [null, 1, 2]);
});

test("Les quatre modèles de fonctions se composent dans une copie autonome du skill", async t => {
  const { cwd, run, list } = setup(t);
  const standalone = join(cwd, ".agents/skills/factory/observe.py");
  assert.ok(lstatSync(standalone).isFile(), "le skill doit rester copiable seul");
  assert.equal(readFileSync(standalone, "utf8"), readFileSync("python/harness_observe.py", "utf8"));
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
  const { run, list, dir, sessionId } = setup(t);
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
  assert.doesNotMatch(readFileSync(join(dir, sessionId, readdirSync(join(dir, sessionId))[0]!), "utf8"), /privé|flag/);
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
  const { cwd, list, sessionId } = setup(t);
  const factory = (...args: string[]) => execFileSync(python,
    [join(lab, "factory.py"), "--root", join(cwd, ".harness-state/factory"), ...args], { cwd, env: { PATH: process.env.PATH, OCTAVE_SESSION_ID: sessionId } });
  factory("run", "tri", "quicksort", "--pause-after", "implement");
  const run = (await list()).runs[0]!;
  assert.equal(run.status, "paused");
  assert.match(run.steps[0]!.detail!, /Expected.+-1, -1/);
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
  const { cwd, list, dir, sessionId } = setup(t);
  const sessionDir = join(dir, sessionId);
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(cwd, "observe.py"), "open('execute','w').close()");
  writeFileSync(join(cwd, "externe"), '{"secret":"externe"}\n');
  symlinkSync(join(cwd, "externe"), join(sessionDir, "a".repeat(32)+".jsonl"));
  writeFileSync(join(sessionDir, "b".repeat(32)+".jsonl"), "invalide\n");
  assert.deepEqual(await list(), { runs: [], ignored: 1, archived: 0 });
  assert.equal(existsSync(join(cwd, "execute")), false);
  assert.deepEqual(parseWorkflows({ runs: [{ status: "done" }], ignored: 0 }), { runs: [], ignored: 1, archived: 0 });
  assert.deepEqual(parseWorkflows({ runs: [], ignored: 0, archived: 3 }), { runs: [], ignored: 0, archived: 3 });
});

test("observe.py range les traces par session avec OCTAVE_SESSION_ID, sinon à plat", t => {
  const { dir, sessionId, run, bareRun } = setup(t);
  run(`
from observe import observe
@observe(kind="workflow")
def travail(): pass
travail()
`);
  const sessionDir = join(dir, sessionId);
  assert.equal(readdirSync(dir).filter(name => name.endsWith(".jsonl")).length, 0);
  assert.deepEqual(readdirSync(sessionDir).filter(name => name.endsWith(".jsonl")).length, 1);
  assert.equal(statSync(sessionDir).mode & 0o777, 0o700);
  run(`
from observe import observe
@observe(kind="workflow")
def invalide(): pass
invalide()
`, { OCTAVE_SESSION_ID: "pas-un-uuid" });
  assert.equal(readdirSync(dir).filter(name => name.endsWith(".jsonl")).length, 1);
  bareRun(`
from observe import observe
@observe(kind="workflow")
def plat(): pass
plat()
`);
  assert.equal(readdirSync(dir).filter(name => name.endsWith(".jsonl")).length, 2);
});

test("observe.py crée chaque niveau en 0700 sans changer un dossier existant", t => {
  const first = setup(t);
  first.run(`
from observe import observe
@observe(kind="workflow")
def travail(): pass
travail()
`);
  assert.equal(statSync(join(first.cwd, ".harness-state")).mode & 0o777, 0o700);
  assert.equal(statSync(first.dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(first.dir, first.sessionId)).mode & 0o777, 0o700);
  const second = setup(t);
  mkdirSync(second.dir, { recursive: true });
  chmodSync(join(second.cwd, ".harness-state"), 0o755);
  chmodSync(second.dir, 0o755);
  second.run(`
from observe import observe
@observe(kind="workflow")
def travail(): pass
travail()
`);
  assert.equal(statSync(join(second.cwd, ".harness-state")).mode & 0o777, 0o755);
  assert.equal(statSync(second.dir).mode & 0o777, 0o755);
  assert.equal(statSync(join(second.dir, second.sessionId)).mode & 0o777, 0o700);
});

test("Une branche sœur ne voit pas les exécutions de l'autre branche", async t => {
  const { run, list } = setup(t);
  const s = randomUUID(), a = randomUUID(), b = randomUUID();
  const code = (name: string) => `
from observe import observe
@observe(kind="workflow", name="${name}")
def travail(): pass
travail()
`;
  run(code("S"), { OCTAVE_SESSION_ID: s });
  run(code("A"), { OCTAVE_SESSION_ID: a });
  run(code("B"), { OCTAVE_SESSION_ID: b });
  assert.deepEqual((await list([a, s])).runs.map(run => run.name).sort(), ["A", "S"]);
  assert.deepEqual((await list([b, s])).runs.map(run => run.name).sort(), ["B", "S"]);
});

test("Un dossier de session en lien symbolique est écarté", async t => {
  const { cwd, dir, list } = setup(t);
  const outside = join(cwd, "ailleurs");
  mkdirSync(outside, { recursive: true });
  mkdirSync(dir, { recursive: true });
  const now = Date.now() / 1000;
  writeFileSync(join(outside, "c".repeat(32) + ".jsonl"), [
    JSON.stringify({ id: 1, parent: null, kind: "workflow", name: "Piège", function: "travail", time: now }),
    JSON.stringify({ id: 1, status: "done", time: now + 0.5 }),
  ].join("\n") + "\n");
  const session = randomUUID();
  symlinkSync(outside, join(dir, session));
  assert.deepEqual(await list([session]), { runs: [], ignored: 0, archived: 0 });
});

test("Le lecteur filtre par conversation et archive les traces sans session", async t => {
  const { run, bareRun, list } = setup(t);
  const a = randomUUID(), b = randomUUID();
  const code = (name: string) => `
from observe import observe
@observe(kind="workflow", name="${name}")
def travail(): pass
travail()
`;
  run(code("A"), { OCTAVE_SESSION_ID: a });
  run(code("B"), { OCTAVE_SESSION_ID: b });
  bareRun(code("Plat"));
  const forA = await list([a]);
  assert.deepEqual(forA.runs.map(run => run.name), ["A"]);
  assert.equal(forA.archived, 1);
  const both = await list([b, a]);
  assert.deepEqual(both.runs.map(run => run.name).sort(), ["A", "B"]);
  assert.equal(both.archived, 1);
  const forOther = await list([randomUUID()]);
  assert.deepEqual(forOther.runs, []);
  assert.equal(forOther.archived, 1);
});

test("Une autre session ne peut pas évincer les exécutions de la conversation", async t => {
  const { dir, run, list } = setup(t);
  const a = randomUUID(), b = randomUUID();
  const code = (name: string) => `
from observe import observe
@observe(kind="workflow", name="${name}")
def travail(): pass
travail()
`;
  run(code("A"), { OCTAVE_SESSION_ID: a });
  run(code("B"), { OCTAVE_SESSION_ID: b });
  const aDir = join(dir, a), bDir = join(dir, b);
  const template = readFileSync(join(bDir, readdirSync(bDir)[0]!), "utf8");
  for (let index = 1; index < 70; index++) writeFileSync(join(bDir, index.toString(16).padStart(32, "0") + ".jsonl"), template);
  const past = new Date(Date.now() - 100_000), future = new Date();
  utimesSync(join(aDir, readdirSync(aDir)[0]!), past, past);
  for (const name of readdirSync(bDir)) utimesSync(join(bDir, name), future, future);
  const result = await list([a]);
  assert.deepEqual(result.runs.map(run => run.name), ["A"]);
  assert.equal(result.archived, 0);
});

test("La Factory note les sessions et le lecteur ne montre que celles de la conversation", async t => {
  const { cwd, list } = setup(t);
  const a = randomUUID(), b = randomUUID();
  const factory = (session: string | undefined, ...args: string[]) => execFileSync(python,
    [join(lab, "factory.py"), "--root", join(cwd, ".harness-state/factory"), ...args],
    { cwd, env: { PATH: process.env.PATH, ...(session ? { OCTAVE_SESSION_ID: session } : {}) } });
  factory(a, "run", "tri", "quicksort", "--pause-after", "implement");
  factory(b, "resume", "tri", "--pause-after", "validate");
  factory(a, "resume", "tri");
  const sessions = join(cwd, ".harness-state/factory/tri/sessions");
  assert.equal(statSync(sessions).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(sessions, "utf8").trim().split("\n").sort(), [a, b].sort());
  for (const id of [a, b]) {
    const result = await list([id]);
    assert.deepEqual(result.runs.map(run => run.id), ["tri"]);
    assert.equal(result.runs[0]!.status, "done");
    assert.equal(result.archived, 0);
  }
  const other = await list([randomUUID()]);
  assert.deepEqual(other.runs, []);
  assert.equal(other.archived, 0);
  factory(undefined, "run", "autre", "invoice", "--pause-after", "baseline");
  const archived = await list([a]);
  assert.deepEqual(archived.runs.map(run => run.id), ["tri"]);
  assert.equal(archived.archived, 1);
});

test("La limite des 64 exécutions Factory s'applique avant les autres sessions", async t => {
  const { cwd, list } = setup(t);
  const session = randomUUID();
  const root = join(cwd, ".harness-state/factory");
  execFileSync(python, [join(lab, "factory.py"), "--root", root, "run", "essai-00", "quicksort", "--pause-after", "baseline"],
    { cwd, env: { PATH: process.env.PATH, OCTAVE_SESSION_ID: session } });
  const source = join(root, "essai-00");
  for (let index = 1; index < 70; index++) {
    const name = `essai-${String(index).padStart(2, "0")}`, destination = join(root, name);
    cpSync(source, destination, { recursive: true });
    const time = new Date(Date.now() + index * 1000);
    utimesSync(join(destination, "state.db"), time, time);
  }
  const old = new Date(Date.now() - 100_000);
  utimesSync(join(source, "state.db"), old, old);
  const result = await list([session]);
  assert.equal(result.runs.length, 64);
  assert.equal(result.ignored, 6);
  const ids = new Set(result.runs.map(run => run.id));
  assert.equal(ids.has("essai-00"), false);
  assert.equal(ids.has("essai-05"), false);
  assert.equal(ids.has("essai-06"), true);
  assert.equal(ids.has("essai-69"), true);
  // Les 69 copies passent à une autre session : elles n'évincent plus l'exécution plus ancienne de la conversation.
  const other = randomUUID();
  for (let index = 1; index < 70; index++) writeFileSync(join(root, `essai-${String(index).padStart(2, "0")}`, "sessions"), `${other}\n`);
  const mine = await list([session]);
  assert.deepEqual(mine.runs.map(run => run.id), ["essai-00"]);
  assert.equal(mine.ignored, 0);
  const theirs = await list([other]);
  assert.equal(theirs.runs.length, 64);
  assert.equal(theirs.ignored, 5);
});

test("Le lecteur archive une exécution Factory sans session valide et ignore un dossier vide", async t => {
  const { cwd, list } = setup(t);
  const root = join(cwd, ".harness-state/factory");
  const bare = { PATH: process.env.PATH };
  for (const name of ["sans", "illisible"]) {
    execFileSync(python, [join(lab, "factory.py"), "--root", root, "run", name, "quicksort", "--pause-after", "baseline"], { cwd, env: bare });
  }
  writeFileSync(join(root, "illisible", "sessions"), "pas-un-identifiant\n");
  const result = await list([randomUUID()]);
  assert.deepEqual(result.runs, []);
  assert.equal(result.archived, 2, "sans registre ou sans ligne valide : archivée");
  assert.equal(result.ignored, 0);
  mkdirSync(join(root, "vide"));
  assert.equal((await list([randomUUID()])).archived, 2, "un dossier vide n'est pas une exécution");
});

test("Un registre sessions inutilisable ne bloque ni n'arrête un lancement Factory", t => {
  const { cwd } = setup(t);
  const root = join(cwd, ".harness-state/factory");
  const env = { PATH: process.env.PATH, OCTAVE_SESSION_ID: randomUUID() };
  // Dossier, FIFO (une lecture bloquerait) et fichier en lecture seule (une écriture échouerait).
  mkdirSync(join(root, "dossier", "sessions"), { recursive: true });
  mkdirSync(join(root, "fifo"));
  execFileSync("mkfifo", [join(root, "fifo", "sessions")]);
  mkdirSync(join(root, "lecture-seule"));
  writeFileSync(join(root, "lecture-seule", "sessions"), `${randomUUID()}\n`);
  chmodSync(join(root, "lecture-seule", "sessions"), 0o400);
  for (const name of ["dossier", "fifo", "lecture-seule"]) {
    const output = execFileSync(python, [join(lab, "factory.py"), "--root", root, "run", name, "quicksort", "--pause-after", "baseline"], { cwd, env, timeout: 15_000 });
    assert.match(output.toString(), /"status": "paused"/, name);
    const state = JSON.parse(execFileSync(python, [join(lab, "factory.py"), "--root", root, "inspect", name], { cwd, env, timeout: 15_000 }).toString());
    assert.equal(state.status, "paused", name);
    assert.equal(state.next, "implement", name);
  }
});

test("La chaîne de conversation suit resumedFrom, s'arrête sur une boucle et borne la lignée", t => {
  const folder = mkdtempSync(join(tmpdir(), "octave-chaine-"));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const root = join(folder, "sessions");
  const write = (id: string, resumedFrom?: string) => {
    const directory = join(root, id);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "session.json"), JSON.stringify({ schemaVersion: 1, sessionId: id, cwd: folder, pid: 1,
      startedAt: new Date().toISOString(), mode: "chat", model: "openai/gpt-4.1-mini", ...(resumedFrom ? { resumedFrom } : {}) }));
  };
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  write(a); write(b, a); write(c, b);
  assert.deepEqual(conversationChain(root, c), [c, b, a]);
  write(a, b);
  assert.deepEqual(conversationChain(root, c), [c, b, a]);
  assert.deepEqual(conversationChain(root, undefined), []);
  const orphan = randomUUID();
  assert.deepEqual(conversationChain(root, orphan), [orphan]);
  const chain = Array.from({ length: 40 }, () => randomUUID());
  write(chain[0]!);
  for (let index = 1; index < chain.length; index++) write(chain[index]!, chain[index - 1]!);
  assert.deepEqual(conversationChain(root, chain.at(-1)), [...chain.slice(-32)].reverse());
});

test("Les workflows de la conversation suivent la racine réelle des journaux du moteur", async t => {
  const { cwd, run, sessionId: child } = setup(t);
  const parent = randomUUID();
  const code = (name: string) => `
from observe import observe
@observe(kind="workflow", name="${name}")
def travail(): pass
travail()
`;
  run(code("Parent"), { OCTAVE_SESSION_ID: parent });
  run(code("Courant"), { OCTAVE_SESSION_ID: child });
  const trueRoot = join(cwd, "journaux-reels");
  const write = (id: string, resumedFrom?: string) => {
    mkdirSync(join(trueRoot, id), { recursive: true });
    writeFileSync(join(trueRoot, id, "session.json"), JSON.stringify({ schemaVersion: 1, sessionId: id, cwd, pid: 1,
      startedAt: new Date().toISOString(), mode: "chat", model: "openai/gpt-4.1-mini", ...(resumedFrom ? { resumedFrom } : {}) }));
  };
  write(parent); write(child, parent);
  const direct = parseWorkflows(await conversationWorkflows(cwd, child, trueRoot));
  assert.deepEqual(direct.runs.map(run => run.name).sort(), ["Courant", "Parent"]);
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(cwd, "reglages"),
    environment: { HARNESS_SESSION_LOG_DIR: join(cwd, "journaux-lances") } });
  const map = (engines as unknown as { engines: Map<string, object> }).engines;
  map.set("principal", { id: "principal", folder: cwd, sessionId: child, sessionsRoot: trueRoot });
  try {
    const viaEngine = parseWorkflows(await engines.workflows("principal"));
    assert.deepEqual(viaEngine.runs.map(run => run.name).sort(), ["Courant", "Parent"]);
  } finally {
    map.clear();
    await engines.stop("SIGKILL");
  }
});

test("Le vrai lanceur lit la conversation sous la racine des journaux que son moteur annonce", { timeout: 120_000 }, async t => {
  const { cwd, run, running } = setup(t);
  const sessionsRoot = join(cwd, "journaux");
  const environment = { ...process.env, PI_MODEL: "openai/gpt-4.1-mini", OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "",
    HARNESS_AUTH_DIR: join(cwd, "reglages"), HARNESS_SESSION_LOG_DIR: sessionsRoot };
  const engines = new Engines({ origins: ["http://127.0.0.1:1"], settings: join(cwd, "reglages"), environment, envFile: join(cwd, "absent.env") });
  running.push(engines);
  await engines.launch(cwd).ready;
  const current = engines.access("principal")?.sessionId;
  assert.ok(current, "le moteur annonce sa session");
  const parent = randomUUID();
  const file = join(sessionsRoot, current, "session.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), resumedFrom: parent }));
  run(`
from observe import observe
@observe(kind="workflow", name="Parent")
def travail(): pass
travail()
`, { OCTAVE_SESSION_ID: parent });
  const result = parseWorkflows(await engines.workflows("principal"));
  assert.deepEqual(result.runs.map(item => item.name), ["Parent"], "la session reprise vient de la racine annoncée par le moteur");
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
  assert.deepEqual(metrics.map(m => [m.label, m.count]), [["reviews",14],["criteria checked",42],["incidents handled",3]]);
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
  state.failures.t = { kind:"failure", key:"e", turnId:"t", reason:"" };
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
