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
    const clipped = await runtime.execute(`p = await host_request('repl.read', dict(cell='${full.id}', channel='stdout', offset=32000, limit=1000))\nassert p['captureTruncated'] and p['totalChars'] == 32768 and p['next'] is None and p['text'].endswith('x\\n')`);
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

test("interrompre une attente hôte rend KeyboardInterrupt, même entourée d'un except Exception, et garde les variables", { timeout: 15_000 }, async () => {
  let waiting!: () => void;
  const runtime = await PythonRuntime.start(undefined, (_data, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    waiting();
  }));
  try {
    await runtime.execute("import asyncio\nfrom harness_wait import wait_request\nkept = 41");
    for (const code of ["await wait_request('task.wait', {})",
      "try:\n    await wait_request('task.wait', {})\nexcept Exception:\n    pass\nawait asyncio.sleep(60)"]) {
      const controller = new AbortController();
      const suspended = new Promise<void>(resolve => { waiting = resolve; });
      const execution = runtime.execute(code, controller.signal);
      await suspended;
      controller.abort();
      const interrupted = await execution;
      assert.equal(interrupted.error?.ename, "KeyboardInterrupt", JSON.stringify(interrupted.error));
      assert.equal((await runtime.execute("kept + 1")).result, "42");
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

test("SystemExit dans une cellule, une tâche ou un fil est une erreur de cellule : le noyau et ses variables restent", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    await runtime.execute("import asyncio, sys\nkept = 41\nasync def leave(): sys.exit(3)");
    for (const [code, evalue] of [["print('avant')\nsys.exit('arrêt voulu')", "arrêt voulu"], ["print('avant')\nexit()", "None"],
      ["print('avant')\nawait asyncio.create_task(leave())", "3"], ["print('avant')\nawait asyncio.to_thread(sys.exit, 4)", "4"]]) {
      const left = await runtime.execute(code!);
      assert.deepEqual([left.status, left.error?.ename, left.error?.evalue, left.stdout], ["error", "SystemExit", evalue, "avant\n"]);
      assert.equal((await runtime.execute("kept + 1")).result, "42");
    }
    // Personne n'attend cette tâche : la cellule qui l'a lancée continue.
    assert.equal((await runtime.execute("task = asyncio.create_task(leave())\nawait asyncio.wait([task])\nkept + 1")).result, "42");
  } finally { await runtime.close(); }
  assert.equal(runtime.process.exitCode, 0);
  assertGone(runtime);
});

test("un crash rejette l'exécution en cours et se nettoie", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    await assert.rejects(runtime.execute("import os\nos._exit(9)"), /Python exited \(code=9/);
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("un noyau mort est constaté même si un enfant os.fork() garde ses tubes ouverts, sans perdre la sortie reçue", { timeout: 20_000, skip: process.platform === "win32" }, async t => {
  let received = 0;
  const runtime = await PythonRuntime.start(event => { if (event.event === "stdout" && event.id === "cell-2") received += event.text.length; });
  const forked = await runtime.execute("import os, signal, time\npid = os.fork()\nif pid == 0:\n    time.sleep(60)\n    os._exit(0)\npid");
  const child = Number(forked.result);
  t.after(() => process.kill(child, "SIGKILL"));
  await assert.rejects(runtime.execute("print('x' * 5_000_000, end='')\nos.kill(os.getpid(), signal.SIGKILL)"), /Python exited \(code=null, signal=SIGKILL\)/);
  assert.equal(received, 5_000_000);
  await runtime.close();
  assertGone(runtime);
  assert.doesNotThrow(() => process.kill(child, 0), "la fermeture n'a pas attendu l'enfant");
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
    assert.equal(output.stdout.length, MAX_CELL_CHARS);
    assert.equal(output.stderr.length, MAX_CELL_CHARS);
    assert.equal(output.result, "'finished'");
    assert.equal((await runtime.execute("'next cell'")).result, "'next cell'");
  } finally { await runtime.close(); }
  assertGone(runtime);
});

test("une cellule bavarde qui échoue garde le nom, le message et la trace de l'erreur", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const cell = await runtime.execute("import sys\nfor i in range(6000):\n    print(f'ligne {i:05d}')\n    print(f'alerte {i:05d}', file=sys.stderr)\nraise ValueError('LA CAUSE EST ICI')");
    assert.equal(cell.errorType, "ValueError");
    assert.equal(cell.error?.ename, "ValueError");
    assert.equal(cell.error?.evalue, "LA CAUSE EST ICI");
    assert.match(cell.error!.traceback.join(""), /raise ValueError[\s\S]*ValueError: LA CAUSE EST ICI\n$/);
    assert.deepEqual(Object.keys(cell.lost!), ["stdout", "stderr"]);
    // Chaque flux garde son début et sa fin, quel que soit l'autre.
    for (const [text, word] of [[cell.stdout, "ligne"], [cell.stderr, "alerte"]] as const) {
      assert.ok(text.startsWith(`${word} 00000\n`));
      assert.ok(text.endsWith(`${word} 05999\n`));
      assert.ok(text.length <= MAX_CELL_CHARS);
    }
  } finally { await runtime.close(); }
});

