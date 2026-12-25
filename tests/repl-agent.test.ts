import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, createModels } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import { PythonRuntime, MAX_CELL_CHARS, DEFAULT_DISPLAY_CHARS, TRUNCATION_NOTICE } from "../src/python-runtime.ts";
import { createPythonAgent, pythonReplTool } from "../src/repl-tool.ts";


const models = createModels();
models.setProvider(openaiProvider());
const model = models.getModel("openai", "gpt-4.1-mini");
assert.ok(model);

function reply(content: AssistantMessage["content"], stopReason: "toolUse" | "stop") {
  const message: AssistantMessage = {
    role: "assistant", content, stopReason,
    api: model!.api, provider: model!.provider, model: model!.id, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: "start", partial: { ...message, content: [], stopReason: "pending" } });
    stream.push({ type: "done", reason: stopReason, message });
    stream.end();
  });
  return stream;
}

test("Pi reçoit l'erreur Python, exécute la cellule suivante séquentiellement et récupère l'état", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  let calls = 0;
  const streamFn: StreamFn = (_model, context) => {
    if (++calls === 1) return reply([
      { type: "toolCall", id: "bad", name: "python_repl", arguments: { code: "count = 41\nraise ValueError('test')" } },
      { type: "toolCall", id: "good", name: "python_repl", arguments: { code: "count + 1" } },
    ], "toolUse");
    assert.equal(calls, 2);
    const results = context.messages.filter(message => message.role === "toolResult");
    assert.deepEqual(results.map(result => [result.toolCallId, result.isError]), [["bad", true], ["good", false]]);
    assert.match(JSON.stringify(results[0]!.content), /ValueError/);
    assert.match(JSON.stringify(results[1]!.content), /42/);
    return reply([{ type: "text", text: "reprise confirmée" }], "stop");
  };
  try {
    const agent = createPythonAgent(runtime, model, streamFn);
    assert.doesNotMatch(agent.state.systemPrompt, /task.spawn|user.ask|await decide/);
    assert.equal(agent.state.tools.length, 1);
    assert.equal(agent.state.tools[0]!.name, "python_repl");
    await agent.prompt("Exécute les deux cellules.");
    assert.equal(calls, 2);
    assert.equal(agent.state.isStreaming, false);
  } finally { await runtime.close(); }
});

test("Agent.abort transmet l'annulation à la cellule en cours et nettoie le processus", { timeout: 10_000 }, async () => {
  let agent: Agent;
  const runtime = await PythonRuntime.start(event => {
    if (event.event === "stdout" && event.text === "active") agent.abort();
  });
  let calls = 0;
  try {
    agent = createPythonAgent(runtime, model, (_model, _context, options) => {
      options?.signal?.throwIfAborted();
      calls++;
      return reply([{ type: "toolCall", id: "cancel", name: "python_repl", arguments: {
        code: "import asyncio\nprint('active')\nawait asyncio.sleep(60)",
      } }], "toolUse");
    });
    await agent.prompt("Exécute la cellule.");
    assert.equal(calls, 1);
    assert.equal(agent.state.isStreaming, false);
    const last = agent.state.messages.at(-1);
    assert.ok(last?.role === "assistant");
    assert.equal(last.stopReason, "aborted");
    const result = agent.state.messages.find(message => message.role === "toolResult");
    assert.ok(result?.role === "toolResult");
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /KeyboardInterrupt/);
  } finally { await runtime.close(); }
  assert.equal(runtime.process.exitCode, 0);
});

test("le résultat outil annonce sa troncature sans perdre le done", { timeout: 10_000 }, async () => {
  const runtime = await PythonRuntime.start();
  try {
    const result = await pythonReplTool(runtime).execute("large", { code: "print('x' * 200_000)" });
    assert.equal(result.isError, false);
    assert.equal(result.details.lengths.stdout, MAX_CELL_CHARS);
    assert.equal(result.details.captureTruncated, true);
    assert.equal(result.details.previewTruncated, true);
    assert.ok(JSON.stringify(result.details).length < 500);
    assert.ok(!('stdout' in result.details));
    assert.ok(result.content.every(block => block.type !== 'text' || block.text.length <= DEFAULT_DISPLAY_CHARS));
    assert.ok(result.content.some(block => block.type === "text" && block.text.includes(TRUNCATION_NOTICE)));
  } finally { await runtime.close(); }
});

