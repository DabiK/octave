import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import type { TestContext } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

const cwd = resolve("showcase/factory");
const python = resolve(".venv/bin/python");
const env = { PATH: process.env.PATH };
function lab(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave-factory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = ["factory.py", "--root", root];
  function cli(ok: boolean, ...args: string[]) {
    const result = spawnSync(python, [...base, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
    assert.ifError(result.error);
    assert.equal(result.status, ok ? 0 : 1, result.stdout + result.stderr);
    return ok ? result.stdout : result.stderr;
  }
  const run = (...args: string[]) => cli(true, ...args);
  const fail = (...args: string[]) => cli(false, ...args);
  const inspect = (id: string) => JSON.parse(run("inspect", id, "--detail", "all"));
  async function crash(step: string, live = false) {
    // Coupure au début de la temporisation, avant tout appel. Aucun accès réel fourni.
    const command = step === "baseline" ? ["run", "tri", "quicksort"] : ["resume", "tri"];
    const child = spawn(python, [...base, ...command, "--pace", "30"], { cwd,
      env: live ? { ...env, OPENAI_API_KEY: "test-sans-reseau" } : env });
    const exit = once(child, "exit");
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        assert.equal(JSON.parse(line).step, step);
        assert.equal(inspect("tri").active, true);
        assert.match(fail("resume", "tri"), /déjà active/);
        return;
      }
      assert.fail("Aucune tentative observée");
    } finally {
      child.kill("SIGKILL");
      assert.equal((await exit)[1], "SIGKILL");
    }
  }
  return { root, run, fail, inspect, crash };
}

test("Le chat reste disponible pendant un exercice et la pause conserve la correction", async t => {
  const { root, run, inspect } = lab(t);
  const scripts = [
    `import sys, shlex, subprocess, json
base = [sys.executable, "factory.py", "--root", ${JSON.stringify(root)}]
job = await process.start(shlex.join(base + ["run", "tri", "quicksort", "--pace", "1"]))
await job.notify_on_exit()`, undefined,
    `import asyncio
for _ in range(500):
    if '"step": "implement"' in await job.tail(4): break
    await asyncio.sleep(.02)
assert (await job.status()).running
state = json.loads(subprocess.check_output(base + ["inspect", "tri"]))
print(6 * 7, state["active"], state["next"])
subprocess.check_call(base + ["pause", "tri"])`, undefined,
  ];
  let call = 0;
  const stream: StreamFn = model => {
    const code = scripts[call++];
    const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
      timestamp: Date.now(), content: code ? [{ type: "toolCall", name: "python_repl", id: "c" + call, arguments: { code } }]
        : [{ type: "text", text: "ok" }], stopReason: code ? "toolUse" : "stop",
      usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const events = createAssistantMessageEventStream();
    events.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
    events.end();
    return events;
  };
  const session = await AgentSession.start({ ...createModelAccess({ OPENAI_API_KEY: "test" }), stream },
    "openai/gpt-4.1-mini", undefined, { cwd, resourceDiscovery: "project" });
  try {
    assert.match(session.agent.state.systemPrompt, /factory\/SKILL.md/);
    await session.runTurn("Lance le tri en fond");
    await session.runTurn("Calcule, inspecte et suspends");
    assert.match(JSON.stringify(session.agent.state.messages), /42 True implement/);
    const result = await session.runtime.execute("assert (await job.wait(timeout=15)).exit_code == 0");
    assert.equal(result.status, "ok", JSON.stringify(result));
  } finally { await session.close(); }
  assert.equal(inspect("tri").next, "validate");
  run("resume", "tri");
  assert.equal(inspect("tri").history.length, 5);
});

test("Une coupure brutale conserve les preuves et interdit deux propriétaires", async t => {
  const { run, inspect, crash, fail } = lab(t);
  const steps = ["baseline", "implement", "validate", "review", "deliver"];
  for (const [index, step] of steps.entries()) {
    const prefix = index ? inspect("tri").history : [];
    await crash(step);
    const interrupted = inspect("tri");
    assert.equal(interrupted.status, "interrupted");
    assert.equal(interrupted.next, step);
    if (step === "implement") assert.match(fail("resume", "tri", "--from", "deliver"), /préalables/);
    run("resume", "tri", "--pause-after", step);
    const history = inspect("tri").history;
    assert.deepEqual(history.slice(0, prefix.length), prefix);
    assert.equal(history.at(-2).status, "interrupted");
    assert.equal(history.at(-2).current, false);
    assert.equal(history.at(-1).status, "done");
  }
  const state = inspect("tri");
  assert.equal(state.history.length, 10);
  assert.equal(state.status, "done");
  run("resume", "tri");
  assert.deepEqual(inspect("tri"), state);
  assert.match(fail("run", "tri", "invoice"), /déjà utilisé/);
  assert.match(fail("inspect", "../tri"), /invalide/);
});

