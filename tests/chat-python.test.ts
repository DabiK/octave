import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { inspectPython, inspectPythonValue } from "../src/chat-python.ts";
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
    def __eq__(self, other):
        raise RuntimeError('metaclass comparison must not run')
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
    assert.equal(row("trap").preview, "<not inspected>");
    assert.equal(row("items").type, "list");
    assert.match(row("items").preview, /not inspected/);
    assert.equal(row("big").preview, "<33220-bit integer>");
    assert.ok(row("text").preview.length < 110);
    assert.ok(!row("_hidden"));
    assert.ok(!row("OPENAI_API_KEY"));
    const detail = await inspectPythonValue(session, { name: "items", path: [], offset: 0 }, new AbortController().signal);
    assert.equal(detail.children[0]?.preview, "<not inspected>");
    assert.equal(detail.children[0]?.expandable, false);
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

test("variables : navigation builtin paginée, clés actives et chemins bornés", async () => {
  const session = await AgentSession.start({ ...access, stream: () => { throw new Error("aucun modèle"); } }, selector);
  const signal = new AbortController().signal;
  try {
    const setup = await session.runtime.execute(`
class Key:
    def __hash__(self):
        return hash('missing')
    def __eq__(self, other):
        raise RuntimeError('KEY-EQUALITY-MUST-NOT-RUN')
    def __repr__(self):
        raise RuntimeError('KEY-REPR-MUST-NOT-RUN')
data = {'nested': list(range(60)), 'text': 'a' * 2500}
mapping = {Key(): [42]}
globals()[Key()] = 'unlisted'
`);
    assert.equal(setup.status, "ok");
    const root = await inspectPythonValue(session, { name: "data", path: [], offset: 0 }, signal);
    assert.equal(root.children.length, 2);
    assert.equal(root.children[0]?.label, '"nested"');
    const page = await inspectPythonValue(session, { name: "data", path: [0], offset: 25 }, signal);
    assert.equal(page.children.length, 25);
    assert.equal(page.children[0]?.preview, "25");
    assert.equal(page.next, 50);
    const text = await inspectPythonValue(session, { name: "data", path: [1], offset: 1000 }, signal);
    assert.equal(text.text, "a".repeat(1000));
    assert.equal(text.next, 2000);
    const keys = await inspectPythonValue(session, { name: "mapping", path: [], offset: 0 }, signal);
    assert.equal(keys.children[0]?.label, "<not inspected>");
    const child = await inspectPythonValue(session, { name: "mapping", path: [0], offset: 0 }, signal);
    assert.equal(child.children[0]?.preview, "42");
    await assert.rejects(inspectPythonValue(session, { name: "missing", path: [], offset: 0 }, signal), /failed/);
    await assert.rejects(inspectPythonValue(session, { name: "_private", path: [], offset: 0 }, signal), /Invalid/);
    await assert.rejects(inspectPythonValue(session, { name: "data", path: Array(9).fill(0), offset: 0 }, signal), /Invalid/);
  } finally { await session.close(); }
});

test("variables Python : refuse le runtime occupé ou fermé sans cellule d'inspection", async () => {
  const session = await AgentSession.start(access, selector);
  try {
    const busy = session.runtime.execute("import asyncio\nawait asyncio.sleep(0.1)");
    await assert.rejects(inspectPython(session, new AbortController().signal), /busy/);
    await busy;
    await session.close();
    await assert.rejects(inspectPython(session, new AbortController().signal), /unavailable/);
    await delay(1);
  } finally { await session.close(); }
});
