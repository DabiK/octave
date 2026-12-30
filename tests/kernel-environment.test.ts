import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setImmediate as immediate, setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage, Model, Api } from "@earendil-works/pi-ai";
import { PythonRuntime } from "../src/python-runtime.ts";
import type { RuntimeEvent } from "../src/python-runtime.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { createModelAccess } from "../src/models.ts";
import { kernelEnvironment } from "../src/kernel-environment.ts";

const boot = `import sys\nsys.path.insert(0, ${JSON.stringify(resolve("python"))})\nfrom harness_shell import bash, environment`;
const posix = { skip: process.platform === "win32", timeout: 15_000 };

async function until(check: () => Promise<boolean> | boolean) {
  const end = Date.now() + 5000;
  while (!await check()) {
    assert.ok(Date.now() < end, "condition attendue avant 5 s");
    await delay(20);
  }
}
function gone(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; throw error; }
}

test("environnement réel : HOME privé, cwd, tmp/cache et secrets absents jusque dans le sous-processus", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-env-test-"));
  const home = join(directory, "private home"), cwd = join(directory, "target project");
  await mkdir(cwd);
  const changes = { HOME: home, HARNESS_TEST_SECRET: "not-a-real-credential", HARNESS_TEST_ARBITRARY: "must-not-inherit",
    PYTHONPATH: "/must-not-inherit", XDG_CONFIG_HOME: "/must-not-inherit", HARNESS_NETWORK_MODE: "disabled" };
  const original = Object.fromEntries(Object.keys(changes).map(key => [key, process.env[key]]));
  let runtime: PythonRuntime | undefined, scratch = "";
  try {
    Object.assign(process.env, changes);
    runtime = await PythonRuntime.start(undefined, undefined, cwd);
    const result = await runtime.execute(`${boot}
import os, json, pathlib, subprocess, tempfile
assert os.environ['HOME'] == ${JSON.stringify(home)}
assert os.getcwd() == os.path.realpath(${JSON.stringify(cwd)})
assert os.path.expanduser('~') == os.environ['HOME']
for key in ('HARNESS_TEST_SECRET', 'HARNESS_TEST_ARBITRARY', 'OPENAI_API_KEY', 'OPENCODE_GO_API_KEY', 'NODE_OPTIONS', 'OCTAVE_SESSION_ID'):
    assert key not in os.environ
assert os.environ['PYTHONPATH'] != '/must-not-inherit'
info = environment()
assert info['network'] == dict(configured='disabled', verified=False)
assert info['kernel']['python'] == sys.executable
assert 'python' in info['commands']
for path in info['paths'].values():
    assert pathlib.Path(path).is_dir() and pathlib.Path(path).is_relative_to(os.environ['HOME'])
    (pathlib.Path(path) / 'write-check').write_text('ok')
(pathlib.Path(os.environ['HOME']) / 'home-write-check').write_text('ok')
child = json.loads(subprocess.check_output([sys.executable, '-c', 'import os,json; print(json.dumps(dict(home=os.environ["HOME"], cwd=os.getcwd(), tmp=os.environ["TMPDIR"], secret=os.environ.get("HARNESS_TEST_SECRET"))))'], text=True))
assert child == dict(home=os.environ['HOME'], cwd=os.getcwd(), tmp=os.environ['TMPDIR'], secret=None)
if os.name == 'posix':
    shell_home = await bash('printf "%s" "$HOME"')
    assert shell_home.exit_code == 0 and shell_home.output == os.environ['HOME']
print(os.environ['TMPDIR'])`);
    assert.equal(result.status, "ok", JSON.stringify(result.error));
    scratch = dirname(result.stdout.trim());
    assert.ok(existsSync(scratch));
  } finally {
    for (const [key, value] of Object.entries(original)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await runtime?.close();
    assert.ok(!scratch || !existsSync(scratch));
    assert.ok(existsSync(home), "ne pas effacer le HOME fourni");
    await rm(directory, { recursive: true, force: true });
  }
});