test("Une correction fausse ou refusée bloque la livraison et reste consultable", t => {
  const { run, inspect, fail, root } = lab(t);
  const original = join(cwd, "cases/quixbugs/quicksort.py");
  const manual = join(root, "manuel.py");
  writeFileSync(manual, readFileSync(original));
  run("run", "tri", "quicksort", "--candidate", manual, "--pause-after", "baseline");
  rmSync(manual);
  fail("resume", "tri");
  assert.equal(inspect("tri").history[1].result.manual, true);
  assert.equal(inspect("tri").next, "validate");
  const candidate = join(root, "autre.py");
  writeFileSync(candidate, "def quicksort(arr): return sorted(arr)\n");
  fail("resume", "tri", "--from", "implement", "--candidate", candidate);
  assert.equal(inspect("tri").next, "review");
  assert.equal(inspect("tri").history.at(-1).result.approved, false);
  writeFileSync(candidate, "def quicksort(values): return sorted(values)\n");
  fail("resume", "tri", "--from", "implement", "--candidate", candidate);
  assert.match(inspect("tri").history.at(-1).result.error, /Signature/);
  run("resume", "tri", "--from", "implement");
  const history = inspect("tri").history;
  assert.equal(history[2].result.ok, false);
  assert.equal(history[2].current, false);
  assert.match(history.at(-1).result.diff, /x <= pivot/);
  assert.match(fail("resume", "tri", "--candidate", original), /--from implement/);
  assert.match(readFileSync(original, "utf8"), /x < pivot/);
  run("resume", "tri", "--from", "validate", "--pause-after", "validate");
  assert.equal(inspect("tri").next, "review");
  assert.equal(inspect("tri").history.at(-2).current, false);
});

test("Les cinq exercices reproduisent un défaut puis passent le contrôle indépendant", t => {
  const { run, inspect } = lab(t);
  for (const [name, count] of Object.entries({ quicksort: 364, mergesort: 364, max_sublist_sum: 364, find_first_in_sorted: 1456, invoice: 808 })) {
    run("run", name, name);
    const state = inspect(name);
    assert.equal(state.model, null);
    assert.equal(state.history[0].result.report.ok, false);
    for (const index of [1, 3]) assert.equal(state.history[index].stats.cells, 1);
    assert.equal(state.history[4].result.tests, count);
    assert.equal(state.status, "done");
  }
  assert.equal(JSON.parse(run("list")).runs.length, 5);
});

test("Une reprise incertaine exige un choix explicite avant un nouvel appel réel", async t => {
  const { root, inspect, fail, crash } = lab(t);
  // L'étape baseline reste locale. La clé factice est retirée avant la reprise.
  const result = spawnSync(python, ["factory.py", "--root", root, "run", "tri", "quicksort", "--live",
    "openai/test", "--pause-after", "baseline"], { cwd, env: { ...env, OPENAI_API_KEY: "test-sans-reseau" } });
  assert.equal(result.status, 0);
  await crash("implement", true);
  assert.equal(inspect("tri").retry_unknown, true);
  assert.match(fail("resume", "tri"), /retry-unknown/);
  assert.match(fail("resume", "tri", "--from", "baseline"), /retry-unknown/);
  assert.match(fail("resume", "tri", "--retry-unknown"), /OPENAI_API_KEY/);
  // Simuler le code de sortie et le résultat JSON d’un rôle expiré, sans ouvrir de connexion.
  writeFileSync(join(root, "node"), `#!/bin/sh
echo '{"error":"délai dépassé"}'
exit 1
`, { mode: 0o700 });
  const expired = spawnSync(python, ["factory.py", "--root", root, "resume", "tri", "--retry-unknown"],
    { cwd, env: { PATH: root, OPENAI_API_KEY: "test-sans-reseau" } });
  assert.equal(expired.status, 1);
  assert.equal(inspect("tri").history.at(-1).result.error, "délai dépassé");
  assert.match(fail("resume", "tri"), /retry-unknown/);
});

test("Une écriture du rôle sans remise ne devient jamais un candidat validé", async t => {
  const { root, inspect, run } = lab(t);
  // Un faux rôle écrit le fichier puis attend la disparition de son parent avant de sortir.
  writeFileSync(join(root, "node"), `#!/bin/sh
echo 'inachevé' > target.py
echo ok > "${root}/pret"
parent=$PPID
i=0
while [ "$i" -lt 200 ] && kill -0 "$parent" 2>/dev/null; do /bin/sleep 0.02; i=$((i+1)); done
`, { mode: 0o700 });
  const marker = join(root, "pret");
  const child = spawn(python, ["factory.py", "--root", root, "run", "tri", "quicksort"],
    { cwd, env: { PATH: root } });
  const exit = once(child, "exit");
  try {
    for (let i = 0; i < 250 && !existsSync(marker); i++) await delay(20);
    assert.ok(existsSync(marker));
  } finally {
    child.kill("SIGKILL");
    await exit;
  }
  for (let i = 0; i < 50 && inspect("tri").active; i++) await delay(20);
  assert.equal(inspect("tri").status, "interrupted");
  run("resume", "tri");
  const history = inspect("tri").history;
  assert.equal(history[1].result.source, undefined);
  assert.equal(history[2].step, "implement");
  assert.match(history[2].result.source, /x <= pivot/);
  assert.equal(history.at(-1).result.tests, 364);
});
