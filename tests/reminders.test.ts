import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { Reminders } from "../src/reminders.ts";
import { SharedSpaces } from "../src/shared-space.ts";
import { prompt, oracle } from "../tools/rappels/mission.ts";
import { AgentSession } from "../src/session.ts";
import { createModelAccess } from "../src/models.ts";

const catalog = createModelAccess({ OPENCODE_GO_API_KEY: "test" });
const selector = "opencode-go/deepseek-v4.1-flash";
function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => { stream.push({ type: "done", reason: stopReason, message }); stream.end(); });
  return stream;
}


const cell = (model: Parameters<StreamFn>[0], code: string) => response(model,
  [{ type: "toolCall", id: "c", name: "python_repl", arguments: { code } }], "toolUse");
const stop = (model: Parameters<StreamFn>[0], text = "fini") => response(model, [{ type: "text", text }], "stop");
const finish = (artifact: string) => `await task.finish(dict(status='done', artifact=${artifact}, checks=[], remaining=[]))`;
const marker = "[Personal reminders for this turn";

test("Les rappels passifs suivent une horloge contrôlée et regroupent les échéances manquées", () => {
  let now = 100;
  const r = new Reminders(() => undefined, () => now);
  const api = (op: string, fields: object = {}) => r.handle({ type: "reminder." + op, cell: "c", message: "CI", ...fields }, "c");
  api("every", { minutes: 1, count: 4 });
  api("after", { minutes: 1.5 });
  const cancelled = api("after", { calls: 1 });
  assert.equal(api("cancel", { id: cancelled }), true);
  assert.equal(api("cancel", { id: cancelled }), false);
  now += 59999;
  assert.equal(r.notice(), undefined);
  now += 120001;
  const late = r.notice()!;
  assert.deepEqual(late.kinds, ["minutes", "minutes"]);
  assert.match(late.text, /"occurrences":3/);
  assert.equal(r.notice(), undefined);
  now += 60000;
  assert.deepEqual(r.notice()?.kinds, ["minutes"]);
  assert.deepEqual(api("list"), []);
  assert.equal(r.notice(), undefined);
  for (const bad of [{ minutes: -1 }, { minutes: 0 }, { calls: .1 }, { calls: 1, minutes: 2 }, { calls: true }, { calls: 1, message: " " }])
    assert.throws(() => api("after", bad));
  assert.throws(() => api("every", { minutes: 1 }));
  assert.throws(() => api("before", { event: "autre" }));
  assert.throws(() => api("list", { cell: "ancienne" }));
});

test("Le changement de version vérifie les droits à la création et à la livraison", () => {
  const store = new SharedSpaces();
  store.grant("a", { jobs: "read", flux: "read" });
  store.handle("main", { type: "shared.lots.create", space: "jobs", values: { A: {}, B: {} } });
  const r = new Reminders((space, lot) => store.revision("a", space, lot));
  const watch = (space: string, lot?: string) => r.handle({ type: "reminder.on_change", cell: "c", space, lot, message: "lire" }, "c");
  assert.throws(() => watch("privé"));
  assert.throws(() => watch("private"));
  assert.throws(() => watch("jobs", "zzz"));
  watch("jobs", "A");
  const change = (id: string) => {
    const { transaction } = store.handle("main", { type: "shared.lots.begin", space: "jobs", ids: [id] }) as { transaction: string };
    store.handle("main", { type: "shared.lots.commit", transaction, actions: {}, values: { [id]: { secret: 42 } } });
  };
  change("B");
  assert.equal(r.notice(), undefined);
  change("A");
  const notice = r.notice()!;
  assert.deepEqual(notice.kinds, ["change"]);
  assert.doesNotMatch(notice.text, /secret|42/);
  assert.equal(r.notice(), undefined);
  watch("flux");
  const { transaction } = store.handle("main", { type: "shared.begin", spaces: ["flux"] }) as { transaction: string };
  store.handle("main", { type: "shared.commit", transaction, values: { flux: 4 } });
  store.revoke("a");
  assert.equal(r.notice(), undefined);
});

