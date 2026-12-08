import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { PythonRuntime } from "../src/python-runtime.ts";
import { inspectPythonNames } from "../src/python-state.ts";

const boot = `import sys\nsys.path.insert(0, ${JSON.stringify(resolve("python"))})`;

test("snapshot de noms : vrai namespace, bornes, tri, aucun objet utilisateur inspecté ni modifié", async () => {
  const runtime = await PythonRuntime.start();
  try {
    assert.equal((await runtime.execute(`${boot}
class Trap:
    def __getattribute__(self, name): raise AssertionError('attribute accessed')
    def __repr__(self): raise AssertionError('repr called')
    def __len__(self): raise AssertionError('len called')
trap = Trap()
alias = trap
secret_value = 'VALUE-MUST-NEVER-APPEAR'
_hidden = 123
globals()['z'*10000] = trap
class Key(str):
    def startswith(self, *args): raise AssertionError('key method called')
    def __lt__(self, other): raise AssertionError('key comparison called')
globals()[Key('subclass-key')] = trap
globals()[123] = trap
for i in range(100): globals()['name_%03d' % i] = trap
del i
globals = 'shadowed'
print = 'shadowed'
`)).status, "ok");
    const snapshot = await inspectPythonNames(runtime);
    assert.ok(snapshot.names.includes("alias"));
    assert.ok(snapshot.names.includes("globals"));
    assert.ok(!snapshot.names.includes("_hidden"));
    assert.ok(!snapshot.names.includes("subclass-key"));
    assert.ok(snapshot.omitted > 0);
    assert.ok(snapshot.names.length <= 64);
    assert.ok(JSON.stringify(snapshot).length <= 4096);
    assert.deepEqual(snapshot.names, [...snapshot.names].sort());
    assert.ok(!JSON.stringify(snapshot).includes("VALUE-MUST-NEVER-APPEAR"));
    const verified = await runtime.execute("del globals, print\nassert trap is alias\nassert globals()['z'*10000] is trap\nassert secret_value == 'VALUE-MUST-NEVER-APPEAR'\nassert len([n for n in globals() if type(n) is str and n.startswith('name_')]) == 100\nprint('IDENTITY_OK')");
    assert.equal(verified.status, "ok", JSON.stringify(verified));
    assert.match(verified.stdout, /IDENTITY_OK/);
  } finally { await runtime.close(); }
});

test("snapshot de noms : runtimes isolés ; échec et annulation ne deviennent jamais une liste vide", async () => {
  const a = await PythonRuntime.start(), b = await PythonRuntime.start();
  try {
    await a.execute(`${boot}\nonly_a = object()`);
    await b.execute(`${boot}\nonly_b = object()`);
    assert.ok((await inspectPythonNames(a)).names.includes("only_a"));
    assert.ok(!(await inspectPythonNames(b)).names.includes("only_a"));
    assert.ok((await inspectPythonNames(b)).names.includes("only_b"));
    const abort = new AbortController(); abort.abort(new Error("REAL_ABORT"));
    const sequence = a.activeCellId;
    await assert.rejects(inspectPythonNames(a, abort.signal), /REAL_ABORT/);
    assert.equal(a.activeCellId, sequence);
    await a.close();
    await assert.rejects(inspectPythonNames(a), /indisponible/);
  } finally { await Promise.all([a.close(), b.close()]); }
});

test("snapshot de noms : limite texte avec noms Unicode complets, omission exacte et erreur réelle du helper", async () => {
  const runtime = await PythonRuntime.start();
  try {
    await runtime.execute(`${boot}\nfor i in range(50): globals()['a%02d_' % i + '🧭'*100] = object()\ndel i`);
    const snapshot = await inspectPythonNames(runtime);
    const expected = await runtime.execute("print(len([n for n in globals() if type(n) is str and not n.startswith('_')]))");
    assert.equal(snapshot.names.length + snapshot.omitted, Number(expected.stdout.trim()));
    assert.ok(snapshot.names.length < 50);
    assert.equal((await runtime.execute(`assert all(n in globals() for n in ${JSON.stringify(snapshot.names)})`)).status, "ok");
    assert.ok(snapshot.names.filter(name => name.startsWith('a')).every(name => name.endsWith('🧭'.repeat(100))));
    assert.ok(JSON.stringify(snapshot).length <= 4096);
    await runtime.execute("import harness_python_state\ndef fail(): raise RuntimeError('helper failed')\nharness_python_state.emit = fail");
    await assert.rejects(inspectPythonNames(runtime), /indisponible/);
    assert.equal((await runtime.execute("assert len([n for n in globals() if type(n) is str and n.startswith('a')]) == 50")).status, "ok");
  } finally { await runtime.close(); }
});

test("snapshot de noms : aucun execute imbriqué pendant une cellule ou un host_request détaché", async () => {
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const runtime = await PythonRuntime.start(undefined, async () => { entered(); await gate; return "ok"; });
  try {
    await runtime.execute(boot);
    const busy = runtime.execute("import asyncio\nawait asyncio.sleep(0.1)");
    await assert.rejects(inspectPythonNames(runtime), /occupé/);
    await busy;
    await runtime.execute("from rlm import host_request\nasync def detached():\n    await host_request('hold')\njob = asyncio.create_task(detached())");
    await waiting;
    assert.equal(runtime.activeCellId, undefined);
    await assert.rejects(inspectPythonNames(runtime), /occupé/);
    release();
    await runtime.execute("await job");
    assert.ok((await inspectPythonNames(runtime)).names.includes("job"));
  } finally { release(); await runtime.close(); }
});

test("snapshot de noms : annulation réelle pendant la cellule d'inspection, puis Python encore cohérent", { timeout: 10000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    await runtime.execute(`${boot}\nimport harness_python_state, time\nkeep = object()\nkeep_alias = keep\ndef stalled(): time.sleep(10)\nharness_python_state.emit = stalled`);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error("REAL_IN_FLIGHT_ABORT")), 100);
    try { await assert.rejects(inspectPythonNames(runtime, abort.signal), /REAL_IN_FLIGHT_ABORT/); }
    finally { clearTimeout(timer); }
    assert.equal(runtime.activeCellId, undefined);
    assert.equal((await runtime.execute("assert keep is keep_alias\nprint('STILL_ALIVE')")).stdout, "STILL_ALIVE\n");
  } finally { await runtime.close(); }
});
