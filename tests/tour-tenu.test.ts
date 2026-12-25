// Tour tenu : après une réponse libre du principal, son tour reste ouvert tant que ses workers travaillent.
// Un message, une réponse, un clic ou la remise d'un worker le rappelle. Vrais noyaux Python, modèle scripté.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { SessionLog } from "../src/session-log.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import type { Turn } from "../src/turn.ts";
import { TeamMailbox } from "../src/team-mailbox.ts";
import { WIDGET_WAKE_INTERVAL_MS } from "../src/widgets.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test" });
const selector = "openai/gpt-6.3-astra";
const slow = { timeout: 30_000 };
/** Un pas du principal : une réponse libre, une cellule, ou ce qui se décide au moment de l'appel. */
type Step = string | { code: string } | (() => string | { code: string });
let seq = 0;

function reply(model: Parameters<StreamFn>[0], step: string | { code: string }) {
  const stream = createAssistantMessageEventStream();
  const reason = typeof step === "string" ? "stop" as const : "toolUse" as const;
  const message: AssistantMessage = { role: "assistant", api: model.api, model: model.id, provider: model.provider,
    content: typeof step === "string" ? [{ type: "text", text: step }] : [{ type: "toolCall", id: "t" + ++seq, name: "python_repl", arguments: step }],
    stopReason: reason, timestamp: Date.now(),
    usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  stream.push({ type: "done", message, reason });
  stream.end();
  return stream;
}

const finish = (artifact = "42") => `await task.finish(dict(status="done", artifact=${artifact}, checks=[], remaining=[]))`;
const spawn = { code: 'h = await task.spawn("observer", name="analyste")' };
const collect = { code: 'r = await task.collect("analyste")\nassert r.artifact == 42, r' };

/** `main` : les pas du principal, un par appel. Les workers jouent la cellule `worker` (« panne » : leur modèle échoue, « panne-fragile » : seulement pour la mission « échouer »), par défaut une attente de la porte. */
async function rig(t: TestContext, main: Step[], { worker, cwd = mkdtempSync(join(tmpdir(), "octave-tenu-")), options = {} }:
  { worker?: string; cwd?: string; options?: Partial<SessionOptions> } = {}) {
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const gates = mkdtempSync(join(tmpdir(), "octave-tenu-porte-"));
  t.after(() => rmSync(gates, { recursive: true, force: true }));
  const go = join(gates, "go"), steps = [...main];
  const wait = `import asyncio, pathlib\nwhile not pathlib.Path(${JSON.stringify(go)}).exists(): await asyncio.sleep(0.02)`;
  /** Contexte de chaque appel du principal, et fin de chaque worker. */
  const seen: string[] = [], settled: string[] = [];
  let mainId: string | undefined;
  const session: AgentSession = await AgentSession.start({ ...catalog, stream(model, context, request) {
    const history = JSON.stringify(context.messages);
    // Une branche garde l'identifiant de session du principal, pour son cache : seul son avis la distingue.
    if (request?.sessionId !== mainId || history.includes("Fork: This conversation continues")) {
      if (worker === "panne" || worker === "panne-fragile" && history.includes("échouer")) throw new Error("panne du worker");
      return reply(model, { code: worker && worker !== "panne-fragile" ? worker : `${wait}\n${finish()}` });
    }
    seen.push(history);
    const step = steps.shift() ?? "appel imprévu";
    return reply(model, typeof step === "function" ? step() : step);
  } }, selector, undefined, { cwd, resourceDiscovery: "none", ...options,
    onAgent(agent, id) { if (id === "main") mainId = agent.sessionId; },
    onTrace(event) { if (event.type === "agent_settled" && event.agentId !== "main") settled.push(String(event.status)); } });
  t.after(() => session.close());
  let over = false;
  const texts = () => session.agent.state.messages.flatMap(m => m.role === "assistant" && m.stopReason === "stop"
    ? m.content.flatMap(block => block.type === "text" ? [block.text] : []) : []);
  return {
    session, seen, settled, cwd, wait, texts, open: () => writeFileSync(go, ""),
    turn(prompt = "coordonner") {
      over = false;
      const turn = session.runTurn(prompt);
      turn.then(() => { over = true; }, () => { over = true; });
      return turn;
    },
    /** Attend un état du tour. Un tour fini ou trop long rend faux : l'échec est une assertion, jamais un délai. */
    async until(ready: () => boolean, ms = 8000): Promise<boolean> {
      for (const end = Date.now() + ms; !ready(); await delay(10)) if (over || Date.now() > end) return ready();
      return true;
    },
    /** Le principal a donné cette réponse et son tour est toujours ouvert, sans nouvel appel du modèle. */
    async held(text: string): Promise<void> {
      await this.until(() => texts().includes(text));
      const calls = seen.length;
      await delay(150);
      assert.ok(!over && texts().at(-1) === text && seen.length === calls, "le tour doit rester ouvert après la réponse, sans appel du modèle");
    },
  };
}

test("Une question reçoit sa réponse pendant le travail, puis la remise rappelle le principal", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens", "391", collect, "prêt"]);
  const turn = r.turn();
  await r.held("je vous préviens");
  r.session.steer("17 × 23 ?");
  await r.held("391");
  assert.match(r.seen.at(-1)!, /17 × 23/);
  assert.deepEqual(r.settled, [], "le worker continue pendant la discussion");
  r.open();
  assert.equal(await turn, "prêt");
  assert.match(r.seen[3]!, /\[Worker analyste finished/);
  assert.doesNotMatch(r.seen[4]!, /\[Worker analyste finished/, "la remise n'est annoncée qu'une fois");
  assert.deepEqual([r.texts(), r.settled, r.seen.length], [["je vous préviens", "391", "prêt"], ["done"], 5]);
});

test("Une remise arrivée avant la réponse, mais non lue, n'est pas perdue", slow, async t => {
  const r: Awaited<ReturnType<typeof rig>> = await rig(t, [spawn, { code: 'import asyncio\nwhile (await task.list())[0].status == "running": await asyncio.sleep(0.02)' }, "sans l'avoir lue", collect, "lue"],
    { worker: finish() });
  assert.equal(await r.turn(), "lue");
  assert.match(r.seen[3]!, /\[Worker analyste finished/);
});

test("Une remise déjà lue ne rappelle pas le principal", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}
assert (await task.wait(h)).artifact == 42
assert (await task.run("observer", name="direct")).artifact == 42
winner, value = await wait_any(await task.spawn("observer", name="premier"))
assert value.artifact == 42` }, "fini"], { worker: finish() });
  assert.equal(await r.turn(), "fini");
  assert.equal(r.seen.length, 2);
});

test("Une remise lue par une tâche d'arrière-plan rappelle quand même le principal", slow, async t => {
  const r = await rig(t, [{ code: 'import asyncio\nbg = asyncio.create_task(task.run("observer", name="analyste"))\nwhile not await task.list(): await asyncio.sleep(0.02)' },
    "je vous préviens", { code: "assert (await bg).artifact == 42" }, "prêt"]);
  const turn = r.turn();
  await r.held("je vous préviens");
  r.open();
  assert.equal(await turn, "prêt");
  assert.match(r.seen[2]!, /\[Worker analyste finished/);
});

test("wait_any ne marque comme lue que la remise qu'il rend", slow, async t => {
  const r = await rig(t, [{ code: `import asyncio
a, b = await task.spawn("observer", name="premier"), await task.spawn("observer", name="second")
while any(row.status == "running" for row in await task.list()): await asyncio.sleep(0.02)
e = await wait_any(a, b)
assert e.result.artifact == 42
print("rendu:", e.source.name)` }, "un seul lu", "l'autre annoncé"], { worker: finish() });
  assert.equal(await r.turn(), "l'autre annoncé");
  // Le noyau du second peut fermer avant celui du premier : l'ordre est libre.
  const [, returned] = /rendu: (premier|second)/.exec(r.seen[2]!)!;
  assert.deepEqual([...r.seen[2]!.matchAll(/\[Worker (\w+) finished/g)].map(m => m[1]), [returned === "premier" ? "second" : "premier"]);
});

test("wait_any rend la remise obtenue, même si le worker est relancé aussitôt", slow, async t => {
  const r = await rig(t, [{ code: `import asyncio
h = await task.spawn("observer", name="analyste", keep=True)
async def again():
    await task.wait(h)
    await task.follow_up(h, "encore")
bg = asyncio.create_task(again())
e = await wait_any(h)
await bg
print("rendu:", e.result.status, e.result.artifact)` }, "relancé", "fini"], { worker: finish() });
  assert.equal(await r.turn(), "fini");
  assert.match(r.seen[1]!, /rendu: done 42/);
});

test("Un worker annulé par un widget reste annoncé au principal", slow, async t => {
  const r = await rig(t, [{ code: `import asyncio
h = await task.spawn("observer", name="analyste", keep=True)
while (await task.list())[0].status == "running": await asyncio.sleep(0.02)
cancelled = asyncio.Event()
w = await ui.show("<b>ok</b>", title="Choix")
@w.on("stop")
async def stop(e):
    await task.cancel(h)
    cancelled.set()
await asyncio.wait_for(cancelled.wait(), 8)` }, "je n'ai rien lu", "annoncé"], { worker: finish(), options: { widgets: true } });
  r.session.widgets!.connect(() => {}, () => {});
  const turn = r.turn();
  // Le clic est répété : le premier peut précéder l'inscription du gestionnaire.
  await r.until(() => {
    const [shown] = r.session.widgets!.list();
    if (shown && !r.settled.length) r.session.widgets!.deliver(shown.id, "stop", null, true);
    return r.settled.length > 0;
  });
  assert.equal(await turn, "annoncé");
  assert.match(r.seen[2]!, /\[Worker analyste finished/);
});

test("Un worker lancé pendant l'attente rappelle à sa fin, sans accumuler d'attentes", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}
import asyncio
async def later():
    await asyncio.sleep(0.6)
    await task.spawn("échouer", name="fragile")
bg = asyncio.create_task(later())` }, "je vous préviens", "le second a fini", "le premier aussi"], { worker: "panne-fragile" });
  const turn = r.turn();
  await r.held("je vous préviens");
  await r.held("le second a fini");
  assert.match(r.seen[2]!, /\[Worker fragile finished/);
  assert.equal((r.session as unknown as { turn: Turn }).turn.events.size, 1);
  r.open();
  assert.equal(await turn, "le premier aussi");
  assert.equal((r.session as unknown as { turn: Turn }).turn.events.size, 0);
});