test('aperçu court configurable, canaux et erreur visibles après saturation de la capture', async () => {
  const runtime = await PythonRuntime.start(undefined, undefined, undefined, undefined, { displayChars: 1024 });
  try {
    for (const code of ["import sys\nprint('x'*8000)\nprint('err-channel',file=sys.stderr)\n'y'*5000", "print('x'*60000)\nraise ValueError('error-after-stdout')"]) {
      const out = await pythonReplTool(runtime).execute('preview', { code });
      const text = out.content.find(c => c.type === 'text');
      assert.ok(text?.type === 'text' && text.text.length <= 1024);
      if (out.isError) {
        assert.match(text.text, /status=error.*ValueError/);
        assert.match(text.text, /\[error\.evalue\]\nerror-after-stdout/);
        assert.equal(out.details.captureTruncated, true);
      } else {
        assert.match(text.text, /err-channel/);
        assert.match(text.text, /\[result\]/);
        assert.equal(out.details.captureTruncated, false);
      }
    }
  } finally { await runtime.close(); }
});

test('contenu outil transmis au modèle borné, sans capture brute dans details', async () => {
  const runtime = await PythonRuntime.start();
  let calls = 0;
  try {
    const agent = createPythonAgent(runtime, model, (_model, context) => {
      if (++calls === 1) return reply([{ type: 'toolCall', id: 'large', name: 'python_repl', arguments: { code: "print('a'*6000 + 'PRIVATE_MIDDLE' + 'a'*6000)" } }], 'toolUse');
      const out = context.messages.find(m => m.role === 'toolResult');
      assert.ok(out?.role === 'toolResult');
      assert.ok(JSON.stringify(out).length < 5000);
      assert.doesNotMatch(JSON.stringify(out), /PRIVATE_MIDDLE/);
      return reply([{ type: 'text', text: 'observed' }], 'stop');
    });
    await agent.prompt('preview payload');
    assert.equal(calls, 2);
  } finally { await runtime.close(); }
});

test("le modèle choisit la taille d’un aperçu et relit une grande page sans modifier le défaut", async () => {
  const runtime = await PythonRuntime.start();
  try {
    let calls = 0;
    const modules = fileURLToPath(new URL("../python", import.meta.url));
    const code = "print('a'*5000 + 'MILIEU_VISIBLE' + 'a'*5000)";
    const agent = createPythonAgent(runtime, model, () => {
      if (++calls === 1) return reply([
        { type: "toolCall", id: "initial", name: "python_repl", arguments: { code } },
        { type: "toolCall", id: "large", name: "python_repl", arguments: {
          code: `import sys
sys.path.insert(0, ${JSON.stringify(modules)})
from harness_repl import repl
print((await repl.read('cell-1', limit=32768))['text'])`, preview_limit: 16000 } },
        { type: "toolCall", id: "normal", name: "python_repl", arguments: { code } },
      ], "toolUse");
      return reply([{ type: "text", text: "fini" }], "stop");
    });
    await agent.prompt("Lire la fin");
    const results = agent.state.messages.filter(m => m.role === "toolResult");
    assert.deepEqual(results.map(r => JSON.stringify(r.content).includes("MILIEU_VISIBLE")), [false, true, false]);
    assert.ok(results.every(r => !r.isError));
    assert.equal(runtime.displayChars, DEFAULT_DISPLAY_CHARS);
    for (const preview_limit of [0, 1023, 32769, 4096.5]) {
      await assert.rejects(pythonReplTool(runtime).execute("bad", { code: "executed = True", preview_limit }), /preview_limit/);
    }
    assert.equal((await runtime.execute("'executed' in globals()")).result, "False");
  } finally { await runtime.close(); }
});

