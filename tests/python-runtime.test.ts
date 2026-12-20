import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_CELL_CHARS, OUTPUT_HISTORY_CELLS, PythonRuntime } from "../src/python-runtime.ts";
import type { RuntimeEvent } from "../src/python-runtime.ts";

function assertGone(runtime: PythonRuntime): void {
  assert.notEqual(runtime.process.exitCode ?? runtime.process.signalCode, null);
  if (runtime.process.pid) {
    assert.throws(() => process.kill(runtime.process.pid!, 0), { code: "ESRCH" });
  }
}

test("Python réel : namespace, stdout/stderr, retour, erreur puis reprise et fermeture", { timeout: 10_000 }, async () => {
  const events: RuntimeEvent[] = [];
  const runtime = await PythonRuntime.start(event => events.push(event));
  try {
    assert.equal(events[0]?.event, "ready");
    const first = await runtime.execute("rows = [12, 18, 12]\ndef total(values):\n    return sum(values)\nprint('rapport chargé')");
    assert.equal(first.status, "ok");
    assert.equal(first.stdout, "rapport chargé\n");
    const second = await runtime.execute("import sys\nprint('contrôle', file=sys.stderr)\ntotal(rows)");
    assert.equal(second.result, "42");
    assert.equal(second.stderr, "contrôle\n");
    const failed = await runtime.execute("raise ValueError('rapport invalide')");
    assert.equal(failed.status, "error");
    assert.equal(failed.error?.ename, "ValueError");
    assert.match(failed.error!.traceback.join(""), /raise ValueError/);
    assert.equal((await runtime.execute("total(rows)")).result, "42");
    assert.equal(events.filter(e => e.event === "done").length, 4);
    for (const cell of [first, second, failed]) {
      assert.equal(events.filter(e => e.event === "done" && e.id === cell.id).length, 1);
    }
  } finally {
    await runtime.close();
    await runtime.close();
  }
  assertGone(runtime);
  assert.ok(events.some(e => e.event === "done" && e.id === "shutdown"));
});

test('relecture host de stdout/stderr/repr/erreurs après cellules suivantes, sans deuxième execute', async () => {
  const runtime = await PythonRuntime.start();
  try {
    const output = await runtime.execute("import sys\nprint('a'*6000 + 'STDOUT_TAIL')\nprint('b'*6000+'STDERR_TAIL',file=sys.stderr)\n'c'*6000+'REPR_TAIL'");
    const failed = await runtime.execute("raise ValueError('d'*6000+'ERROR_TAIL')");
    await runtime.execute("n = 42");
    // The host_request is serviced while this execute is pending, with no nested execution.
    const read = await runtime.execute(`from rlm import host_request
for cell, channel, marker in [('${output.id}', 'stdout', 'STDOUT_TAIL'), ('${output.id}', 'stderr', 'STDERR_TAIL'), ('${output.id}', 'result', 'REPR_TAIL'), ('${failed.id}', 'error.evalue', 'ERROR_TAIL'), ('${failed.id}', 'error.traceback', 'ERROR_TAIL')]:
    pieces, offset = [], 0
    while True:
        page = await host_request('repl.read', dict(cell=cell, channel=channel, offset=offset, limit=1000))
        assert page['upstreamOmitted'] == 'unknown' and not page['captureTruncated']
        assert len(page['text']) <= 1000
        pieces.append(page['text'])
        if page['next'] is None: break
        offset = page['next']
    assert marker in ''.join(pieces)
assert n == 42
print('recovered')`);
    assert.equal(read.status, 'ok', read.error?.evalue);
    assert.match(read.stdout, /recovered/);
    const invalid = await runtime.execute(`await host_request('repl.read', dict(cell='${output.id}', channel='stdout', offset=0, limit=32769))`);
    assert.equal(invalid.status, 'error');
    const full = await runtime.execute("print('x'*60000)");
    const clipped = await runtime.execute(`p = await host_request('repl.read', dict(cell='${full.id}', channel='stdout', offset=32000, limit=1000))\nassert p['captureTruncated'] and p['totalChars'] == 32768 and p['next'] is None`);
    assert.equal(clipped.status, 'ok', clipped.error?.evalue);
  } finally { await runtime.close(); }
});

test('relecture isolée et expiration explicite des 64 captures, variables Python préservées', async () => {
  const first = await PythonRuntime.start();
  const other = await PythonRuntime.start();
  try {
    const old = await first.execute("saved = 'durable'\nprint('first-only')");
    await other.execute("print('other-only')");
    const local = await other.execute(`from rlm import host_request\np = await host_request('repl.read', dict(cell='${old.id}', channel='stdout', offset=0, limit=100))\nassert p['text'] == 'other-only\\n'`);
    assert.equal(local.status, 'ok', local.error?.evalue);
    for (let i = 0; i < OUTPUT_HISTORY_CELLS; i++) await first.execute('pass');
    const expired = await first.execute(`from rlm import host_request\nawait host_request('repl.read', dict(cell='${old.id}', channel='stdout', offset=0, limit=100))`);
    assert.match(expired.error?.evalue ?? '', /unknown or expired/);
    assert.equal((await first.execute('saved')).result, "'durable'");
  } finally { await first.close(); await other.close(); }
});

