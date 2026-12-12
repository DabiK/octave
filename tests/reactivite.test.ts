import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test" });
const selector = "openai/gpt-6.3-astra";
let seq = 0;
function reply(model: Parameters<StreamFn>[0], code?: string) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: code ? [{ type: "toolCall", id: "c" + ++seq, name: "python_repl", arguments: { code } }] : [{ type: "text", text: "fini" }],
    stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
  stream.end();
  return stream;
}
function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "octave-reactif-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Une capture est transmise une seule fois sans recopier ses pixels dans les traces", async t => {
  const image = resolve("assets/octave-logo.png");
  const traces: unknown[] = [];
  const seen: string[] = [];
  const stream: StreamFn = (model, context, opts) => {
    const images = context.messages.flatMap(m => m.role === "toolResult" ? m.content.filter(p => p.type === "image") : []);
    seen.push(images.map(i => i.mimeType).join());
    if (images.length) void opts?.onPayload?.({ input: [{ image_url: "data:image/png;base64," + images[0]!.data }] }, model);
    return reply(model, [`print("logo")\nawait repl.image(${JSON.stringify(image)})`, "print(2)"][seen.length - 1]);
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd: folder(t), onTrace: e => traces.push(e) });
  await session.run("observer");
  assert.deepEqual(seen, ["", "image/png", ""]);
  assert.ok(!JSON.stringify([traces, session.agent.state.messages, session.runtime.captureHistory()]).includes(readFileSync(image).toString("base64").slice(0, 100)));
});