test("Un worker gardé puis annulé ne rappelle pas le principal", slow, async t => {
  const r = await rig(t, [{ code: 'h = await task.spawn("observer", name="analyste", keep=True)\nimport asyncio\nwhile (await task.list())[0].status == "running": await asyncio.sleep(0.02)\nawait task.cancel(h)' }, "fini"],
    { worker: finish() });
  assert.equal(await r.turn(), "fini");
  assert.equal(r.seen.length, 2);
});

test("Une annonce interrompue avant sa lecture ne passe pas au tour suivant", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens", "suite"]);
  const turn = r.turn();
  turn.catch(() => {});
  await r.held("je vous préviens");
  const stop = r.session.agent.subscribe(event => { if (event.type === "turn_start") { stop(); r.session.interrupt(); } });
  r.open();
  await assert.rejects(turn, /Turn interrupted/);
  assert.equal(await r.turn("et après ?"), "suite");
  assert.doesNotMatch(r.seen.at(-1)!, /\[Worker analyste finished/);
});

test("Un worker relancé rappelle de nouveau le principal", slow, async t => {
  const r = await rig(t, [{ code: 'h = await task.spawn("observer", name="analyste", keep=True)\nawait task.wait(h)\nawait task.follow_up(h, "encore")' }, "relancé", collect, "relu"],
    { worker: finish() });
  assert.equal(await r.turn(), "relu");
  assert.match(r.seen[2]!, /\[Worker analyste finished/);
});

test("Un worker gardé au repos ne retient pas le tour", slow, async t => {
  const r = await rig(t, [{ code: 'h = await task.spawn("observer", name="analyste", keep=True)' }, "je vous préviens", "déjà prévenu"], { worker: finish() });
  assert.equal(await r.turn(), "déjà prévenu");
  assert.equal(r.seen.length, 3);
  assert.equal((r.seen[2]!.match(/\[Worker analyste finished/g) ?? []).length, 1);
});

test("Deux workers, dont un en échec, rappellent chacun le principal", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}\nh2 = await task.spawn("échouer", name="fragile")` }, "je vous préviens", "l'un a échoué", "l'autre a réussi"],
    { worker: "panne-fragile" });
  const turn = r.turn();
  await r.held("l'un a échoué");
  assert.match(r.seen[2]!, /\[Worker fragile finished/);
  assert.doesNotMatch(r.seen[2]!, /\[Worker analyste finished/);
  r.open();
  assert.equal(await turn, "l'autre a réussi");
  assert.match(r.seen[3]!, /\[Worker analyste finished/);
  assert.deepEqual([r.settled, r.seen.length], [["error", "done"], 4]);
});

test("Un worker en échec rappelle le principal", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens", "il a échoué"], { worker: "panne" });
  assert.equal(await r.turn(), "il a échoué");
  assert.deepEqual(r.settled, ["error"]);
  assert.match(r.seen[2]!, /\[Worker analyste finished/);
});

test("Une demande /btw, une réponse et un clic de widget rappellent le principal pendant l'attente", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}\nq = await user.ask("Continuer ?")\nw = await ui.show("<b>ok</b>", title="Choix", wake=["choix"])` },
    "j'attends", "btw lu", "réponse lue", "clic lu", "prêt"], { options: { widgets: true } });
  r.session.user.connect(() => {}, true);
  r.session.widgets!.connect(() => {}, () => {});
  const turn = r.turn();
  await r.held("j'attends");
  r.session.btwInbox.send("aparté", "Où en es-tu ?", { reply: true });
  await r.held("btw lu");
  assert.match(r.seen.at(-1)!, /Où en es-tu/);
  r.session.user.answer("q1", "oui");
  await r.held("réponse lue");
  assert.match(r.seen.at(-1)!, /User answer available · q1/);
  r.session.widgets!.deliver(r.session.widgets!.list()[0]!.id, "choix", null, true);
  await r.held("clic lu");
  assert.deepEqual(r.settled, []);
  r.open();
  assert.equal(await turn, "prêt");
});

