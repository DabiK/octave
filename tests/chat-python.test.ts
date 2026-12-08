import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { inspectPython } from "../src/chat-python.ts";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

const access = createModelAccess({ OPENAI_API_KEY: "test-only" });
const selector = "openai/gpt-4.1-mini";

test("variables Python : primitifs bornés, aucun repr/propriété/metaclasse/len personnalisé exécuté", async () => {
  const session = await AgentSession.start({ ...access, stream: () => { throw new Error("aucun appel modèle autorisé"); } }, selector);
  try {
    const setup = await session.runtime.execute(`
class Meta(type):
    def __getattribute__(self, name):
        raise RuntimeError('metaclass must not be accessed')
    def __hash__(self):
        raise RuntimeError('metaclass hash must not be accessed')
class Trap(metaclass=Meta):
    def __repr__(self):
        raise RuntimeError('repr must not run')
    def __len__(self):
        raise RuntimeError('len must not run')
    @property
    def value(self):
        raise RuntimeError('property must not run')
trap = Trap()
text = 'hello' * 1000
big = 10 ** 10000
items = [trap]
_hidden = 'private'
answer = 42
`);
    assert.equal(setup.status, "ok");
    const snapshot = await inspectPython(session, new AbortController().signal);
    const row = (name: string) => snapshot.variables.find(row => row.name === name)!;
    assert.equal(row("answer").preview, "42");
    assert.equal(row("trap").preview, "<non inspecté>");
    assert.equal(row("items").type, "list");
    assert.match(row("big").preview, /bits/);
    assert.ok(row("text").preview.length < 110);
    assert.ok(!row("_hidden"));
    assert.ok(!row("OPENAI_API_KEY"));
    const verify = await session.runtime.execute("print(answer, len(text), len(items))");
    assert.equal(verify.stdout, "42 5000 1\n");
    await session.runtime.execute("globals = 'shadowed-variable'\nprint = 'shadowed-variable'\ndef __import__(*args):\n    raise RuntimeError('global import function must not run')");
    const shadowed = await inspectPython(session, new AbortController().signal);
    assert.equal(shadowed.variables.find(row => row.name === "answer")?.preview, "42");
    await session.runtime.execute("del globals, print, __import__\nfor i in range(100): globals()['variable_' + str(i)] = 'z' * 1000");
    const bounded = await inspectPython(session, new AbortController().signal);
    assert.ok(bounded.variables.length <= 64);
    assert.ok(bounded.omitted > 0);
  } finally { await session.close(); }
});

test("variables Python : refuse le runtime occupé ou fermé sans cellule d'inspection", async () => {
  const session = await AgentSession.start(access, selector);
  try {
    const busy = session.runtime.execute("import asyncio\nawait asyncio.sleep(0.1)");
    await assert.rejects(inspectPython(session, new AbortController().signal), /occupé/);
    await busy;
    await session.close();
    await assert.rejects(inspectPython(session, new AbortController().signal), /indisponible/);
    await delay(1);
  } finally { await session.close(); }
});