test("l'aperçu garde le début et la fin de chaque canal, dit ce qui manque et reste borné", { timeout: 20_000 }, async () => {
  const runtime = await PythonRuntime.start();
  const preview = async (code: string, preview_limit = DEFAULT_DISPLAY_CHARS) => {
    const out = await pythonReplTool(runtime).execute("preview", { code, preview_limit });
    const block = out.content[0];
    assert.ok(block?.type === "text");
    assert.ok(block.text.length <= preview_limit, `${block.text.length} > ${preview_limit}`);
    assert.doesNotMatch(block.text, /\p{Surrogate}/u);
    return { text: block.text, details: out.details };
  };
  try {
    const tests = await preview("print('collected 6000 items')\nfor i in range(6000):\n    print(f'test_{i} ok')\nprint('FAILED test_solde')");
    assert.match(tests.text, /\[stdout\]\ncollected 6000 items\n[\s\S]*\n\[\.\.\. \d+ UTF-16 code units not shown \.\.\.\]\n[\s\S]*FAILED test_solde\n/);
    // Un canal court ne garde pas une part vide : stdout profite de la place restante.
    const failed = await preview("for i in range(6000):\n    print(f'ligne {i}')\nraise ValueError('CAUSE')");
    assert.match(failed.text, /\[error\.evalue\]\nCAUSE\n/);
    assert.match(failed.text, /ValueError: CAUSE/);
    assert.ok(failed.text.length > DEFAULT_DISPLAY_CHARS - 10);
    // Juste sous puis juste au-dessus de la place disponible.
    const overhead = (await preview("_ = __import__('sys').stdout.write('x' * 2000)")).text.length - 2000;
    const fits = DEFAULT_DISPLAY_CHARS - overhead;
    assert.equal((await preview(`_ = __import__('sys').stdout.write('x' * ${fits})`)).details.previewTruncated, false);
    const over = await preview(`_ = __import__('sys').stdout.write('x' * ${fits + 1})`);
    assert.equal(over.details.previewTruncated, true);
    assert.match(over.text, /not shown/);
    for (const before of ["", "a"]) {
      assert.match((await preview(`print('${before}' + '😀' * 20_000)`)).text, /😀\n\[\.\.\. \d+ UTF-16 code units not shown \.\.\.\]\n😀/);
    }
    // La perte définitive se distingue de ce que l'aperçu cache, canal par canal.
    const lost = await preview("print('x' * 1_000_000)", MAX_CELL_CHARS);
    assert.match(lost.text, / lost=\{"stdout":967\d{3}\}\n/);
    assert.match(lost.text, /not shown/);
    // Le pire cas : tous les canaux pleins, au plus petit aperçu permis.
    const full = await preview(`import sys
print('o' * 1_000_000)
print('e' * 1_000_000, file=sys.stderr)
raise type('E' * 1_000_000, (Exception,), {})('v' * 1_000_000)`, 1024);
    for (const channel of ["stdout", "stderr", "error.ename", "error.evalue", "error.traceback"]) assert.ok(full.text.includes(`[${channel}]\n`));
  } finally { await runtime.close(); }
});

test("Pi reprend une autre cellule, attend une seule fois et ne reçoit rien de spontané", { timeout: 20_000 }, async t => {
  const ends: string[] = [];
  const runtime = await PythonRuntime.start(undefined, undefined, undefined, e => {
    if (e.type === "cell_end") ends.push(e.cellId);
  });
  t.after(() => runtime.close());
  const script: Record<string, string | number>[] = [
    { code: "from harness_repl import repl\nimport asyncio\nn=1\nprint('first')\ngo=asyncio.Event()\nawait go.wait()\nn+=1\nprint('last')\n42", yield_time_ms: 1000 },
    { code: "print(n, (await repl.wait('cell-1', timeout=0)).status)" },
    // La première cellule ne finit qu'après la borne de celle-ci : seule l'attente de repl.wait, non décomptée, la fait aboutir.
    { code: "asyncio.get_running_loop().call_later(1.5, go.set)\nr=await repl.wait('cell-1', timeout=120)\nprint(n, r.status, r.stdout.strip(), r.result)", yield_time_ms: 1000 },
    { code: "print((await repl.read('cell-1')).text.strip())" },
  ];
  const seen: string[] = [];
  const agent = createPythonAgent(runtime, model, (_, ctx) => {
    const last = ctx.messages.at(-1);
    if (last?.role === "toolResult") seen.push(JSON.stringify(last.content));
    const args = script.shift();
    return args ? reply([{ type: "toolCall", id: "c"+script.length, name: "python_repl", arguments: args }], "toolUse")
      : reply([{ type: "text", text: "ok" }], "stop");
  });
  await agent.prompt("run");
  assert.equal(seen.length, 4);
  assert.match(seen[0]!, /cell=cell-1 status=running.*elapsed_ms=.*repl.wait.*cell-1.*first/);
  assert.match(seen[1]!, /1 running/);
  assert.doesNotMatch(seen[1]!, /last/);
  assert.match(seen[2]!, /2 ok last 42/);
  assert.match(seen[3]!, /first.*last/);
  assert.deepEqual(ends, ["cell-2", "cell-1", "cell-3", "cell-4"]);
});

