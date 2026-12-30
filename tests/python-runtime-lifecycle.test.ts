import assert from "node:assert/strict";
import test from "node:test";
import { PythonRuntime } from "../src/python-runtime.ts";
import type { CellResult, RuntimeEvent } from "../src/python-runtime.ts";

// Real async cleanup, comparable to the vendor bash TERM/KILL confirmation
// path. No monkeypatch or simulated transport clock.
const code = `import asyncio
try:
    print('cleanup-ready')
    await asyncio.sleep(60)
finally:
    print('cleanup-entered')
    await asyncio.sleep(2.6)
    print('cleanup-finished')`;

for (const mode of ["interrupt", "close", "interrupt-close"] as const) {
  test(`cycle réel : ${mode} laisse le nettoyage asynchrone terminer avant la fermeture du protocole`, { timeout: 10_000 }, async () => {
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let cleaning!: () => void;
    const cleanupEntered = new Promise<void>(resolve => { cleaning = resolve; });
    const events: RuntimeEvent[] = [];
    const runtime = await PythonRuntime.start(event => {
      events.push(event);
      if (event.event === "stdout" && event.text === "cleanup-ready") started();
      if (event.event === "stdout" && event.text === "cleanup-entered") cleaning();
    });
    const abort = new AbortController();
    const execution: Promise<CellResult | Error> = runtime.execute(code, abort.signal).catch(error => error);
    try {
      await ready;
      if (mode === "interrupt") abort.abort();
      else if (mode === "interrupt-close") { abort.abort(); await cleanupEntered; await runtime.close(); }
      else await runtime.close();
      const result = await execution;
      assert.ok(!(result instanceof Error), result instanceof Error ? result.message : "");
      assert.equal(result.status, "error");
      assert.equal(result.error?.ename, "KeyboardInterrupt");
      assert.match(result.stdout, /cleanup-finished/);
      if (mode === "interrupt") {
        assert.equal(runtime.usable, true);
        assert.equal((await runtime.execute("6*7")).result, "42");
      } else {
        const done = events.filter(event => event.event === "done").map(event => event.id);
        assert.deepEqual(done, [result.id, "shutdown"]);
      }
    } finally { await runtime.close(); }
  });
}

test("cycle réel : une réponse puis une fin d'entrée reçues après la fermeture de la boucle n'écrivent aucune erreur", { timeout: 10_000 }, async () => {
  const events: RuntimeEvent[] = [];
  let closed!: () => void;
  const loopClosed = new Promise<void>(resolve => { closed = resolve; });
  const runtime = await PythonRuntime.start(event => {
    events.push(event);
    if (event.event === "stdout" && event.text === "loop-closed") closed();
  });
  const { process: child } = runtime;
  try {
    // Un fil ordinaire garde Python en vie après la boucle, jusqu'à ce que le fil de lecture ait vu la fin de l'entrée.
    const started = await runtime.execute(`import asyncio, threading, time
loop = asyncio.get_running_loop()
reader = next(thread for thread in threading.enumerate() if "_read_requests" in thread.name)
def outlive():
    while not loop.is_closed():
        time.sleep(0.005)
    print("loop-closed", end="")
    reader.join(5)
threading.Thread(target=outlive).start()`);
    assert.equal(started.status, "ok");
    child.stdin.write(JSON.stringify({ type: "shutdown", id: "shutdown" }) + "\n");
    await loopClosed;
    child.stdin.end(JSON.stringify({ type: "host_reply", id: "late", data: {} }) + "\n");
    await runtime.exited;
    assert.deepEqual([child.exitCode, child.signalCode], [0, null]);
    const stopped = events.findIndex(event => event.event === "done" && event.id === "shutdown");
    assert.ok(stopped >= 0);
    assert.deepEqual(events.slice(stopped + 1), [{ event: "stdout", id: null, text: "loop-closed" }]);
  } finally { await runtime.close(); }
});