test("le kernel charge le paquet rlm depuis python/rlm du dépôt", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const expected = realpathSync(fileURLToPath(new URL("../python/rlm", import.meta.url)));
    const located = await runtime.execute("import os, rlm\nprint(os.path.realpath(os.path.dirname(rlm.__file__)))");
    assert.equal(located.status, "ok");
    assert.equal(located.stdout, expected + "\n");
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("le kernel ne charge ni factory ni harness du runtime upstream", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const cell = await runtime.execute(`import importlib, sys, rlm
assert 'rlm.factory' not in sys.modules and 'rlm.harness' not in sys.modules, sorted(n for n in sys.modules if n.startswith('rlm.'))
for name in ('rlm.factory', 'rlm.harness', 'rlm.mcp', 'rlm.mcp_base'):
    try:
        importlib.import_module(name)
    except ModuleNotFoundError:
        pass
    else:
        raise AssertionError(name + ' importable')
for name in ('factory', 'harness', 'get_harness_state'):
    assert not hasattr(rlm, name) and not hasattr(rlm.rlm, name), name`);
    assert.equal(cell.status, "ok", cell.error?.evalue);
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("chaque nom exporté par rlm se résout dans le kernel", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const cell = await runtime.execute("import rlm\nmissing = []\nfor name in rlm.__all__:\n    try:\n        getattr(rlm, name)\n    except Exception as error:\n        missing.append(f'{name}: {type(error).__name__}')\nassert not missing, missing");
    assert.equal(cell.status, "ok", cell.error?.evalue);
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("host_request reçoit une erreur explicite et ne bloque pas la session", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const failed = await runtime.execute("import rlm\nawait rlm.host_request('rlm.run', {'prompt': 'test'})");
    assert.equal(failed.status, "error");
    assert.match(failed.error!.evalue, /Unsupported host_request/);
    assert.equal((await runtime.execute("6 * 7")).result, "42");
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("annulation ciblée pendant await et boucle synchrone, puis cellule valide", { timeout: 10_000 }, async () => {
  let started: (() => void) | undefined;
  const runtime = await PythonRuntime.start(event => {
    if (event.event === "stdout" && event.text === "started") started?.();
  });
  try {
    for (const code of ["import asyncio\nprint('started')\nawait asyncio.sleep(60)", "print('started')\nwhile True:\n    pass"]) {
      const controller = new AbortController();
      const running = new Promise<void>(resolve => { started = resolve; });
      const execution = runtime.execute(code, controller.signal);
      await running;
      await assert.rejects(runtime.execute("0"), /already running/);
      controller.abort();
      const interrupted = await execution;
      assert.equal(interrupted.status, "error");
      assert.equal(interrupted.error?.ename, "KeyboardInterrupt");
      assert.equal((await runtime.execute("6 * 7")).result, "42");
    }
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("fermer une cellule active interrompt et nettoie le processus", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  const execution = runtime.execute("while True:\n    pass");
  await runtime.close();
  assert.equal((await execution).status, "error");
  assertGone(runtime);
  await assert.rejects(runtime.execute("0"), /shutting down/);
});

test("un crash rejette l'exécution en cours et se nettoie", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    await assert.rejects(runtime.execute("import os\nos._exit(9)"), /Python exited \(code=9/);
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("sorties fd sans propriétaire séparées et repr tronqué annoncé par le runtime upstream", { timeout: 10_000 }, async () => {
  const events: RuntimeEvent[] = [];
  const runtime = await PythonRuntime.start(event => events.push(event));
  try {
    const output = await runtime.execute("import os\nos.write(1, b'raw output\\n')\n'x' * 1_100_000");
    assert.equal(output.status, "ok");
    assert.equal(output.truncated, true);
    assert.equal(output.result.length, MAX_CELL_CHARS);
    const raw = events.findIndex(e => e.event === "stdout" && e.id === null && e.text.includes("raw output"));
    const done = events.findIndex(e => e.event === "done" && e.id === output.id);
    assert.ok(raw >= 0 && raw < done);
    assert.equal(output.stdout, "");
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("une sortie volumineuse est bornée, drainée jusqu'à done, puis la session reprend", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const output = await runtime.execute("import sys\nprint('x' * 200_000)\nprint('y' * 200_000, file=sys.stderr)\n'finished'");
    assert.equal(output.status, "ok");
    assert.equal(output.truncated, true);
    assert.equal(output.stdout.length + output.stderr.length + output.result.length, MAX_CELL_CHARS);
    assert.equal((await runtime.execute("'next cell'")).result, "'next cell'");
  } finally { await runtime.close(); }
  assertGone(runtime);
});