test("HOME invalide échoue avant le lancement ; un cwd absent ne laisse pas de scratch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-env-invalid-"));
  const original = process.env.HOME;
  try {
    process.env.HOME = "relative-home";
    await assert.rejects(PythonRuntime.start(), /HOME must be an absolute path/);
    const file = join(directory, "file");
    await writeFile(file, "not a directory");
    process.env.HOME = file;
    await assert.rejects(PythonRuntime.start(), /EEXIST|ENOTDIR/);
    process.env.HOME = directory;
    await assert.rejects(PythonRuntime.start(undefined, undefined, join(directory, "missing-cwd")), /ENOENT/);
    assert.deepEqual((await readdir(directory)).sort(), [".octave", "file"]);
    assert.deepEqual(await readdir(join(directory, ".octave/runtime")), []);
  } finally {
    if (original === undefined) delete process.env.HOME; else process.env.HOME = original;
    await rm(directory, { recursive: true, force: true });
  }
});

/** Les deux PID écrits par la commande. Le shell crée le fichier avant de le remplir : un fichier vide donnerait le PID 0. */
async function readPids(path: string): Promise<number[]> {
  let pids: number[] = [];
  await until(async () => {
    pids = (await readFile(path, "utf8").catch(() => "")).split(/\s+/).filter(Boolean).map(Number);
    return pids.length === 2;
  });
  return pids;
}

/** Un Octave réel dans son propre processus : son Python est prêt et il attend. Rend ses dossiers jetables. */
async function octaveHost(home: string) {
  const code = `import { PythonRuntime } from ${JSON.stringify(resolve("src/python-runtime.ts"))};
const runtime = await PythonRuntime.start();
const cell = await runtime.execute("import os, json\\nprint(json.dumps([os.getpid(), os.environ['TMPDIR'], os.environ['OCTAVE_PLAYWRIGHT_HOME']]))");
console.log(cell.stdout.trim());
process.stdin.on("end", async () => { await runtime.close(); process.exit(); }).resume();`;
  const host = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  const [line] = await once(host.stdout, "data");
  const [python, tmp, playwright] = JSON.parse(String(line)) as [number, string, string];
  return { host, python, directories: [dirname(tmp), dirname(playwright)] };
}

test("hôte tué par SIGKILL : le lancement suivant efface ses dossiers, jamais ceux d'un hôte vivant", posix, async t => {
  // Un HOME long force aussi le dossier court du socket Playwright dans /tmp.
  const home = await mkdtemp(join(tmpdir(), "harness-dossiers-orphelins-"));
  const [killed, alive] = await Promise.all([octaveHost(home), octaveHost(home)]);
  t.after(async () => { killed.host.kill("SIGKILL"); alive.host.kill("SIGKILL"); await rm(home, { recursive: true, force: true }); });
  assert.equal(new Set([...killed.directories, ...alive.directories]).size, 4);
  // Sans propriétaire lisible dans son nom, un dossier n'est jamais effacé : anciens dossiers, fichiers de l'utilisateur.
  const unknown = [join(home, ".harness-runtime-abc123"), join(home, ".octave/runtime/abc123")];
  for (const path of unknown) mkdirSync(path, { recursive: true });

  killed.host.kill("SIGKILL");
  await once(killed.host, "exit");
  await until(() => gone(killed.python));
  // Seulement sous ce HOME : un autre test qui démarre un Python a pu déjà nettoyer /tmp.
  assert.ok(existsSync(killed.directories[0]!), "un hôte tué par SIGKILL ne nettoie rien");

  const next = await octaveHost(home);
  t.after(() => { next.host.kill("SIGKILL"); });
  assert.deepEqual(killed.directories.filter(existsSync), []);
  assert.ok([...alive.directories, ...next.directories, ...unknown].every(existsSync));

  for (const { host } of [alive, next]) { host.stdin.end(); await once(host, "exit"); }
  assert.deepEqual([...alive.directories, ...next.directories].filter(existsSync), []);
});

