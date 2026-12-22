import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test" });
const selector = "openai/gpt-6.3-astra";
/** Une attente interrompue rend la main en quelques millisecondes ; au-delà, elle ne l'a pas été. */
const READ_MS = 3_000;
let seq = 0;
function reply(model: Parameters<StreamFn>[0], ...cells: string[]) {
  const stream = createAssistantMessageEventStream();
  const reason = cells.length ? "toolUse" as const : "stop" as const;
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: cells.length ? cells.map(code => ({ type: "toolCall" as const, id: "s" + ++seq, name: "python_repl", arguments: { code } })) : [{ type: "text", text: "fini" }],
    stopReason: reason, timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason });
  stream.end();
  return stream;
}

interface Scenario {
  /** Cellules du premier message du principal ; la dernière finit sur une attente. */
  cells: string[];
  workers: number;
  corrections?: string[];
  /** Envoyer pendant que le modèle rédige la première cellule, donc avant l'attente. */
  before?: boolean;
  /** Cellule jouée une fois la correction lue. Les workers doivent toujours pouvoir finir. */
  after?: string;
}

/**
 * Les workers tournent jusqu'à la création d'un fichier : tant qu'il n'existe pas, seule la correction peut rendre
 * la main au principal. Le fichier est créé dans tous les cas, pour que l'échec soit l'assertion et non un délai.
 */
async function steerWhileWaiting(t: TestContext, { cells, workers, corrections = ["Réduire le périmètre"], before = false,
  after = "rs = await task.wait()\nassert rs and all(r.artifact == 42 for r in rs), rs" }: Scenario) {
  const cwd = mkdtempSync(join(tmpdir(), "octave-steer-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const go = join(cwd, "go");
  let mainId: string | undefined, started = 0, calls = 0;
  let read!: (texts: string[]) => void;
  const seen = new Promise<string[]>(resolve => { read = resolve; });
  const session: AgentSession = await AgentSession.start({ ...catalog, stream(model, context, options) {
    if (options?.sessionId !== mainId) {
      started++;
      return reply(model, `import asyncio, pathlib
while not pathlib.Path(${JSON.stringify(go)}).exists(): await asyncio.sleep(0.02)
await task.finish(dict(status="done", artifact=42, checks=[], remaining=[]))`);
    }
    if (++calls === 1) {
      if (before) for (const text of corrections) session.steer(text);
      return reply(model, ...cells);
    }
    if (calls === 2) {
      read(existsSync(go) ? [] : context.messages.flatMap(m => m.role === "user" && typeof m.content === "string" ? [m.content] : []));
      return reply(model, after);
    }
    return reply(model);
  } }, selector, undefined, { cwd, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; } });
  t.after(() => session.close());
  const turn = session.runTurn("coordonner");
  let texts: string[] = [];
  try {
    // Un arrêt anticipé du tour doit remonter ici, pas boucler.
    let over = false;
    void turn.then(() => { over = true; }, () => { over = true; });
    while (!over && !(started === workers && session.runtime.hasActiveHostRequest)) await delay(10);
    if (!before) {
      await delay(50);
      for (const text of corrections) session.steer(text);
    }
    texts = await Promise.race([seen, delay(READ_MS).then(() => [])]);
  } finally { writeFileSync(go, ""); }
  await turn;
  assert.deepEqual(texts.filter(text => corrections.includes(text)), corrections, "la correction doit être lue pendant que les workers travaillent encore");
  // Aucun worker arrêté : la cellule suivante a reçu toutes les remises.
  const last = session.agent.state.messages.findLast(m => m.role === "toolResult");
  assert.ok(last?.role === "toolResult" && !last.isError, JSON.stringify(last?.content));
}

const spawn = 'h = await task.spawn("observer")';
const pair = 'a = await task.spawn("premier")\nb = await task.spawn("second")';

test("Une correction interrompt task.wait sans arrêter le worker", { timeout: 30_000 }, t =>
  steerWhileWaiting(t, { cells: [`${spawn}\nawait task.wait(h)`], workers: 1 }));

test("Une correction interrompt task.run sans arrêter le worker", { timeout: 30_000 }, t =>
  steerWhileWaiting(t, { cells: ['await task.run("observer")'], workers: 1 }));

test("Une correction interrompt wait_any sans arrêter le worker ni le processus", { timeout: 30_000 }, t =>
  steerWhileWaiting(t, { cells: [`j = await process.start("sleep 60")\n${spawn}\nawait wait_any(j, h)`], workers: 1,
    after: "assert (await j.status()).running\nawait j.stop()\nassert (await task.wait(h)).artifact == 42" }));

test("Une correction interrompt des attentes en boucle ou groupées", { timeout: 60_000 }, async t => {
  await steerWhileWaiting(t, { cells: [`${pair}\nfor h in (a, b): await task.wait(h)`], workers: 2 });
  await steerWhileWaiting(t, { cells: [`import asyncio\n${pair}\nawait asyncio.gather(task.wait(a), task.wait(b))`], workers: 2 });
});

test("Une correction libère aussi les attentes suivantes du même lot", { timeout: 30_000 }, t =>
  steerWhileWaiting(t, { cells: [`${pair}\nawait task.wait(a)`, "await task.wait(b)"], workers: 2 }));

test("Deux corrections rapprochées sont lues ensemble", { timeout: 30_000 }, t =>
  steerWhileWaiting(t, { cells: [`${spawn}\nawait task.wait(h)`], workers: 1, corrections: ["Première", "Seconde"] }));

test("Une correction reçue avant l'attente empêche de bloquer", { timeout: 30_000 }, t =>
  steerWhileWaiting(t, { cells: [`${spawn}\nawait task.wait(h)`], workers: 1, before: true }));

test("Une correction en file ne masque pas la remise d'un worker déjà fini", { timeout: 30_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-steer-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  let mainId: string | undefined, calls = 0;
  const session: AgentSession = await AgentSession.start({ ...catalog, stream(model, _context, options) {
    if (options?.sessionId !== mainId) return reply(model, 'await task.finish(dict(status="done", artifact=42, checks=[], remaining=[]))');
    if (++calls > 1) return reply(model);
    session.steer("Réduire le périmètre");
    return reply(model, `import asyncio
${spawn}
while (await task.collect(h)).status == "running": await asyncio.sleep(0.02)
assert (await task.wait(h)).artifact == 42`);
  } }, selector, undefined, { cwd, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; } });
  t.after(() => session.close());
  await session.runTurn("coordonner");
  const [result] = session.agent.state.messages.filter(m => m.role === "toolResult");
  assert.ok(result?.role === "toolResult" && !result.isError, JSON.stringify(result?.content));
});