test("Interrompre pendant l'attente arrête les workers et laisse la session utilisable", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens", "suite"]);
  const turn = r.turn();
  turn.catch(() => {});
  await r.held("je vous préviens");
  r.session.interrupt();
  await assert.rejects(turn, /Turn interrupted/);
  assert.deepEqual(r.settled, ["cancelled"]);
  assert.equal(await r.turn("et après ?"), "suite");
});

test("Fermer la session pendant l'attente arrête les workers", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens"]);
  const turn = r.turn();
  turn.catch(() => {});
  await r.held("je vous préviens");
  await r.session.close();
  await assert.rejects(turn);
  assert.deepEqual(r.settled, ["cancelled"]);
});

test("La réponse donnée avant l'attente est déjà sauvegardée pour la reprise", slow, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-tenu-reprise-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { directory, identity } = new SessionLog({ root, mode: "chat", model: selector, environment: {} });
  const r = await rig(t, [spawn, "je vous préviens", "prêt"], { options: { resumeSave: { directory, sessionId: identity.sessionId } } });
  const turn = r.turn();
  await r.held("je vous préviens");
  const saved = () => readdirSync(directory, { recursive: true, withFileTypes: true })
    .some(file => file.isFile() && readFileSync(join(file.parentPath, file.name), "utf8").includes("je vous préviens"));
  assert.ok(await r.until(saved), "le point de reprise contient la réponse");
  r.open();
  assert.equal(await turn, "prêt");
});