for (const end of ["SIGHUP au groupe du terminal", "SIGQUIT au groupe du terminal", "process.exit", "exception non rattrapée"]) {
  test(`hôte disparu sans fermer (${end}) : son Python et ses commandes disparaissent aussi`, posix, async t => {
    const home = await mkdtemp(join(tmpdir(), "harness-hote-disparu-"));
    const code = `import { PythonRuntime } from ${JSON.stringify(resolve("src/python-runtime.ts"))};
const runtime = await PythonRuntime.start();
const cell = await runtime.execute("import os, subprocess\\nfrom harness_process import process\\njob = await process.start('sleep 60')\\nchild = subprocess.Popen(['sleep', '60'])\\nready, told = os.pipe()\\nforked = os.fork()\\nif not forked:\\n    os.write(told, b'1')\\n    import time; time.sleep(60); os._exit(0)\\nos.read(ready, 1)\\nprint(os.getpid(), job.pid, child.pid, forked)");
console.log(cell.stdout);
process.stdin.once("data", () => { if (${end === "process.exit"}) process.exit(); throw new Error("panne voulue"); });`;
    // Comme un shell : Octave a son propre groupe, que le terminal signale en entier.
    const host = spawn(process.execPath, ["--input-type=module", "-e", code], { detached: true, env: { ...process.env, HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
    const [line] = await once(host.stdout, "data");
    const [python, command, child, forked] = String(line).trim().split(" ").map(Number) as [number, number, number, number];
    t.after(async () => {
      for (const pid of [host.pid!, python, -command, child, forked]) try { process.kill(pid, "SIGKILL"); } catch { /* Déjà fini. */ }
      await rm(home, { recursive: true, force: true });
    });
    if (end.startsWith("SIG")) process.kill(-host.pid!, end.split(" ")[0] as NodeJS.Signals);
    else host.stdin.write("fin");
    await once(host, "exit");
    // Un programme lancé sans bash() ne répond qu'au signal du terminal, qu'il reçoit comme avant.
    await until(() => gone(python) && gone(command) && (!end.startsWith("SIG") || gone(child) && gone(forked)));
  });
}

test("PID réutilisé : un dossier dont le numéro est vivant reste, puis part avec ce processus", posix, async t => {
  const home = await mkdtemp(join(tmpdir(), "harness-pid-reutilise-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  // Un processus quelconque a repris le numéro d'un Octave mort.
  const stranger = spawn("sleep", ["30"]);
  t.after(() => { stranger.kill("SIGKILL"); });
  const stale = join(home, `.octave/runtime/${stranger.pid}-abcdef`);
  mkdirSync(stale, { recursive: true });
  await writeFile(join(stale, ".octave-runtime"), "");
  const unrelated = join(home, `.octave/runtime/${stranger.pid}-ghijkl`);
  mkdirSync(unrelated);
  const start = () => kernelEnvironment("/python", "/bin", { HOME: home }).dispose();
  await start();
  assert.ok(existsSync(stale));
  stranger.kill("SIGKILL");
  await once(stranger, "exit");
  await start();
  assert.equal(existsSync(stale), false);
  assert.ok(existsSync(unrelated));
});

test("fermeture : effacer un gros cache laisse tourner le moteur, et le marqueur part en dernier", posix, async t => {
  const home = await mkdtemp(join(tmpdir(), "harness-gros-cache-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { env, dispose } = kernelEnvironment("/python", "/bin", { HOME: home });
  const directory = dirname(env.TMPDIR!);
  await Promise.all(Array.from({ length: 500 }, (_, i) => writeFile(join(env.XDG_CACHE_HOME!, String(i)), "")));
  const seen: string[][] = [];
  const disposed = dispose().then(() => { assert.ok(!existsSync(directory), "rendu avant la fin de l'effacement"); });
  const left = () => { try { return readdirSync(directory); } catch { return undefined; } };
  for (let names = left(); names; names = left()) { seen.push(names); await immediate(); }
  await disposed;
  assert.ok(seen.length > 1, "le moteur n'a pas tourné pendant l'effacement");
  // Un hôte tué ici laisse un dossier que le lancement suivant ne reconnaît qu'à son marqueur.
  assert.deepEqual(seen.filter(names => names.length && !names.includes(".octave-runtime")), []);
  assert.equal(existsSync(dirname(env.OCTAVE_PLAYWRIGHT_HOME!)), false);
});

test("fermeture : un journal de processus illisible n'empêche pas d'effacer les dossiers", posix, async t => {
  const home = await mkdtemp(join(tmpdir(), "harness-journal-illisible-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { env, dispose } = kernelEnvironment("/python", "/bin", { HOME: home });
  mkdirSync(env.PRIME_AGENT_INTERNAL_ORPHAN_PROCESS_JOURNAL!);
  await assert.rejects(dispose(process.pid), { code: "EISDIR" });
  assert.deepEqual([dirname(env.TMPDIR!), dirname(env.OCTAVE_PLAYWRIGHT_HOME!)].filter(existsSync), []);
});

test("un Octave lancé depuis une cellule garde un dossier temporaire et un cache après la fermeture de ce Python", posix, async t => {
  const home = await mkdtemp(join(tmpdir(), "harness-octave-imbrique-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { env, dispose } = kernelEnvironment("/python", "/bin", { ...process.env, HOME: home });
  const code = `import ${JSON.stringify(resolve("src/infra/local-kernel.ts"))};
import { mkdtempSync, rmdirSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
process.stdin.on("end", () => {
  rmdirSync(mkdtempSync(join(tmpdir(), "gondolin-image-pull-")));
  console.log(JSON.stringify([process.env.XDG_CACHE_HOME ?? null, process.env.XDG_CONFIG_HOME]));
}).resume();
console.log("prêt");`;
  // Un réglage choisi par la cellule elle-même est conservé.
  const nested = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...env, XDG_CONFIG_HOME: home }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { nested.kill("SIGKILL"); });
  let output = "", errors = "";
  nested.stdout.on("data", chunk => { output += chunk; });
  nested.stderr.on("data", chunk => { errors += chunk; });
  await until(() => output.includes("prêt"));
  await dispose();
  nested.stdin.end();
  const [status] = await once(nested, "close");
  assert.equal(status, 0, errors);
  assert.deepEqual(JSON.parse(output.split("\n")[1]!), [null, home]);
});

test("bash réel : résultat non nul récupérable, canaux fusionnés, durée et métadonnées passives", posix, async () => {
  const events: RuntimeEvent[] = [];
  const runtime = await PythonRuntime.start(e => events.push(e));
  try {
    const result = await runtime.execute(`${boot}
r = await bash('printf out; printf err >&2; exit 7')
assert r.exit_code == 7 and r.output == 'outerr' and r.duration >= 0
assert environment()['network'] == dict(configured='unknown', verified=False)
assert not environment()['shell']['completion_notifications']
print(r.exit_code)`);
    assert.equal(result.status, "ok", result.error?.evalue);
    assert.equal(result.stdout, "7\n");
    assert.equal((await runtime.execute("r.exit_code + 35")).result, "42");
    const metadata = events.filter(e => e.event === "display").flatMap(e => Object.values(e.data))
      .filter((v): v is Record<string, unknown> => !!v && typeof v === "object" && "exit_code" in v);
    assert.equal(metadata.length, 1);
    assert.equal(metadata[0]?.exit_code, 7);
    assert.equal(metadata[0]?.channels, "merged");
    assert.equal(typeof metadata[0]?.duration, "number");
    assert.equal(events.some(e => e.event === "host_request" && e.data.type === "bash.completed"), false);
    assert.ok(events.some(e => e.event === "display" && JSON.stringify(e.data).includes('printf out')));
  } finally { await runtime.close(); }
});

test("bash : capture amont bornée avec tête/queue, durée longue sans yield et cwd de commande local", posix, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const result = await runtime.execute(`${boot}
import shlex, os
before = os.getcwd()
r = await bash('cd /; pwd')
assert r.output == '/\\n' and os.getcwd() == before
script = 'import sys,time; time.sleep(1.1); sys.stdout.write("HEAD" + "x"*2300000 + "TAIL")'
r = await bash(shlex.quote(sys.executable) + ' -c ' + shlex.quote(script))
assert r.exit_code == 0 and r.duration >= 1.1
assert r.output.startswith('HEAD') and r.output.endswith('TAIL')
assert 'bytes dropped' in r.output and len(r.output) < 2100000
print('bounded')`);
    assert.equal(result.status, "ok", result.error?.evalue);
    assert.equal(result.stdout, "bounded\n");
  } finally { await runtime.close(); }
});

test("bash : délai explicite tue le groupe et ses descendants, erreur récupérable et commandes suivantes intactes", posix, async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-bash-timeout-"));
  const pidfile = join(directory, "pids");
  const runtime = await PythonRuntime.start();
  try {
    const command = `trap '' TERM; sleep 60 & echo "$$ $!" > '${pidfile}'; wait`;
    const result = await runtime.execute(`${boot}\nsaved = 41\nawait bash(${JSON.stringify(command)}, timeout=0.5)`);
    assert.equal(result.status, "error");
    assert.equal(result.error?.ename, "TimeoutError");
    assert.match(result.error?.evalue ?? "", /0.5/);
    const pids = (await readFile(pidfile, "utf8")).trim().split(/\s+/).map(Number);
    await until(() => pids.every(gone));
    const next = await runtime.execute("r = await bash('printf recovered; exit 7', timeout=5)\nassert r.output == 'recovered' and r.exit_code == 7\nassert saved + 1 == 42");
    assert.equal(next.status, "ok", next.error?.evalue);
  } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});

test("bash : délai de 600 s par défaut, surcharge explicite et désactivation", posix, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const result = await runtime.execute(`${boot}
import asyncio
import harness_shell
from types import SimpleNamespace

timeouts = []
async def record_timeout(awaitable, timeout):
    timeouts.append(timeout)
    return await asyncio.wait_for(awaitable, timeout=timeout)

# Observe the real deadline boundary while running short, real commands.
harness_shell.asyncio = SimpleNamespace(wait_for=record_timeout, TimeoutError=asyncio.TimeoutError)
try:
    for options in ({}, {'timeout': 5}, {'timeout': None}):
        r = await bash('printf ready', **options)
        assert r.exit_code == 0 and r.output == 'ready'
    assert timeouts == [600, 5], timeouts
finally:
    harness_shell.asyncio = asyncio`);
    assert.equal(result.status, "ok", result.error?.evalue);
  } finally { await runtime.close(); }
});

test("bash : délai invalide refusé avant exécution", posix, async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-invalid-timeout-"));
  const marker = join(directory, "launched");
  const runtime = await PythonRuntime.start();
  try {
    const result = await runtime.execute(`${boot}
for value in [0, -1, True, '1', float('nan'), float('inf')]:
    try:
        await bash(${JSON.stringify(`printf launched > '${marker}'`)}, timeout=value)
    except ValueError:
        pass
    else:
        raise AssertionError(value)
r = await bash('exit 0', timeout=None)
assert r.exit_code == 0`);
    assert.equal(result.status, "ok", result.error?.evalue);
    assert.equal(existsSync(marker), false);
  } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});

test("bash : interruption tue le groupe et ses descendants puis la cellule suivante fonctionne", posix, async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-cancel-test-"));
  const pidfile = join(directory, "pids");
  const runtime = await PythonRuntime.start();
  const controller = new AbortController();
  try {
    const command = `trap '' TERM; sleep 60 & echo "$$ $!" > '${pidfile}'; wait`;
    const execution = runtime.execute(`${boot}\nr = await bash(${JSON.stringify(command)})`, controller.signal);
    const pids = await readPids(pidfile);
    controller.abort();
    const result = await execution;
    assert.equal(result.status, "error");
    assert.equal(result.error?.ename, "KeyboardInterrupt");
    await until(() => pids.every(gone));
    assert.equal((await runtime.execute("40+2")).result, "42");
  } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});

test("bash : une interruption reçue pendant le lancement ne laisse pas la commande tourner", { ...posix, concurrency: true }, async t => {
  // Sous charge, l'interruption arrive alors que la commande est partie mais que rien ne l'attend encore.
  // Chaque cas allonge un point de cette fenêtre, et l'hôte interrompt exactement là.
  const windows = { "avant le feu vert": "module, '_record_journal'", "démarrage des fils": "module.threading.Thread, 'start'",
    "annonce de la commande": "module, '_capped'", "délai de la façade": "asyncio.timeouts, 'timeout'",
    "début de l'attente": "module, '_creating_cell_waits_for'" };
  await Promise.all(Object.entries(windows).map(([name, target]) => t.test(name, async () => {
    const directory = await mkdtemp(join(tmpdir(), "harness-launch-test-"));
    const pidfile = join(directory, "pids"), inside = join(directory, "inside");
    const runtime = await PythonRuntime.start();
    const controller = new AbortController();
    try {
      const command = `trap '' TERM; sleep 60 & echo "$$ $!" > '${pidfile}'; wait`;
      const execution = runtime.execute(`${boot}
import asyncio, os, time
module = sys.modules['rlm.bash']
def slow(owner, name):
    original = getattr(owner, name)
    def wrapper(*args, **kwargs):
        result = original(*args, **kwargs)
        setattr(owner, name, original)
        # Le shell existe mais attend le feu vert : la commande n'a pas encore pu écrire ses PID.
        if name == '_record_journal': open(${JSON.stringify(pidfile)}, 'w').write(f'{args[0]} {args[0]}')
        while not os.path.exists(${JSON.stringify(pidfile)}): time.sleep(0.01)
        open(${JSON.stringify(inside)}, 'w').close()
        time.sleep(1)
        return result
    setattr(owner, name, wrapper)
slow(${target})
await bash(${JSON.stringify(command)})`, controller.signal);
      await until(() => existsSync(inside));
      const pids = await readPids(pidfile);
      controller.abort();
      const result = await execution;
      assert.equal(result.error?.ename, "KeyboardInterrupt", JSON.stringify(result.error));
      // La commande suivante prouve aussi que les interruptions ne sont pas restées bloquées. Elle récolte un shell mort
      // dont une trace d'erreur garderait l'objet Popen : pas récolté, il compterait comme vivant.
      const next = await runtime.execute("import gc, signal\ngc.collect()\nr = await bash('echo suite')\n(r.output.strip(), signal.pthread_sigmask(signal.SIG_BLOCK, ()))");
      assert.equal(next.result, "('suite', set())", JSON.stringify(next.error));
      await until(() => pids.every(gone));
    } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
  })));
});

test("bash : fermeture et crash brutal du kernel nettoient groupes, descendants et scratch", posix, async () => {
  for (const mode of ["close", "crash"] as const) {
    const directory = await mkdtemp(join(tmpdir(), "harness-reap-test-"));
    const pidfile = join(directory, "pids");
    const runtime = await PythonRuntime.start();
    try {
      const tmp = await runtime.execute("import os\nprint(os.environ['TMPDIR'])");
      const scratch = dirname(tmp.stdout.trim());
      const command = `trap '' TERM; sleep 60 & echo "$$ $!" > '${pidfile}'; wait`;
      const execution = runtime.execute(`${boot}\nr = await bash(${JSON.stringify(command)})`);
      // Attach rejection handler before intentionally killing the transport.
      const settled = execution.then(value => value.status, () => "transport-error");
      const pids = await readPids(pidfile);
      if (mode === "crash") runtime.process.kill("SIGKILL");
      await runtime.close();
      assert.equal(await settled, mode === "crash" ? "transport-error" : "error");
      await until(() => pids.every(gone));
      assert.equal(existsSync(scratch), false);
    } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
  }
});

function cell(model: Model<Api>, code: string) {
  const message: AssistantMessage = {
    role: "assistant", content: [{ type: "toolCall", id: "command-test", name: "python_repl", arguments: { code } }],
    stopReason: "toolUse", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: "toolUse", message }); stream.end(); });
  return stream;
}