test("task.steer interrompt aussi l'attente d'un manager", { timeout: 30_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-steer-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const go = join(cwd, "go"), busy = join(cwd, "busy"), seen = join(cwd, "seen");
  const wait = (file: string) => `import asyncio, pathlib\nwhile not pathlib.Path(${JSON.stringify(file)}).exists(): await asyncio.sleep(0.02)`;
  const finish = 'await task.finish(dict(status="done", artifact=42, checks=[], remaining=[]))';
  const ids = new Map<string | undefined, string>();
  let main = 0, manager = 0, read = false;
  const session: AgentSession = await AgentSession.start({ ...catalog, stream(model, context, options) {
    const id = ids.get(options?.sessionId);
    if (id === "main") return ++main > 1 ? reply(model) : reply(model, `h = await task.spawn("manager")
${wait(busy)}
await asyncio.sleep(0.2)
await task.steer(h, "Réduire le périmètre")
for _ in range(${READ_MS / 20}):
    if pathlib.Path(${JSON.stringify(seen)}).exists(): break
    await asyncio.sleep(0.02)
pathlib.Path(${JSON.stringify(go)}).touch()
assert (await task.wait(h)).artifact == 42`);
    if (id === "child:1") {
      if (++manager === 1) return reply(model, 'await task.run("feuille")');
      read = !existsSync(go) && JSON.stringify(context.messages).includes("Réduire le périmètre");
      writeFileSync(seen, "");
      return reply(model, `await task.wait()\n${finish}`);
    }
    writeFileSync(busy, "");
    return reply(model, `${wait(go)}\n${finish}`);
  } }, selector, undefined, { cwd, onAgent(agent, id) { ids.set(agent.sessionId, id); } });
  t.after(() => session.close());
  await session.runTurn("coordonner");
  const result = session.agent.state.messages.find(m => m.role === "toolResult");
  assert.ok(result?.role === "toolResult" && !result.isError, JSON.stringify(result?.content));
  assert.ok(read, "la correction doit être lue pendant que la feuille travaille encore");
});