test("Une branche isolée se fusionne après une réponse", slow, async t => {
  const cwd = repository();
  const r = await rig(t, [{ code: 'h = await task.fork("modifier", workspace="isolated")' }, "je fusionnerai", { code: "await task.wait(h)\nawait task.merge(h)" }, "fusionné"],
    { cwd, worker: `open("a.txt", "w").write("deux\\n")\n${finish()}` });
  assert.equal(await r.turn(), "fusionné");
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "deux\n");
});

test("La relecture demandée avant la fin attend la dernière réponse", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}\nawait reminder.before("finish", message="RELIRE LE BILAN")` }, "je vous préviens", "prêt", "relu"]);
  const turn = r.turn();
  await r.held("je vous préviens");
  r.open();
  assert.equal(await turn, "relu");
  assert.deepEqual(r.seen.map(context => /RELIRE LE BILAN/.test(context.split('"role":"toolResult"').at(-1)!)), [false, false, false, true]);
});

test("Sans appel restant, la réponse est rendue sans attendre", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens"], { options: { maxModelCalls: 2 } });
  assert.equal(await r.turn(), "je vous préviens");
  assert.deepEqual(r.settled, ["cancelled"]);
});

test("task.finish du principal n'attend pas les workers", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}\n${finish('"x"')}` }]);
  assert.equal(JSON.parse(await r.turn()).artifact, "x");
  assert.deepEqual(r.settled, ["cancelled"]);
});