test("session Pi hors ligne : le Python de la session et son shell portent OCTAVE_SESSION_ID", { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-session-id-"));
  const log = new SessionLog({ root: join(directory, "sessions"), mode: "chat", model: "openai/gpt-4.1-mini", environment: {} });
  const catalog = createModelAccess({ OPENAI_API_KEY: "test-only-not-a-credential" });
  const session = await AgentSession.start({ ...catalog, stream: () => { throw new Error("aucun appel modèle"); } },
    "openai/gpt-4.1-mini", undefined, { resourceDiscovery: "none", subagents: "disabled",
      resumeSave: { directory: log.directory, sessionId: log.identity.sessionId } });
  try {
    const sessionId = log.identity.sessionId;
    const result = await session.runtime.execute(`
import os, json, subprocess, sys
assert os.environ['OCTAVE_SESSION_ID'] == ${JSON.stringify(sessionId)}
child = json.loads(subprocess.check_output([sys.executable, '-c', 'import os,json; print(json.dumps(os.environ.get("OCTAVE_SESSION_ID")))'], text=True))
assert child == ${JSON.stringify(sessionId)}
r = await bash('printf "%s" "$OCTAVE_SESSION_ID"')
assert r.exit_code == 0 and r.output == ${JSON.stringify(sessionId)}
`);
    assert.equal(result.status, "ok", JSON.stringify(result.error));
  } finally {
    await session.close();
    try { log.finish("finished"); } catch { /* journal déjà fermé */ }
    await rm(directory, { recursive: true, force: true });
  }
});

