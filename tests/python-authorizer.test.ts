import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { localKernelRoot } from "../src/infra/local-kernel.ts";
import { startAuthorizer } from "../src/infra/python-authorizer.ts";
import type { KernelAction } from "../src/ports/authorize.ts";

const agent = { agentId: "child:1", kind: "spawn", cwd: "/projet" } as const;
const file = (operation: string, path = "/projet/a"): KernelAction => ({ type: "filesystem", operation, path });
const http = { type: "http", method: "GET", origin: "https://exemple.test", pathname: "/doc" } as const;

// Un vrai __main__ comme celui du REPL, déjà terminé à la première décision.
function python(source: string) {
  const executable = join(localKernelRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const run = spawnSync(executable, ["-s", "-B", "-"], {
    cwd: join(localKernelRoot, "python"), env: {}, input: "from harness_authorize import encode\n" + source,
    encoding: "utf8", timeout: 5000,
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}

function start(source: string, signal = new AbortController().signal) {
  return startAuthorizer(python(source + "\nprint(encode(authorize))"), signal);
}

test("authorize : copie seulement les dépendances, les chemins invités et la règle du principal", async t => {
  const encoded = python(`
from pathlib import PurePosixPath
unused = (n for n in range(1))  # non sérialisable
operations = {'read', 'stat', 'list'}
def factory(prefix):
    def authorize(action):
        if action.type == 'http':
            return False
        if action.type == 'filesystem':
            assert type(action.path) is PurePosixPath and action.path.is_absolute()
            assert action.old_path is action.new_path is None
            if action.path.name.startswith(prefix):
                return False
            return action.operation in operations
        return False
    return authorize
print(encode(factory('.env')))
operations.clear()`);
  const evaluator = await startAuthorizer(encoded, t.signal);
  t.after(() => evaluator.close());
  const actions = [file("read", "/projet/é\n.txt"), file("stat"), file("list"), file("write"),
    file("read", "/projet/sous/.env.local"), http];
  assert.deepEqual(await Promise.all(actions.map(a => evaluator.authorize(agent, a))),
    [true, true, true, false, false, false]);
});

test("authorize : async def, métadonnées HTTP et renommage, correspondance des appels concurrents", async t => {
  const evaluator = await start(`
import asyncio
async def authorize(a):
    await asyncio.sleep(0)
    if a.type == 'http':
        return (a.method, a.origin, a.pathname) == ('GET', 'https://exemple.test', '/doc')
    return (a.operation == 'rename' and a.path is None and a.old_path.name == 'a'
            and a.new_path.as_posix() == '/projet/b')`, t.signal);
  t.after(() => evaluator.close());
  const rename = { type: "filesystem", operation: "rename", oldPath: "/projet/a", newPath: "/projet/b" } as const;
  const actions = Array.from({ length: 32 }, () => [http, { ...http, method: "POST" }, rename,
    { ...rename, newPath: "/projet/.env" }]).flat();
  assert.deepEqual(await Promise.all(actions.map(a => evaluator.authorize(agent, a))),
    actions.map((_, i) => i % 2 === 0));
});

test("authorize : isole l’environnement et les sorties ; refuse exceptions et valeurs autres que True", async t => {
  const key = "OCTAVE_AUTH_TEST_SECRET";
  const previous = process.env[key];
  process.env[key] = "secret";
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  const evaluator = await start(`
import os, sys
def authorize(a):
    print('1', flush=True)
    os.write(1, bytes([1, 1, 1]))
    print('secret', file=sys.stderr)
    if a.operation == 'exception':
        raise SystemExit('secret')
    if a.operation == 'ok':
        return 'OCTAVE_AUTH_TEST_SECRET' not in os.environ and sys.stdin.read() == ''
    return {'integer': 1, 'string': 'yes', 'list': [1]}.get(a.operation)`, t.signal);
  t.after(() => evaluator.close());
  for (const op of ["exception", "integer", "string", "list", "missing", "ok"])
    assert.equal(await evaluator.authorize(agent, file(op)), op === "ok");
});

test("authorize : erreurs de copie et de lancement sans valeur privée", async t => {
  const messages = python(`
class Unsafe:
    def __reduce__(self):
        raise RuntimeError('secret')
private = Unsafe()
for callback in ['secret', lambda a: private, lambda a: open_file]:
    with open('harness_authorize.py') as open_file:
        try:
            encode(callback)
        except TypeError as error:
            import traceback
            assert 'secret' not in traceback.format_exc()
            print(error)`);
  assert.equal(messages.split("\n").length, 3);
  assert.match(messages, /fonction/);
  assert.match(messages, /copier/);
  for (const invalid of ["secret", "secret\n1", Buffer.from("secret").toString("base64")])
    await assert.rejects(startAuthorizer(invalid, t.signal), { message: "Impossible de démarrer l’évaluateur authorize." });
});

const blocking = `
import time
def authorize(a):
    if a.operation == 'wait':
        time.sleep(60)
    return True`;

test("authorize : le délai interrompt un blocage et refuse également la file et les appels suivants",
  { timeout: 10_000 }, async t => {
    const evaluator = await start(blocking, t.signal);
    t.after(() => evaluator.close());
    assert.deepEqual(await Promise.all(["wait", "read"].map(op => evaluator.authorize(agent, file(op)))), [false, false]);
    assert.equal(await evaluator.authorize(agent, http), false);
  });

test("authorize : annulation avant et pendant une décision", { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const evaluator = await start(blocking, controller.signal);
  const pending = evaluator.authorize(agent, file("wait"));
  await delay(20);
  controller.abort(new Error("secret"));
  assert.equal(await pending, false);
  await evaluator.close();
  await assert.rejects(startAuthorizer("secret", controller.signal), { message: "Impossible de démarrer l’évaluateur authorize." });
});

test("authorize : close interrompt les décisions en cours et reste idempotent", { timeout: 5000 }, async t => {
  const evaluator = await start(blocking, t.signal);
  const pending = ["wait", "read"].map(op => evaluator.authorize(agent, file(op)));
  await Promise.all([evaluator.close(), evaluator.close()]);
  assert.deepEqual(await Promise.all(pending), [false, false]);
  assert.equal(await evaluator.authorize(agent, http), false);
});

test("authorize : disparition du processus pendant une décision", async t => {
  const evaluator = await start("import os\ndef authorize(a): os._exit(1)", t.signal);
  t.after(() => evaluator.close());
  assert.equal(await evaluator.authorize(agent, http), false);
  assert.equal(await evaluator.authorize(agent, file("read")), false);
});