test("Un processus traverse les cellules et notifie sa fin une seule fois", async t => {
  const dir = folder(t);
  const scripts = [
    `job = await process.start("echo actif; while [ ! -f go ]; do sleep 0.02; done; echo terminé; exit 7")
await job.notify_on_exit()
assert (await job.status())['running']`,
    `from pathlib import Path
import asyncio
try:
    await job.wait(timeout=0.01)
    assert False
except TimeoutError: pass
Path("go").touch()
assert (await job.wait(timeout=4)).exit_code == 7
assert 'terminé' in await job.tail(1)
assert len(await process.list()) == 1`,
    `autre = await process.start("sleep 60")
await autre.stop()
assert not (await autre.status())['running']`,
  ];
  const notices: boolean[] = [];
  const session = await AgentSession.start({ ...catalog, stream: (model, context) => {
    notices.push(JSON.stringify(context.messages).includes("[Processus terminé"));
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: dir });
  await session.run("tester");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.deepEqual(notices, [false, false, true, false]);
});

test("Un parent réoriente et arrête ses workers dans des dossiers distincts", async t => {
  const dir = folder(t), other = folder(t);
  writeFileSync(join(other, "AGENTS.md"), "InstructionDuWorker");
  let main = 0, child = 0;
  const scripts = [
    `h = await task.spawn("observer", cwd=${JSON.stringify(other)})
await task.steer(h, "nouveau périmètre")
r = await task.wait(h)
assert r.artifact == 42, r
s = await task.spawn("long")
await task.cancel(s)
assert (await task.collect(s)).status == "cancelled"`
  ];
  const session = await AgentSession.start({ ...catalog, stream: (model, ctx) => {
    if (JSON.stringify(ctx.messages).includes("InstructionDuWorker")) {
      child++;
      assert.ok(JSON.stringify(ctx.messages).includes("nouveau périmètre"));
      return reply(model, `from pathlib import Path
Path('preuve').write_text('ok')
await task.finish(dict(status='done', artifact=42, checks=[], remaining=[]))`);
    }
    main++;
    return reply(model, scripts.shift());
  } }, selector, undefined, { cwd: dir, maxModelCalls: 3 });
  await session.run("parent");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.equal(main, 2);
  assert.equal(child, 1);
  assert.equal(readFileSync(join(other, "preuve"), "utf8"), "ok");
});

test("Une relance explicite retrouve le Python du worker pendant la demande", async t => {
  let step = 0;
  const script = [
    `h = await task.spawn("première étape", keep=True)
r = await task.wait(h)
assert r.artifact == 40, r
await task.follow_up(h, "ajouter deux")
r = await task.wait(h)
assert r.artifact == 42, r`,
    `valeur = 40
await task.finish(dict(status="done", artifact=valeur, checks=[], remaining=[]))`,
    `assert await task.request() == "ajouter deux"
await task.finish(dict(status="done", artifact=valeur+2, checks=[], remaining=[]))`
  ];
  const session = await AgentSession.start({ ...catalog, stream: model => reply(model, script[step++]) }, selector, undefined, { cwd: folder(t), maxModelCalls: 3 });
  await session.run("parent");
  for (const m of session.agent.state.messages) if (m.role === "toolResult") assert.equal(m.isError, false, JSON.stringify(m.content));
  assert.equal(step, 4);
});

test("Un modèle texte et un fichier invalide produisent une erreur récupérable", async t => {
  const cwd = folder(t);
  writeFileSync(join(cwd, "faux.png"), "texte");
  for (const vision of [true, false]) {
    let step = 0;
    const session = await AgentSession.start({ ...catalog,
      resolve: (...args) => ({ ...catalog.resolve(...args), input: vision ? ["text", "image"] : ["text"] }),
      stream: (model, ctx) => {
        if (!step++) return reply(model, "await repl.image('faux.png')");
        const last = ctx.messages.at(-1);
        assert.ok(last?.role === "toolResult" && last.isError);
        assert.match(JSON.stringify(last.content), vision ? /non reconnu/ : /ne prend pas en charge/);
        return reply(model);
      }
    }, selector, undefined, { cwd });
    await session.run("vision");
    assert.equal(step, 2);
  }
});

test("La fermeture du Python arrête une commande encore active", async t => {
  const session = await AgentSession.start(catalog, selector, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  const launch = await session.runtime.execute("j = await process.start('sleep 90')\nprint(j.pid)");
  const pid = Number(launch.stdout);
  assert.ok(Number.isInteger(pid) && pid > 1);
  process.kill(pid, 0);
  await session.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("La capture reste visible si une correction coïncide avec une compaction", async t => {
  const capture = JSON.stringify(resolve("assets/octave-logo.png"));
  let calls = 0, summaries = 0;
  const session = await AgentSession.start({ ...catalog, stream(model, ctx, options) {
    const images = ctx.messages.flatMap(m => m.role === "toolResult" ? m.content.filter(b => b.type === "image") : []);
    if (options?.sessionId?.endsWith(":compaction")) {
      assert.equal(images.length, 0);
      summaries++;
      return reply(model);
    }
    if (++calls === 1) return reply(model, "print('a'*12000)");
    if (calls === 2) return reply(model, `await compaction.compact()\nawait repl.image(${capture})`);
    assert.equal(images.length, 1);
    assert.ok(ctx.messages.some(m => m.role === "user" && m.content === "Préciser la couleur"));
    return reply(model);
  } }, selector, undefined, {
    cwd: folder(t), resourceDiscovery: "none", subagents: "disabled", maxModelCalls: 5,
    compaction: { directory: folder(t), objective: "Observer", percentages: {}, keepRecentTokens: 150, summaryTokens: 1000 },
    onTrace(e) { if (e.type === "repl_start" && calls === 2) session.steer("Préciser la couleur"); },
  });
  await session.run("inspecter");
  assert.equal(summaries, 1);
  assert.equal(session.compaction?.status().status, "published");
});

test("L’arrêt attend les descendants qui ignorent le premier signal", async t => {
  const session = await AgentSession.start(catalog, selector, undefined, { cwd: folder(t) });
  t.after(() => session.close());
  const result = await session.runtime.execute(`j = await process.start("bash -c 'trap \\"\\" TERM; touch pret; sleep 90' & while [ ! -f pret ]; do sleep 0.02; done")
await j.wait(timeout=3)
assert (await j.status())['running']
await j.stop()
assert not (await j.status())['running']`);
  assert.equal(result.status, "ok", result.error?.traceback.join(""));
});