test("un worker de la session voit OCTAVE_SESSION_ID du parent et le transmet à son shell", { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "harness-worker-session-id-"));
  const log = new SessionLog({ root: join(directory, "sessions"), mode: "chat", model: "openai/gpt-4.1-mini", environment: {} });
  const sessionId = log.identity.sessionId;
  const catalog = createModelAccess({ OPENAI_API_KEY: "test-only-not-a-credential" });
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const reply = (model: Model<Api>, code?: string, text = "fini") => {
    const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), usage,
      content: code ? [{ type: "toolCall", id: "appel", name: "python_repl", arguments: { code } }] : [{ type: "text", text }],
      stopReason: code ? "toolUse" : "stop" };
    const events = createAssistantMessageEventStream();
    queueMicrotask(() => { events.push({ type: "done", reason: code ? "toolUse" : "stop", message }); events.end(); });
    return events;
  };
  const workerCode = `import os
assert os.environ["OCTAVE_SESSION_ID"] == ${JSON.stringify(sessionId)}
r = await bash('printf "%s" "$OCTAVE_SESSION_ID"')
assert r.exit_code == 0 and r.output == ${JSON.stringify(sessionId)}
await task.finish(dict(status="done", artifact={"session": os.environ["OCTAVE_SESSION_ID"]}, checks=[], remaining=[]))`;
  const mainCode = `h = await task.spawn("relève la variable", name="worker")
row = await task.wait(h)
assert row.status == "done", repr(row)
assert row.artifact["session"] == ${JSON.stringify(sessionId)}, repr(row)
print("WORKER_OK")`;
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    const request = JSON.stringify(context.messages.find(message => message.role === "user"));
    const main = request.includes("Vérifie le worker");
    const finished = context.messages.some(message => message.role === "toolResult");
    return finished ? reply(model, undefined, main ? "Vérifié." : "Terminé.") : reply(model, main ? mainCode : workerCode);
  } }, "openai/gpt-4.1-mini", undefined, { resourceDiscovery: "none", subagents: "enabled",
    resumeSave: { directory: log.directory, sessionId } });
  try {
    assert.equal(await session.run("Vérifie le worker"), "Vérifié.");
    const failed = session.agent.state.messages.filter(message => message.role === "toolResult" && message.isError);
    assert.deepEqual(failed, []);
  } finally {
    await session.close();
    try { log.finish("finished"); } catch { /* journal déjà fermé */ }
    await rm(directory, { recursive: true, force: true });
  }
});