test("Une correction laisse vivre les attentes d'une cellule déjà finie", { timeout: 30_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-steer-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const go = JSON.stringify(join(cwd, "go"));
  let mainId: string | undefined, calls = 0, during = 0;
  const cells = [
    `import asyncio, pathlib
${spawn}
suite = asyncio.create_task(task.wait(h))
await asyncio.sleep(0.2)`,
    "await asyncio.sleep(0.2)\nassert not suite.done()",
    `pathlib.Path(${go}).touch()\nassert (await suite).artifact == 42`,
  ];
  const session: AgentSession = await AgentSession.start({ ...catalog, stream(model, _context, options) {
    if (options?.sessionId !== mainId) return reply(model, `import asyncio, pathlib
while not pathlib.Path(${go}).exists(): await asyncio.sleep(0.02)
await task.finish(dict(status="done", artifact=42, checks=[], remaining=[]))`);
    // Une première correction entre deux cellules, une seconde pendant la cellule 2.
    if (++calls === 2) session.steer("Réduire le périmètre");
    const code = cells.shift();
    return code ? reply(model, code) : reply(model);
  } }, selector, undefined, { cwd, onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; },
    onTrace(event) { if (event.type === "cell_start" && event.agentId === "main" && calls === 2) { during++; session.steer("Ajouter un exemple"); } } });
  t.after(() => session.close());
  await session.runTurn("coordonner");
  assert.equal(during, 1);
  const results = session.agent.state.messages.filter(m => m.role === "toolResult");
  assert.equal(results.length, 3);
  for (const m of results) assert.equal(m.isError, false, JSON.stringify(m.content));
});

test("Une correction libère repl.wait et laisse la cible active", { timeout: 10000 }, async t => {
  let step = 0, id = "", corrected = false;
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    if (++step === 1) return reply(model, "import asyncio\ngate=asyncio.Event()\nawait gate.wait()\nprint('saved')");
    if (step === 2) return reply(model, `print('before wait')
try:
    await repl.wait("${id}")
except Exception:
    print('caught failure')
print('after wait')`);
    if (step === 3) {
      corrected = JSON.stringify(context.messages).includes("nouvelle priorité");
      return reply(model, `gate.set()\nassert (await repl.wait("${id}")).stdout.strip()=='saved'`);
    }
    return reply(model);
  } }, selector, undefined, { onTrace(e) {
    if (e.type === "cell_start" && String(e.code).includes("gate=asyncio")) {
      id = String(e.cellId);
      setTimeout(() => session.runtime.background(id), 80);
    }
    if (e.type === "runtime_event" && (e.event as any).data?.type === "repl.wait" && step === 2)
      setTimeout(() => session.steer("nouvelle priorité"), 30);
  } });
  t.after(() => session.close());
  await session.runTurn("attendre");
  assert.ok(corrected);
  const wait = session.agent.state.messages.filter(m => m.role === "toolResult")[1]!;
  assert.equal(wait.isError, false);
  const text = JSON.stringify(wait.content);
  assert.match(text, /status=wait_interrupted/);
  assert.match(text, /before wait/);
  assert.doesNotMatch(text, /caught failure|after wait|Traceback|RuntimeError/);
  const result = session.agent.state.messages.findLast(m => m.role === "toolResult");
  assert.ok(result?.role === "toolResult" && !result.isError, JSON.stringify(result));
  assert.equal(session.runtime.hasActiveHostRequest, false);
});