test("Une commande ponctuelle rend la réponse donnée après la remise", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens", collect, "prêt"], { worker: finish() });
  assert.equal(await r.session.run("coordonner"), "prêt");
  assert.deepEqual(r.settled, ["done"]);
});

const asks = `import asyncio
await team.send("main", "A ou B ?")
while not await team.messages(unread=True): await asyncio.sleep(0.02)
${finish()}`;
const teamed = { code: 'h = await task.spawn("observer", name="analyste", team_brief="choisir")' };

test("Un worker qui attend une réponse du principal le rappelle", slow, async t => {
  const r = await rig(t, [teamed, "je vous préviens", { code: 'assert (await team.messages(unread=True))[0].text == "A ou B ?"\nawait team.send(h, "A")' }, "répondu", "prêt"], { worker: asks });
  assert.equal(await r.turn(), "prêt");
  assert.match(r.seen[2]!, /\[Team inbox\] 1 unread message/);
  assert.deepEqual([r.settled, r.seen.length], [["done"], 5]);
});

test("Un message déjà annoncé ne rappelle pas ; le suivant, si", slow, async t => {
  const r = await rig(t, [teamed, "je vous préviens", "vu, pas lu", "vu deux fois", "fini", "relu"], { worker: `import asyncio
await team.send("main", "un")
while len((await team.messages(unread=True))) == 0: await asyncio.sleep(0.02)
await team.send("main", "deux")
while len((await team.messages(unread=True))) == 0: await asyncio.sleep(0.02)
${finish()}` });
  const turn = r.turn();
  const reply = () => {
    const { mailbox, workers } = (r.session as unknown as { turn: Turn }).turn;
    const [child] = workers.values();
    mailbox.handle("main", [{ id: child!.id, name: "analyste", status: "running", brief: null }], false, { type: "team.send", to: child!.id, text: "ok" });
  };
  await r.held("vu, pas lu");
  reply();
  await r.held("vu deux fois");
  assert.match(r.seen[3]!, /\[Team inbox\] 2 unread message/);
  reply();
  // Messages jamais lus : la relecture de fin de tour demande un dernier appel.
  assert.equal(await turn, "relu");
  assert.equal(r.seen.length, 6);
});

test("Sans avis d'équipe, un message ne rappelle pas le principal", slow, async t => {
  const r = await rig(t, [teamed, "je vous préviens", "prêt"], { worker: `await team.send("main", "un")\nimport asyncio\nawait asyncio.sleep(0.8)\n${finish()}`, options: { teamReminderEvery: 0 } });
  assert.equal(await r.turn(), "prêt");
  assert.equal(r.seen.length, 3);
});

test("Un lancement encore en admission retient le tour", slow, async t => {
  let admit!: () => void;
  const admitted = new Promise<void>(resolve => { admit = resolve; });
  const routing = { config: { learning: false }, history: {}, checkInherited: async () => {},
    select: async () => { await admitted; return { selector, routing: { mode: "automatic", reason: "test" } }; } } as unknown as SessionOptions["routing"];
  const r = await rig(t, [{ code: 'import asyncio\nbg = asyncio.create_task(task.run("observer", name="analyste"))\nawait asyncio.sleep(0.1)' }, "je vous préviens", "prêt"],
    { worker: finish(), options: { routing } });
  const turn = r.turn();
  await r.held("je vous préviens");
  admit();
  assert.equal(await turn, "prêt");
  assert.deepEqual(r.settled, ["done"]);
});