test("restitution immédiate, attente bornée, erreur et relecture après la fin", async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const tool = pythonReplTool(runtime);
  const run = (code: string, yield_time_ms?: number) => tool.execute("test", { code, yield_time_ms });
  assert.deepEqual(Object.keys(tool.parameters.properties as object), ["code", "yield_time_ms", "preview_limit"]);
  await assert.rejects(run("1", -1), /yield_time_ms/);
  await run("from harness_repl import repl\nimport asyncio");
  const a = await run("await asyncio.sleep(.6)\nprint('late')\nraise ValueError('oops')", 0);
  assert.equal(a.details.status, "running");
  assert.equal((await run("r=await repl.wait('cell-2', timeout=.3)\nassert r.id=='cell-2' and r.status=='running'", 200)).details.status, "ok");
  await new Promise(resolve => setTimeout(resolve, 650));
  const b = await run("print(3)");
  assert.doesNotMatch(JSON.stringify(b.content), /late|oops/);
  assert.equal((await run("r=await repl.wait('cell-2')\nassert r.status=='error' and r.error.ename=='ValueError' and r.stdout.strip()=='late'\nassert not (await repl.wait('cell-2')).stdout")).details.status, "ok");
  for (const expr of ["'cell-6'", "'other:cell-2'", "'cell-2', timeout=-1"]) {
    assert.equal((await run("await repl.wait("+expr+")")).details.status, "error");
  }
});

test("le bouton libère une attente volontaire une fois et le budget reprend après une attente", { timeout: 6000 }, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const tool = pythonReplTool(runtime);
  const run = (code: string, yield_time_ms?: number) => tool.execute("test", { code, yield_time_ms });
  await run("from harness_repl import repl\nimport asyncio\ngate=asyncio.Event()");
  await run("await gate.wait()\nprint('done')", 0);
  const waiting = run("r=await repl.wait('cell-2')");
  while (!runtime.hasActiveHostRequest) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(runtime.background("cell-2"), false);
  assert.equal(runtime.background("cell-3"), true);
  assert.equal(runtime.background("cell-3"), false);
  assert.equal((await waiting).details.status, "running");
  const after = await run("assert (await repl.wait('cell-3')).status=='ok' and r.status=='running'\nawait repl.wait('cell-2',timeout=.2)\nprint('resumed')\nawait asyncio.sleep(.4)", 120);
  assert.equal(after.details.status, "running");
  assert.match(JSON.stringify(after.content), /resumed/);
  assert.equal((await run("gate.set()\nassert (await repl.wait('cell-2')).stdout.strip()=='done'")).details.status, "ok");
  assert.equal(runtime.hasActiveHostRequest, false);
});

test("une image tardive attend la récupération explicite et reste liée à son appel", async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  runtime.images.enabled = true;
  const run = pythonReplTool(runtime).execute;
  await run("boot", { code: "from harness_repl import repl\nimport asyncio\ngate=asyncio.Event()" });
  await run("a", { code: "await gate.wait()\nawait repl.image('assets/octave-logo.png')", yield_time_ms: 0 });
  await run("b", { code: "gate.set()" });
  while (runtime.hasBackground) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(runtime.images.take(), undefined);
  const read = await run("c", { code: "assert (await repl.wait('cell-2')).status == 'ok'" });
  assert.equal(read.isError, false, JSON.stringify(read.content));
  assert.ok(runtime.images.take());
  assert.equal(runtime.images.take(), undefined);
});

test("un calcul synchrone refuse une cellule concurrente sans la rejouer", { timeout: 12000 }, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const run = pythonReplTool(runtime).execute;
  const a = await run("a", { code: "from harness_repl import repl\nimport time\nprint('starting')\ntime.sleep(6)", yield_time_ms: 120 });
  assert.equal(a.details.status, "running");
  const b = await run("b", { code: "r = await repl.wait('cell-1', timeout=0)\nunexpected_effect=True" });
  assert.equal(b.details.errorType, "KernelBusy");
  assert.match(JSON.stringify(b.content), /await repl\.wait.*cell-1.*on its own/);
  assert.doesNotMatch(JSON.stringify(b.content), /stop_cell/);
  assert.equal((await run("c", { code: "assert 'unexpected_effect' not in globals() and 'r' not in globals()" })).isError, false);
});