test("Un rappel survit à la compaction sans compter la synthèse ni polluer le transcript", async t => {
  const directory = mkdtempSync(join(tmpdir(), "octave-rappel-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let calls = 0, summaries = 0;
  const notices: object[] = [];
  const stream: StreamFn = (model, context, options) => {
    const text = JSON.stringify(context.messages);
    if (options?.sessionId?.endsWith(":compaction")) {
      assert.ok(!text.includes(marker));
      summaries++;
      return stop(model, "Passation pour reprendre le travail en cours.");
    }
    calls++;
    assert.equal(text.includes(marker), calls === 3);
    if (calls === 1) return cell(model, `id1 = await reminder.after(calls=2, message='revoir la CI')
id2 = await reminder.after(minutes=1, message='annulé')
assert await reminder.cancel(id2)
assert (await reminder.list())[0]['id'] == id1
print('x'*22000)`);
    if (calls === 2) return cell(model, "await compaction.compact()");
    assert.match(text, /revoir la CI/);
    return stop(model);
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { subagents: "disabled", resourceDiscovery: "none",
    replDisplayChars: 32768, compaction: { directory, objective: "Continuer", thresholdTokens: 6500, keepRecentTokens: 150, summaryTokens: 1000 },
    maxModelCalls: 5, onTrace(e) { if (e.type === "reminder_notice") notices.push(e); } });
  assert.equal(await session.run("tester"), "fini");
  assert.equal(summaries, 1);
  assert.equal(calls, 3);
  assert.equal(notices.length, 1);
  assert.doesNotMatch(JSON.stringify(notices), /revoir la CI/);
  assert.ok(!JSON.stringify(session.agent.state.messages).includes(marker));
});

test("Le contrôle de fin fonctionne une seule fois pour le texte et la remise structurée", async () => {
  for (const plain of [false, true]) {
    let calls = 0;
    const session = await AgentSession.start({ ...catalog, stream(model, context) {
      const n = ++calls;
      const last = JSON.stringify(context.messages.at(-1));
      if (n === 1) return cell(model, "await reminder.before('finish', message='relire')\n" + (plain ? "" : finish("1")));
      if (plain && n === 2) { assert.ok(!last.includes(marker)); return stop(model, "première"); }
      assert.ok(last.includes(marker));
      assert.match(last, /relire/);
      return plain ? stop(model, "finale") : cell(model, finish("2"));
    } }, selector, undefined, { maxModelCalls: 4 });
    const answer = await session.run("faire");
    assert.equal(plain ? answer : JSON.parse(answer).artifact, plain ? "finale" : 2);
    assert.equal(calls, plain ? 3 : 2);
  }
});

test("La remise au plafond reste terminale et les rappels expirent avec la demande", async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    assert.ok(!JSON.stringify(context.messages).includes(marker));
    if (++calls === 1) return cell(model, `await reminder.before('finish', message='relire')
await reminder.after(calls=1,message='ancienne intention')
${finish("1")}`);
    return cell(model, "assert await reminder.list() == []\n" + finish("2"));
  } }, selector, undefined, { maxModelCalls: 1 });
  try {
    assert.equal(JSON.parse(await session.runTurn("une")).artifact, 1);
    assert.equal(JSON.parse(await session.runTurn("deux")).artifact, 2);
    assert.equal(calls, 2);
  } finally { await session.close(); }
});

test("Un worker et un fork ne reçoivent pas les rappels privés du principal", async () => {
  let calls = 0;
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    const message = context.messages.findLast(m => m.role === "user");
    const prompt = typeof message?.content === "string" ? message.content : message?.content?.map(b => b.type === "text" ? b.text : "").join("");
    if (prompt === "principal") {
      if (++calls === 1) return cell(model, `await reminder.after(calls=1,message='principal seul')
await reminder.on_change("flux",message="actualiser")
a = await task.spawn("vierge",access={"flux":"write"})
b = await task.fork("branche")
results = await task.wait([a,b])
assert [r.artifact for r in results] == [7,7], results
print('validé')`);
      const last = JSON.stringify(context.messages.at(-1));
      assert.match(last, /validé/);
      assert.match(last, /principal seul/);
      assert.match(last, /actualiser/);
      return stop(model);
    }
    const last = JSON.stringify(context.messages.at(-1));
    if (last.includes(marker)) {
      assert.ok(!last.includes("principal seul"));
      assert.match(last, /enfant seul/);
      return cell(model, finish("7"));
    }
    return cell(model, `assert not await reminder.list()
await reminder.after(calls=1,message='enfant seul')
${prompt === "vierge" ? "async with shared('flux') as env: env['flux'] = 1" : ""}`);
  } }, selector, undefined, { maxModelCalls: 3 });
  assert.equal(await session.run("principal"), "fini");
  assert.equal(calls, 2);
});