test("Un lancement refusé pendant l'attente laisse finir le tour", slow, async t => {
  let refuse!: () => void;
  const refused = new Promise<never>((_, reject) => { refuse = () => reject(new Error("refusé")); });
  refused.catch(() => {});
  const routing = { config: { learning: false }, history: {}, checkInherited: async () => {}, select: () => refused } as unknown as SessionOptions["routing"];
  const r = await rig(t, [{ code: 'import asyncio\nbg = asyncio.create_task(task.run("observer", name="analyste"))\nawait asyncio.sleep(0.1)' }, "je vous préviens"], { options: { routing } });
  const turn = r.turn();
  await r.held("je vous préviens");
  refuse();
  assert.equal(await turn, "je vous préviens");
});

test("Un lancement interrompu en admission ne retient pas le tour suivant", slow, async t => {
  const routing = { config: { learning: false }, history: {}, checkInherited: async () => {}, select: () => new Promise(() => {}) } as unknown as SessionOptions["routing"];
  const r = await rig(t, [{ code: 'import asyncio\nbg = asyncio.create_task(task.run("observer", name="analyste"))\nawait asyncio.sleep(0.1)' }, "je vous préviens", "suite"], { options: { routing } });
  const turn = r.turn();
  turn.catch(() => {});
  await r.held("je vous préviens");
  r.session.interrupt();
  await assert.rejects(turn, /Turn interrupted/);
  assert.equal(await Promise.race([r.turn("et après ?"), delay(5000).then(() => "toujours ouvert")]), "suite");
});

/** Dépôt Git jetable, avec un fichier `a.txt`. */
function repository(): string {
  const cwd = mkdtempSync(join(tmpdir(), "octave-tenu-git-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd });
  writeFileSync(join(cwd, "a.txt"), "un\n");
  git("init", "-q"); git("add", "."); git("commit", "-qm", "départ");
  return cwd;
}

test("Une branche isolée encore en copie retient le tour", slow, async t => {
  const r = await rig(t, [{ code: 'import asyncio\nbg = asyncio.create_task(task.fork("modifier", name="branche", workspace="isolated"))\nawait asyncio.sleep(0.1)' }, "je vous préviens", "prêt"],
    { cwd: repository(), worker: finish() });
  const host = r.session as unknown as { workspaceOperation(run: () => Promise<unknown>): Promise<unknown> };
  const operation = host.workspaceOperation.bind(host);
  let copy!: () => void;
  const copied = new Promise<void>(resolve => { copy = resolve; });
  host.workspaceOperation = async run => { await copied; return operation(run); };
  const turn = r.turn();
  await r.held("je vous préviens");
  copy();
  assert.equal(await turn, "prêt");
  assert.deepEqual(r.settled, ["done"]);
});

test("Python du principal mort pendant l'attente ferme le tour sans appel du modèle", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}\nawait reminder.before("finish", message="RELIRE")` }, "je vous préviens"]);
  const turn = r.turn();
  turn.catch(() => {});
  await r.held("je vous préviens");
  (r.session as unknown as { runtime: { process: { kill(signal: string): void } } }).runtime.process.kill("SIGKILL");
  const closed = await Promise.race([turn.then(() => "rendu", (error: Error) => error.message), delay(8000).then(() => "toujours ouvert")]);
  assert.match(closed, /Python is unavailable/);
  assert.deepEqual([r.settled, r.seen.length], [["cancelled"], 2]);
});

test("Python du principal mort pendant une cellule arrête le tour sans nouvel appel du modèle", slow, async t => {
  const r = await rig(t, [{ code: "import os, signal\nos.kill(os.getpid(), signal.SIGKILL)" }, { code: "1" }, { code: "2" }, "explication perdue"]);
  await assert.rejects(r.turn(), /Python is unavailable/);
  assert.equal(r.seen.length, 1);
});

test("Les clics de widget rappellent le principal avec le même espacement qu'au repos", slow, async t => {
  const click = () => r.session.widgets!.deliver(r.session.widgets!.list()[0]!.id, "choix", null, true);
  const r: Awaited<ReturnType<typeof rig>> = await rig(t, [{ code: `${spawn.code}\nw = await ui.show("<b>ok</b>", title="Choix", wake=["choix"])` },
    "j'attends", () => { click(); return "rafale lue"; }, "clic suivant lu", "prêt"], { options: { widgets: true } });
  r.session.widgets!.connect(() => {}, () => {});
  const turn = r.turn();
  await r.held("j'attends");
  for (let i = 0; i < 4; i++) { click(); await delay(20); }
  // Un cinquième clic arrive pendant la génération, d'autres après : ils attendent l'intervalle.
  await r.held("rafale lue");
  for (let i = 0; i < 3; i++) { click(); await delay(150); }
  await r.held("rafale lue");
  assert.equal(r.seen.length, 3);
  r.open();
  assert.equal(await turn, "clic suivant lu");
  assert.match(r.seen[3]!, /Widget event pending/, "l'appel suivant annonce les clics gardés");
});

test("Un clic gardé rappelle le principal quand l'intervalle est écoulé", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}\nw = await ui.show("<b>ok</b>", title="Choix", wake=["choix"])` }, "j'attends", "clic lu", "prêt"], { options: { widgets: true } });
  const widgets = r.session.widgets!;
  widgets.connect(() => {}, () => {});
  const turn = r.turn();
  await r.held("j'attends");
  (widgets as unknown as { lastWake: number }).lastWake = Date.now() - WIDGET_WAKE_INTERVAL_MS + 1200;
  widgets.deliver(widgets.list()[0]!.id, "choix", null, true);
  await delay(400);
  assert.equal(r.seen.length, 2, "l'intervalle n'est pas écoulé");
  await r.held("clic lu");
  r.open();
  assert.equal(await turn, "prêt");
});