test("session Pi hors ligne : bash/environment préchargés parent et enfant, outil unique et traces", { timeout: 15_000 }, async () => {
  const catalog = createModelAccess({ OPENAI_API_KEY: "test-only-not-a-credential" });
  let mainId = "";
  const traces: Record<string, unknown>[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, _context, opts) => {
    return cell(model, `${opts?.sessionId === mainId ? `child = await task.run('command test')
assert child['status'] == 'done'
assert child['artifact']['home'] == environment()['home']
` : ""}r = await bash('printf ready; exit 7')
assert r.exit_code == 7 and r.output == 'ready'
await task.finish(dict(status='done', artifact={'home': environment()['home'], 'exit': r.exit_code}, checks=[], remaining=[]))`);
  } }, "openai/gpt-4.1-mini", undefined, {
    onAgent: (agent, id) => {
      assert.deepEqual(agent.state.tools.map(t => t.name), ["python_repl"]);
      if (id === "main") mainId = agent.sessionId ?? "";
    },
    onTrace: event => traces.push(event), maxModelCalls: 1,
  });
  try {
    const result = JSON.parse(await session.run("test techniques sans fournisseur"));
    assert.equal(result.status, "done");
    const commandResults = traces.filter(t => t.type === "runtime_event" && JSON.stringify(t.event).includes('application/vnd.harness.command-result+json'));
    assert.equal(commandResults.length, 2);
    assert.equal(new Set(commandResults.map(t => t.agentId)).size, 2);
    assert.equal(traces.filter(t => t.type === "model_input").length, 2);
  } finally { await session.close(); }
});