test("capture : intacte à la limite, début et fin gardés avec le compte exact au-delà", { timeout: 10_000 }, async () => {
  const ends: any[] = [];
  const runtime = await PythonRuntime.start(undefined, undefined, undefined, event => { if (event.type === "cell_end") ends.push(event); });
  try {
    const print = (size: number) => runtime.execute(`import sys\n_ = sys.stdout.write('DEBUT' + 'x' * ${size - 8} + 'FIN')`);
    const exact = await print(MAX_CELL_CHARS);
    assert.equal(exact.truncated, false);
    assert.equal(exact.stdout, "DEBUT" + "x".repeat(MAX_CELL_CHARS - 8) + "FIN");
    assert.deepEqual(ends.at(-1).lengths.stdout, { received: MAX_CELL_CHARS, retained: MAX_CELL_CHARS, omitted: 0, truncated: false });
    // Au-delà de 4 fois la limite, le tampon a aussi été réduit en cours de route.
    for (const size of [MAX_CELL_CHARS + 1, 4 * MAX_CELL_CHARS + 1, 1_000_000]) {
      const over = await print(size);
      assert.equal(over.truncated, true);
      // La marque réserve la place du plus grand compte possible.
      assert.ok(over.stdout.length <= MAX_CELL_CHARS && over.stdout.length >= MAX_CELL_CHARS - 5);
      const parts = over.stdout.match(/^(DEBUTx+)\n\[\.\.\. (\d+) UTF-16 code units lost: capture limit \.\.\.\]\n(x+FIN)$/);
      assert.ok(parts, over.stdout.slice(16_300, 16_500));
      assert.equal(parts[1]!.length + Number(parts[2]) + parts[3]!.length, size);
      assert.deepEqual(ends.at(-1).lengths.stdout, { received: size, retained: size - Number(parts[2]), omitted: Number(parts[2]), truncated: true });
    }
  } finally { await runtime.close(); }
});

test("capture : beaucoup de petites écritures restent bornées et gardent les deux bouts", { timeout: 20_000 }, async () => {
  // La mémoire se mesure pendant la cellule : la capture rendue est bornée de toute façon.
  let largest = 0;
  const runtime: PythonRuntime = await PythonRuntime.start(event => {
    if (event.event === "stdout") largest = Math.max(largest, (runtime as any).cells.get(event.id).captured.stdout.text.length);
  });
  try {
    const cell = await runtime.execute("import sys\nfor i in range(100_000):\n    sys.stdout.write(f'{i:06d};')\n    sys.stdout.flush()");
    assert.ok(largest > MAX_CELL_CHARS && largest <= 4 * MAX_CELL_CHARS, String(largest));
    assert.equal(cell.status, "ok");
    assert.ok(cell.stdout.length <= MAX_CELL_CHARS);
    assert.ok(cell.stdout.startsWith("000000;000001;"));
    assert.ok(cell.stdout.endsWith("099998;099999;"));
  } finally { await runtime.close(); }
});

test("capture : une trace énorme garde l'erreur finale, un emoji coupé disparaît en entier", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const chain = await runtime.execute(`error = None
for i in range(400):
    try:
        raise ValueError(f'maillon {i} ' + 'z' * 200) from error
    except ValueError as caught:
        error = caught
raise RuntimeError('CAUSE FINALE') from error`);
    const traceback = chain.error!.traceback.join("");
    assert.equal(chain.truncated, true);
    assert.ok(traceback.length <= MAX_CELL_CHARS);
    assert.match(traceback, /maillon 0 /);
    assert.match(traceback, /RuntimeError: CAUSE FINALE\s*$/);
    assert.equal(chain.error!.evalue, "CAUSE FINALE");
    // Les deux parités placent la coupe au milieu d'une paire, au début comme à la fin.
    for (const [before, after] of [["", ""], ["a", ""], ["", "a"], ["a", "a"]]) {
      const cell = await runtime.execute(`import sys\n_ = sys.stdout.write('${before}' + '😀' * 40_000 + '${after}')`);
      assert.doesNotMatch(cell.stdout, /\p{Surrogate}/u);
      assert.ok(cell.stdout.length <= MAX_CELL_CHARS && cell.stdout.length >= MAX_CELL_CHARS - 2);
      assert.ok(cell.stdout.startsWith(before + "😀") && cell.stdout.endsWith("😀" + after));
    }
  } finally { await runtime.close(); }
});

test("repl.read pagine une capture tronquée sans trou : début, marque, fin", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const cell = await runtime.execute("print('DEBUT' + 'x' * 100_000 + 'FIN')\nraise ValueError('CAUSE')");
    const read = await runtime.execute(`from rlm import host_request
async def lire(channel, limit, coupe):
    pieces, offset = [], 0
    while offset is not None:
        page = await host_request('repl.read', dict(cell='${cell.id}', channel=channel, offset=offset, limit=limit))
        assert page['captureTruncated'] == coupe and page['offset'] == offset and page['totalChars'] <= 32768
        pieces.append(page['text'])
        offset = page['next']
    text = ''.join(pieces)
    assert len(text) == page['totalChars']
    return text
text = await lire('stdout', 1000, True)
assert text == await lire('stdout', 32768, True)
assert text.startswith('DEBUTx') and text.endswith('xFIN\\n') and text.count('lost: capture limit') == 1
assert await lire('error.evalue', 1000, False) == 'CAUSE'
assert 'CAUSE' in await lire('error.traceback', 1000, False)`);
    assert.equal(read.status, "ok", read.error?.traceback.join(""));
  } finally { await runtime.close(); }
});

test("un historique enregistré sans le détail des pertes reste relisible et annonce sa troncature", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    runtime.adoptHistory({ sequence: 1, outputs: [["cell-1", { id: "cell-1", status: "ok", stdout: "ancien", stderr: "", result: "", truncated: true }]] });
    const read = await runtime.execute("from rlm import host_request\np = await host_request('repl.read', dict(cell='cell-1', channel='stdout', offset=0, limit=100))\nassert p['text'] == 'ancien' and p['captureTruncated']");
    assert.equal(read.status, "ok", read.error?.evalue);
  } finally { await runtime.close(); }
});