test("Une double remise ne court-circuite pas le rappel et le dernier appel lui reste réservé", async t => {
  const directory = mkdtempSync(join(tmpdir(), "octave-rappel-fin-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let calls = 0, reserved = false;
  const session = await AgentSession.start({ ...catalog, stream(model, context, options) {
    assert.ok(!options?.sessionId?.endsWith(":compaction"));
    if (++calls === 1) return cell(model, "print('x'*22000)");
    if (calls === 2) return cell(model, `await reminder.before('finish',message='fin')
await compaction.compact()
assert not (${finish("1")})['pending']
assert not (${finish("2")})['pending']
print('deux reports')`);
    const last = JSON.stringify(context.messages.at(-1));
    assert.match(last, /deux reports/);
    assert.ok(last.includes(marker));
    return cell(model, finish("3"));
  } }, selector, undefined, { compaction: { directory, objective: "Conclure", thresholdTokens: 20000, keepRecentTokens: 150 },
    replDisplayChars: 32768, maxModelCalls: 3, onTrace(e) { if (e.type === "compaction_refused" && e.reason === "review_reserved") reserved = true; } });
  assert.equal(JSON.parse(await session.run("tester")).artifact, 3);
  assert.equal(calls, 3);
  assert.ok(reserved);
});

test("La boîte et les rappels personnels partagent un seul contrôle de fin", () => {
  const r = new Reminders(() => undefined);
  const before = () => r.handle({ type: "reminder.before", event: "finish", cell: "c", message: "CI" }, "c");
  assert.equal(r.deferFinish(true), false);
  assert.throws(before);
  assert.equal(r.notice(), undefined);
  assert.equal(r.reviewPending, false);
  assert.equal(r.reviewRequested, true);
  r.clear();
  before();
  assert.equal(r.deferFinish(false), true);
  assert.deepEqual(r.notice()?.kinds, ["finish"]);
  assert.equal(r.deferFinish(true), false);
  assert.equal(r.notice(), undefined);
});

test("Un message tardif après un contrôle personnel ne provoque aucun second report", async () => {
  let main = 0;
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    if (JSON.stringify(context.messages).includes("enfant-expéditeur")) {
      return cell(model, "await team.send('main','message tardif')\n" + finish("4"));
    }
    if (++main === 1) return cell(model, "await reminder.before('finish',message='avant la fin')\n" + finish("1"));
    assert.equal(main, 2);
    return cell(model, `h = await task.spawn("enfant-expéditeur", team_brief="transmettre")
r = await task.wait(h)
assert r.artifact == 4, r
${finish("2")}`);
  } }, selector, undefined, { maxModelCalls: 4 });
  assert.equal(JSON.parse(await session.run("tester")).artifact, 2);
  assert.equal(main, 2);
});

test("Sans rappel activé le témoin ne dispose ni du service ni de la façade Python", async () => {
  const session = await AgentSession.start({ ...catalog, stream(model, context) {
    assert.ok(!JSON.stringify(context).includes("reminder.after"));
    return cell(model, `assert "reminder" not in globals()
from harness_reminder import reminder as alias
try:
    await alias.after(calls=1,message="interdit")
    raise AssertionError("création acceptée")
except RuntimeError:
    pass
${finish("True")}`);
  } }, selector, undefined, { reminders: false, maxModelCalls: 1 });
  assert.equal(JSON.parse(await session.run("témoin")).artifact, true);
});

test("La livraison change de spécification avec un worker, une annulation et une compaction", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-r1-local-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  let main = 0, workers = 0, summaries = 0, compacted = false;
  const notices: unknown[] = [];
  const stream: StreamFn = (model, context, options) => {
    if (options?.sessionId?.endsWith(":compaction")) {
      summaries++;
      return stop(model, "Le contrat v2 remplace v1, la preuve du worker est disponible. Finaliser le fichier.");
    }
    const last = JSON.stringify(context.messages.at(-1));
    if (last.includes("calcul-délégué")) {
      workers++;
      return cell(model, `from pathlib import Path
total = sum(i*i for i in range(1,38))
Path("preuve.txt").write_text(str(total))
${finish("total")}`);
    }
    switch (++main) {
      case 1: return cell(model, `import json
from pathlib import Path
h = await task.spawn("calcul-délégué")
Path("brouillon.txt").write_text("v1")
ref = "C17"
ancien = await reminder.after(calls=5,message="v1 obsolète")
await reminder.before("finish",message="Contrôler le contrat v2")
print("trace-" * 2800)`);
      case 2: return cell(model, `Path("brouillon.txt").unlink()
assert await reminder.cancel(ancien)
r = await task.wait(h)
assert r.status == "done", r
await compaction.compact()`);
      case 3:
        assert.ok(compacted);
        return cell(model, `Path("livraison.json").write_text(json.dumps(dict(ref=ref,version=2,total=r.artifact)))
${finish("'provisoire'")}`);
      case 4:
        assert.match(last, /Contrôler le contrat v2/);
        assert.doesNotMatch(last, /v1 obsolète/);
        return cell(model, `assert not await reminder.list()
assert not Path("brouillon.txt").exists()
assert json.loads(Path("livraison.json").read_text())["total"] == int(Path("preuve.txt").read_text())
${finish("'définitive'")}`);
      default: throw new Error("Appel superflu.");
    }
  };
  const session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd, resourceDiscovery: "none", maxDepth: 1,
    maxModelCalls: 12, replDisplayChars: 32768, compaction: { directory: join(cwd, "archive"), objective: "Livrer le décompte final",
      thresholdTokens: 30000, keepRecentTokens: 150, summaryTokens: 1200, maxSummaryChars: 4000 },
    onTrace(e) {
      if (e.type === "compaction_finished") compacted = true;
      if (e.type === "reminder_notice") notices.push(e.kinds);
    } });
  assert.equal(JSON.parse(await session.run(prompt("D"))).artifact, "définitive");
  assert.deepEqual(oracle(cwd), { proof: true, contract: true, removed: true });
  assert.deepEqual([main, workers, summaries], [4,1,1]);
  assert.deepEqual(notices, [["finish"]]);
});
