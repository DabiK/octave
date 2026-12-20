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
      if (++calls === 1) return reply([{ type: 'toolCall', id: 'large', name: 'python_repl', arguments: { code: "print('a'*6000 + 'PRIVATE_TAIL')" } }], 'toolUse');
      const out = context.messages.find(m => m.role === 'toolResult');
      assert.ok(out?.role === 'toolResult');
      assert.ok(JSON.stringify(out).length < 5000);
      assert.doesNotMatch(JSON.stringify(out), /PRIVATE_TAIL/);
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
    const code = "print('a'*9000 + 'FIN_VISIBLE')";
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
    assert.deepEqual(results.map(r => JSON.stringify(r.content).includes("FIN_VISIBLE")), [false, true, false]);
    assert.ok(results.every(r => !r.isError));
    assert.equal(runtime.displayChars, DEFAULT_DISPLAY_CHARS);
    for (const preview_limit of [0, 1023, 32769, 4096.5]) {
      await assert.rejects(pythonReplTool(runtime).execute("bad", { code: "executed = True", preview_limit }), /preview_limit/);
    }
    assert.equal((await runtime.execute("'executed' in globals()")).result, "False");
  } finally { await runtime.close(); }
});