test("fermer pendant repl.wait termine toutes les cellules sans tuer le noyau", { timeout: 7000 }, async () => {
  const ended: string[] = [];
  const runtime = await PythonRuntime.start(undefined, undefined, undefined, event => {
    if (event.type === "cell_end") ended.push(event.cellId);
  });
  const run = pythonReplTool(runtime).execute;
  await run("a", { code: "from harness_repl import repl\nimport asyncio\nawait asyncio.sleep(60)", yield_time_ms: 0 });
  const b = run("b", { code: "await repl.wait('cell-1')" });
  const result = Promise.allSettled([b]);
  while (!runtime.hasActiveHostRequest) await new Promise(resolve => setTimeout(resolve, 5));
  await runtime.close();
  await result;
  assert.deepEqual(ended.sort(), ["cell-1", "cell-2"]);
  assert.equal(runtime.process.exitCode, 0);
});

for (const [label, code] of [
  ["une attente d'agent", "from harness_wait import wait_request\nawait wait_request('task.wait', {})"],
  ["un bloc shared ouvert", "from rlm import host_request\nfrom harness_shared import shared\nasync with shared('board'):\n    await host_request('task.list')"],
] as const) test(`fermer pendant ${label} répond au nettoyage de la cellule sans tuer le noyau`, { timeout: 10_000 }, async () => {
  let requested!: () => void;
  const request = new Promise<void>(resolve => { requested = resolve; });
  const runtime = await PythonRuntime.start(undefined, (data, signal) => {
    if (data.type === "shared.begin") return Promise.resolve({ ok: true, transaction: "t1", values: {} });
    requested();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const execution = runtime.execute(code);
  await request;
  await runtime.close();
  assert.equal((await execution).error?.ename, "KeyboardInterrupt");
  assert.equal(runtime.process.exitCode, 0);
});

test("un historique adopté reste relisible sans créer une attente entre noyaux", async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  runtime.adoptHistory({ sequence: 1, outputs: [["cell-1", { id: "cell-1", status: "ok", stdout: "parent", stderr: "", result: "", truncated: false }]] });
  const result = await runtime.execute("from harness_repl import repl\nassert (await repl.read('cell-1')).text=='parent'\nawait repl.wait('cell-1')");
  assert.equal(result.status, "error");
});

test("repl.wait interrompu par un message ne produit pas d'exception Python et conserve la capture", { timeout: 6000 }, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const run = pythonReplTool(runtime).execute;
  await run("a", { code: "from harness_repl import repl\nimport asyncio\ngate = asyncio.Event()\nawait gate.wait()", yield_time_ms: 0 });
  runtime.hasCorrection = () => true;
  const wait = await run("b", { code: "print('before')\nr = await repl.wait('cell-1'); print(r.stdout)" });
  assert.equal(wait.isError, false);
  assert.equal(wait.details.status, "wait_interrupted");
  assert.doesNotMatch(JSON.stringify(wait.content), /Traceback|RuntimeError/);
  runtime.hasCorrection = () => false;
  const read = await run("c", { code: `gate.set()
assert (await repl.wait('cell-1')).status == 'ok'
assert (await repl.read('cell-2')).text == 'before\\n'
assert not (await repl.read('cell-2', channel='error.traceback')).text` });
  assert.equal(read.details.status, "ok");
  const error = await run("d", { code: "raise RuntimeError('Wait interrupted by a correction. Read the correction before continuing.')" });
  assert.equal(error.details.status, "error");
  assert.match(JSON.stringify(error.content), /Traceback/);
});