test("Un clic déjà lu par une tâche de fond ne prive pas la rafale suivante de son regroupement", slow, async t => {
  const r = await rig(t, [{ code: `${spawn.code}
import asyncio
w = await ui.show("<b>ok</b>", title="Choix", wake=["choix"])
async def lire():
    while not w.events(): await asyncio.sleep(0.02)
bg = asyncio.create_task(lire())` }, "j'attends", "rafale lue", "prêt"], { options: { widgets: true } });
  const widgets = r.session.widgets!, click = () => widgets.deliver(widgets.list()[0]!.id, "choix", null, true);
  widgets.connect(() => {}, () => {});
  const turn = r.turn();
  await r.held("j'attends");
  click();
  assert.ok(await r.until(() => !widgets.wakePending) && r.seen.length === 2, "lu par la tâche de fond, sans rappel");
  await delay(500);
  for (let i = 0; i < 3; i++) { click(); await delay(20); }
  await r.held("rafale lue");
  assert.equal(/Widget event pending · \S+ \((\d+)/.exec(r.seen[2]!)?.[1], "3");
  r.open();
  assert.equal(await turn, "prêt");
});

test("Un message de l'utilisateur rend au principal son plafond de workers", slow, async t => {
  const r = await rig(t, [spawn, "je vous préviens", { code: 'h2 = await task.spawn("observer", name="second")\nprint("lancé:", h2.name)' }, "deux en cours", "prêt", "prêt"],
    { options: { childLimits: { children: 1, concurrent: 4 } } });
  const turn = r.turn();
  await r.held("je vous préviens");
  r.session.steer("lances-en un second");
  await r.held("deux en cours");
  assert.match(r.seen.at(-1)!, /lancé: second/);
  r.open();
  assert.equal(await turn, "prêt");
});

for (const action of ["merge", "discard"] as const) test(`Une branche réglée par task.${action} ou par l'interface ne rappelle pas le principal`, slow, async t => {
  const fork = 'import asyncio\nh = await task.fork("modifier", name="branche", workspace="isolated")\nwhile (await task.list())[0].status == "running": await asyncio.sleep(0.02)';
  const own = await rig(t, [{ code: `${fork}\nawait task.${action}(h)` }, "réglée"], { cwd: repository(), worker: finish() });
  assert.equal(await own.turn(), "réglée");
  const page: Awaited<ReturnType<typeof rig>> = await rig(t, [() => ({ code: `${fork}\n${page.wait}` }), "réglée"], { cwd: repository(), worker: finish() });
  const turn = page.turn();
  await page.until(() => page.settled.length === 1);
  const id = page.session.branches()[0]?.id;
  await page.session.settleBranch(id!, action, new AbortController().signal);
  page.open();
  assert.equal(await turn, "réglée");
  assert.deepEqual([own.seen.length, page.seen.length], [2, 2]);
});

test("Un message annoncé puis laissé de côté ne rappelle pas quand un autre est lu", () => {
  const mailbox = new TeamMailbox();
  const member = (id: string) => ({ id, name: id, status: "running", brief: "x" });
  const send = (from: string) => mailbox.handle(from, [member("main")], true, { type: "team.send", to: "main", text: "bonjour" });
  send("b");
  assert.equal(mailbox.recall("main"), true);
  assert.equal(mailbox.notice("main")?.kind, "arrival");
  assert.equal(mailbox.recall("main"), false);
  send("a");
  mailbox.handle("main", [member("a"), member("b")], false, { type: "team.messages", peer: "a", unread: true });
  assert.equal(mailbox.recall("main"), false, "il ne reste que le message déjà annoncé");
  send("b");
  assert.equal(mailbox.recall("main"), true);
});

test("Une branche fusionnée par un widget reste annoncée au principal", slow, async t => {
  const r = await rig(t, [{ code: `import asyncio
h = await task.fork("modifier", name="branche", workspace="isolated")
while (await task.list())[0].status == "running": await asyncio.sleep(0.02)
merged = asyncio.Event()
w = await ui.show("<b>ok</b>", title="Choix")
@w.on("fusionner")
async def fusionner(e):
    if merged.is_set(): return
    await task.merge(h)
    merged.set()
await asyncio.wait_for(merged.wait(), 8)
print("fusion faite")` }, "je n'ai rien lu", "annoncée"], { cwd: repository(), worker: finish(), options: { widgets: true } });
  r.session.widgets!.connect(() => {}, () => {});
  const turn = r.turn();
  // Le clic est répété : le premier peut précéder l'inscription du gestionnaire.
  await r.until(() => {
    const [shown] = r.session.widgets!.list();
    if (shown && r.seen.length < 2) r.session.widgets!.deliver(shown.id, "fusionner", null, true);
    return r.seen.length > 1;
  });
  assert.equal(await turn, "annoncée");
  assert.match(r.seen[1]!, /fusion faite/);
  assert.match(r.seen[2]!, /\[Worker branche finished/);
});

test("Une collecte rlm annulée pendant la cellule laisse la remise à annoncer", slow, async t => {
  const r = await rig(t, [{ code: `import asyncio, pathlib
from rlm import rlm
${spawn.code}
pending = asyncio.create_task(rlm.collect("analyste", timeout_ms=10000))
await asyncio.sleep(0)
pending.cancel()
await asyncio.gather(pending, return_exceptions=True)
assert pending.cancelled()
pathlib.Path("go").touch()
while (await task.list())[0].status == "running": await asyncio.sleep(0.02)
await asyncio.sleep(0.1)
print("cancelled")` }, "en attente", "annoncé"], { worker: `import asyncio, pathlib
while not pathlib.Path("go").exists(): await asyncio.sleep(0.02)
${finish()}` });
  const answer = await r.turn();
  assert.match(r.seen[1]!, /\[stdout\]\\ncancelled/);
  assert.equal(answer, "annoncé");
  assert.match(r.seen[2]!, /\[Worker analyste finished/);
});

test("Une admission du REPL embarqué ne retient pas le premier message", slow, async t => {
  let entered!: () => void;
  const routingStarted = new Promise<void>(resolve => { entered = resolve; });
  const routing = { select: () => { entered(); return new Promise(() => {}); } } as unknown as SessionOptions["routing"];
  const r = await rig(t, ["réponse"], { options: { routing } });
  const setup = await r.session.runtime.execute('import asyncio\nbg = asyncio.create_task(task.run("observer"))\nawait asyncio.sleep(0)');
  assert.equal(setup.status, "ok");
  await routingStarted;
  const turn = r.turn();
  try { assert.equal(await Promise.race([turn, delay(3000).then(() => "toujours ouvert")]), "réponse"); }
  finally { r.session.interrupt(); await turn.catch(() => {}); }
});