test("Pi attend une cellule synchrone au-delà de l'admission sans relance ni double effet", { timeout: 15_000 }, async t => {
  const ends: string[] = [];
  const runtime = await PythonRuntime.start(undefined, undefined, undefined, event => {
    if (event.type === "cell_end") ends.push(event.cellId);
  });
  t.after(() => runtime.close());
  let calls = 0;
  const agent = createPythonAgent(runtime, model, () => {
    const args = [
      { code: "from harness_repl import repl\nimport time\nruns = globals().get('runs',0)+1\ntime.sleep(6.5)\nprint('late')\n42", yield_time_ms: 150 },
      { code: "r = await repl.wait('cell-1', timeout=300)\nprint(r)", yield_time_ms: 300 },
    ][calls++];
    return args ? reply([{ type: "toolCall", id: "t" + calls, name: "python_repl", arguments: args }], "toolUse")
      : reply([{ type: "text", text: "ok" }], "stop");
  });
  await agent.prompt("Attends le calcul");
  const results = agent.state.messages.filter(m => m.role === "toolResult");
  assert.equal(calls, 3);
  assert.deepEqual(ends, ["cell-1", "cell-2"]);
  assert.equal(results[1]!.isError, false);
  assert.match(JSON.stringify(results[1]!.content), /late/);
  assert.equal((await runtime.execute("assert runs==1 and r.status=='ok' and r.result=='42'")).status, "ok");
});

test("un noyau occupé accepte la consultation, le délai et la correction sans consommer la fin", { timeout: 10000 }, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const run = pythonReplTool(runtime).execute;
  await run("a", { code: "from harness_repl import repl\nimport time\ntime.sleep(3)\nprint('done')", yield_time_ms: 120 });
  const start = performance.now();
  const poll = await run("poll", { code: "await repl.wait('cell-1', timeout=0)" });
  assert.match(JSON.stringify(poll.content), /status='running'/);
  const timed = await run("timed", { code: "pending = await repl.wait('cell-1', timeout=.15); print(pending.id, pending.status)" });
  assert.match(JSON.stringify(timed.content), /cell-1 running/);
  assert.ok(performance.now() - start >= 140);
  runtime.hasCorrection = () => true;
  const wait = await run("wait", { code: "r=await repl.wait('cell-1')" });
  assert.equal(wait.details.status, "wait_interrupted");
  assert.ok(performance.now() - start < 2000);
  runtime.hasCorrection = () => false;
  assert.match(JSON.stringify((await run("end", { code: "await repl.wait('cell-1')" })).content), /done/);
  assert.equal((await runtime.execute("assert pending.status=='running' and 'r' not in globals()")).status, "ok");
});

test("l'attente directe après restitution immédiate préserve les erreurs et le résultat", { timeout: 9000 }, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const run = pythonReplTool(runtime).execute;
  await run("boot", { code: "from harness_repl import repl\nimport time" });
  const a = await run("a", { code: "time.sleep(1.8)\nraise ValueError('preserved')", yield_time_ms: 0 });
  assert.match(JSON.stringify(a.content), /await repl\.wait\(.*cell-2.*on its own/);
  const poll = await run("poll", { code: "print(await repl.wait('cell-2', 0))" });
  assert.match(JSON.stringify(poll.content), /status='running'/);
  const bad = await run("bad", { code: "await repl.wait('cell-999')" });
  assert.equal(bad.details.errorType, "RuntimeError");
  const wait = await run("retrieve", { code: "answer = await repl.wait('cell-2')\nanswer" });
  assert.match(JSON.stringify(wait.content), /ValueError.*preserved/);
  assert.equal((await runtime.execute("assert answer is _ and answer.status == 'error'")).status, "ok");
});

test("un arrêt ciblé de l'attente ne tue pas le calcul synchrone", { timeout: 8000 }, async t => {
  const runtime = await PythonRuntime.start();
  t.after(() => runtime.close());
  const run = pythonReplTool(runtime).execute;
  await run("block", { code: "from harness_repl import repl\nimport time\ntime.sleep(2)\n42", yield_time_ms: 150 });
  const controller = new AbortController();
  const waiting = run("wait", { code: "await repl.wait('cell-1')" }, controller.signal);
  const deadline = performance.now() + 1500;
  while (!runtime.hasActiveHostRequest && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(runtime.hasActiveHostRequest);
  controller.abort();
  assert.equal((await waiting).details.errorType, "KeyboardInterrupt");
  assert.equal(runtime.hasBackground, true);
  const result = await run("finish", { code: "await repl.wait('cell-1')" });
  assert.match(JSON.stringify(result.content), /result='42'/);
  assert.equal(runtime.hasActiveHostRequest, false);
});
