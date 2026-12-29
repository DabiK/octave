import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { PythonRuntime } from "../src/python-runtime.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";
import { loadResume, WIDGETS_RESUME_MISSING } from "../src/session-resume.ts";
import { MAX_WIDGETS, WidgetBoard } from "../src/widgets.ts";
import type { WidgetFrame, WidgetState } from "../src/widgets.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-seulement", OPENCODE_GO_API_KEY: "test-seulement" });
const selector = "openai/gpt-4.1-mini";
const otherModel = "opencode-go/deepseek-v4.1-flash";
const limit = { timeout: 20_000 };

function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: "toolUse" | "stop" = "stop") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id,
    stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "done", reason: stopReason, message });
  stream.end();
  return stream;
}
const reply = (model: Parameters<StreamFn>[0], text = "OK") => response(model, [{ type: "text", text }], "stop");
const cell = (model: Parameters<StreamFn>[0], code: string, id = "python-1") =>
  response(model, [{ type: "toolCall", name: "python_repl", id, arguments: { code } }], "toolUse");

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-widgets-reprise-"));
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) { try { await close(); } catch { /* déjà fermé */ } }
    rmSync(root, { recursive: true, force: true });
  });
  const load = (id?: string, cwd = process.cwd()) => loadResume(root, cwd, id);
  async function start(stream: StreamFn, options: SessionOptions = {}) {
    const from = options.resume?.transcript;
    const log = new SessionLog({ cwd: options.cwd, root, model: from?.model ?? selector, mode: "chat",
      resumedFrom: from?.sessionId, subagents: options.subagents ?? from?.subagents, environment: {}, secrets: options.secrets });
    let session: AgentSession | undefined;
    const close = async () => { try { await session?.close(); } finally { log.finish("finished"); } };
    cleanup.push(close);
    session = await AgentSession.start({ ...catalog, stream }, from?.model ?? selector, undefined, {
      resourceDiscovery: "none", onAgent: log.onAgent,
      resumeSave: { directory: log.directory, sessionId: log.identity.sessionId }, ...options,
      onTrace(event) { log.onTrace(event); options.onTrace?.(event); } });
    const events = (): SessionEvent[] => readFileSync(log.path, "utf8").trim().split("\n").map(line => JSON.parse(line) as SessionEvent);
    return { session, log, close, events, id: log.identity.sessionId, resumeDir: join(log.directory, "resume") };
  }
  return { root, load, start };
}

async function until(done: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
  assert.ok(done(), "condition jamais atteinte");
}

function generationDir(resumeDir: string) {
  const version = JSON.parse(readFileSync(join(resumeDir, "current.json"), "utf8")).version as string;
  return join(resumeDir, version);
}

test("WidgetBoard sauvegarde et restaure les widgets avec ids, versions et validation, sans onShown", () => {
  let shown = 0;
  const board = new WidgetBoard(() => { shown++; });
  const frames: WidgetFrame[] = [];
  board.connect(frame => frames.push(frame));
  const signal = new AbortController().signal;
  const first = board.handle({ type: "ui.show", html: "<p>a</p>", title: "A", data: { n: 1 }, cell: "cell-1" }, signal) as { id: string };
  const second = board.handle({ type: "ui.show", html: "<p>b</p>", title: "B", data: { n: 2 }, pin: true }, signal) as { id: string };
  board.handle({ type: "ui.update", id: first.id, data: { n: 3 } }, signal);
  const saved = board.saved();
  assert.deepEqual(saved.map(widget => [widget.id, widget.title, widget.version, widget.data]), [
    [first.id, "A", 2, { n: 3 }], [second.id, "B", 1, { n: 2 }],
  ]);
  // Copie profonde : modifier la liste rendue ne touche pas le tableau.
  const copy = board.saved();
  (copy[0]!.data as { n: number }).n = 99;
  copy[0]!.title = "modifié";
  assert.deepEqual(board.list()[0]!.data, { n: 3 });
  assert.equal(board.list()[0]!.title, "A");

  shown = 0;
  const reopened = new WidgetBoard(() => { shown++; });
  const reopenedFrames: WidgetFrame[] = [];
  reopened.connect(frame => reopenedFrames.push(frame));
  const invalid: unknown[] = [
    null, "x", { ...saved[0], id: "mauvais" }, { ...saved[0], html: "   " }, { ...saved[0], title: "x".repeat(121) },
    { ...saved[0], version: 0 }, { ...saved[0], html: "x".repeat(240_001) },
  ];
  const result = reopened.restore([...invalid, ...saved, saved[0]]);
  assert.deepEqual(result, { restored: 2, ignored: invalid.length + 1 }, "invalide et doublon ignorés");
  assert.deepEqual(reopened.list(), board.list(), "mêmes ids, versions, contenus et ordre");
  assert.deepEqual(reopenedFrames, board.list().map(widget => ({ op: "open", widget })), "une trame open par widget repris");
  assert.equal(shown, 0, "aucun widget_shown à la réouverture");

  // La version restaurée est respectée et la limite de widgets s'applique.
  const third = reopened.handle({ type: "ui.update", id: first.id, data: { n: 4 } }, signal) as number;
  assert.equal(third, 3, "la version repart de celle sauvegardée");
  const full = new WidgetBoard();
  const many: WidgetState[] = Array.from({ length: MAX_WIDGETS + 1 }, (_, index) => ({
    id: `w${index + 1}-abcd`, agentId: "main", cellId: null, title: `T${index}`, html: "<p>x</p>", data: null,
    pinned: false, version: 1, createdAt: new Date().toISOString(),
  }));
  assert.deepEqual(full.restore(many), { restored: MAX_WIDGETS, ignored: 1 });
});

test("Les changements de widget appellent le rappel observateur", () => {
  let changes = 0;
  const board = new WidgetBoard();
  board.connect(() => {});
  board.watch(() => { changes++; });
  const signal = new AbortController().signal;
  const { id } = board.handle({ type: "ui.show", html: "<p>x</p>", title: "T" }, signal) as { id: string };
  assert.equal(changes, 1);
  board.handle({ type: "ui.update", id, data: 1 }, signal);
  assert.equal(changes, 2);
  board.handle({ type: "ui.pin", id, on: true }, signal);
  assert.equal(changes, 3);
  board.handle({ type: "ui.listen", id, names: ["clic"] }, signal);
  board.deliver(id, "clic", 1);
  assert.equal(changes, 4, "événement pris par un gestionnaire");
  board.deliver(id, "autre", 1);
  assert.equal(changes, 4, "événement laissé à l'agent");
  board.handle({ type: "ui.wake", id, names: ["clic"] }, signal);
  assert.equal(changes, 5, "noms de réveil changés");
  const restored = new WidgetBoard();
  let restoredChanges = 0;
  restored.watch(() => { restoredChanges++; });
  restored.restore(board.saved());
  assert.equal(restoredChanges, 0, "la réouverture ne compte pas comme un changement");
  board.handle({ type: "ui.close", id }, signal);
  assert.equal(changes, 6);
});

test("WidgetBoard sauvegarde les noms de réveil et de gestionnaires, et restore valide wake sans ignorer", () => {
  const board = new WidgetBoard();
  board.connect(() => {});
  const signal = new AbortController().signal;
  const { id } = board.handle({ type: "ui.show", html: "<p>x</p>", title: "T", wake: ["analyser"] }, signal) as { id: string };
  board.handle({ type: "ui.listen", id, names: ["clic", "autre"] }, signal);
  const saved = board.saved();
  assert.deepEqual(saved[0]!.wake, ["analyser"]);
  assert.deepEqual(saved[0]!.handlers, ["clic", "autre"]);
  const reopened = new WidgetBoard();
  reopened.connect(() => {});
  assert.deepEqual(reopened.restore([{ ...saved[0], wake: ["suite"] }]), { restored: 1, ignored: 0 });
  assert.deepEqual((reopened.handle({ type: "ui.list" }, signal) as { wake: string[] }[])[0]!.wake, ["suite"]);
  const bad = new WidgetBoard();
  bad.connect(() => {});
  assert.deepEqual(bad.restore([{ ...saved[0], wake: "pas une liste" }]), { restored: 1, ignored: 0 });
  assert.deepEqual((bad.handle({ type: "ui.list" }, signal) as { wake: string[] }[])[0]!.wake, []);
});

test("writeResume et loadResume gardent widgets.json privé, hors integrity, et signalent une copie modifiée", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>bonjour</p>", title="Suivi", data={"n": 1})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.close();
  const generation = generationDir(old.resumeDir);
  const widgetsPath = join(generation, "widgets.json");
  assert.equal(lstatSync(widgetsPath).mode & 0o777, 0o600);
  const rawWidgets = readFileSync(widgetsPath);
  const row = JSON.parse(rawWidgets.toString("utf8")) as { schemaVersion: number; widgets: WidgetState[] };
  assert.equal(row.schemaVersion, 1);
  assert.equal(row.widgets.length, 1);
  assert.equal(row.widgets[0]!.title, "Suivi");
  const transcript = JSON.parse(readFileSync(join(generation, "transcript.json"), "utf8")) as { widgets?: { bytes: number; sha256: string } };
  assert.deepEqual(transcript.widgets, { bytes: rawWidgets.length, sha256: createHash("sha256").update(rawWidgets).digest("hex") });
  const integrity = JSON.parse(readFileSync(join(generation, "integrity.json"), "utf8")) as { files: Record<string, unknown> };
  assert.equal(Object.keys(integrity.files).includes("widgets.json"), false, "widgets.json hors de la liste fixe d'empreintes");
  const loaded = await load(old.id);
  assert.equal(loaded.widgets?.length, 1);
  assert.deepEqual((loaded.widgets![0] as WidgetState).data, { n: 1 });

  // Copie modifiée : reprise sans widgets possible, avec l'avertissement exact.
  const modified = JSON.parse(rawWidgets.toString("utf8")) as { widgets: WidgetState[] };
  modified.widgets[0]!.data = { n: 2 };
  writeFileSync(widgetsPath, JSON.stringify(modified) + "\n");
  const corrupted = await load(old.id);
  assert.equal(corrupted.widgets, undefined);
  assert.match(corrupted.warning ?? "", new RegExp(WIDGETS_RESUME_MISSING.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  rmSync(widgetsPath);
  const missing = await load(old.id);
  assert.equal(missing.widgets, undefined);
  assert.ok(missing.warning?.includes(WIDGETS_RESUME_MISSING));

  // Génération ancienne sans repère : reprise normale, sans widgets ni avertissement.
  const fresh = JSON.parse(readFileSync(join(generation, "transcript.json"), "utf8")) as Record<string, unknown>;
  delete fresh.widgets;
  delete fresh.integrity;
  writeFileSync(join(generation, "transcript.json"), JSON.stringify(fresh) + "\n");
  rmSync(join(generation, "integrity.json"));
  const oldFormat = await load(old.id);
  assert.equal(oldFormat.widgets, undefined);
  assert.doesNotMatch(oldFormat.warning ?? "", /Widgets were not restored/);
});

test("la branche reuse recopie widgets.json et son repère", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>reuse</p>", title="Gardé", data={"n": 5})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.session.waitForResumeSave();
  const before = generationDir(old.resumeDir);
  old.session.configure({ model: otherModel });
  await old.session.waitForResumeSave();
  await old.close();
  const after = generationDir(old.resumeDir);
  assert.notEqual(after, before);
  const copied = readFileSync(join(after, "widgets.json"));
  assert.deepEqual(copied, readFileSync(join(before, "widgets.json")));
  const transcript = JSON.parse(readFileSync(join(after, "transcript.json"), "utf8")) as { widgets?: unknown; model: string };
  assert.equal(transcript.model, otherModel);
  assert.ok(transcript.widgets);
  const resumed = await load(old.id);
  assert.equal((resumed.widgets?.[0] as WidgetState).title, "Gardé");
  assert.deepEqual((resumed.widgets?.[0] as WidgetState).data, { n: 5 });
});

test("un widget et son gestionnaire survivent à la reprise et répondent seuls à un clic", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>vivant</p>", title="Vivant", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})
await w.update({"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  assert.equal(shown.version, 2);
  assert.deepEqual(shown.data, { n: 0 });
  assert.equal((old.events().find(event => event.type === "resume_saved")?.data.skipped as string[]).includes("w"), false, "w n'est pas écarté");
  await old.close();

  const base = await load(old.id);
  assert.equal(base.widgets?.length, 1);
  const resumedFrames: WidgetFrame[] = [];
  let modelCalls = 0;
  const next = await start((model, context) => {
    modelCalls++;
    if (modelCalls === 1) {
      const notice = JSON.stringify(context.messages.at(-1));
      assert.match(notice, /1 widget reopened \(/);
      assert.match(notice, new RegExp(shown.id));
      assert.match(notice, /handler rearmed:/);
      return reply(model, "Repris");
    }
    throw new Error("aucun appel modèle attendu pour le clic");
  }, { widgets: true, resume: base });
  next.session.widgets!.connect(frame => resumedFrames.push(frame));
  const restored = next.session.widgets!.list();
  assert.equal(restored.length, 1);
  assert.deepEqual([restored[0]!.id, restored[0]!.title, restored[0]!.html, restored[0]!.data, restored[0]!.version],
    [shown.id, shown.title, shown.html, { n: 0 }, shown.version], "même id, HTML, donnée et version");
  const check = await next.session.runtime.execute("assert compteur == 0\nassert w.id == " + JSON.stringify(shown.id));
  assert.equal(check.status, "ok", check.error?.traceback.join(""));
  const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
  assert.equal(trace.widgets, 1);
  assert.equal(trace.widgetHandlers, 1);
  assert.equal(trace.widgetsLost, 0);
  assert.equal(JSON.stringify(trace).includes("Vivant"), false, "la trace ne porte que des compteurs");

  // Un clic hors tour : le gestionnaire réarmé répond sans modèle et la version augmente.
  next.session.widgets!.deliver(shown.id, "clic", { k: 1 });
  await until(() => resumedFrames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  assert.equal(modelCalls, 0);
  assert.equal(next.session.widgets!.list()[0]!.version, shown.version + 1);
  const after = await next.session.runtime.execute(`import asyncio\nawait asyncio.sleep(0.05)\nassert compteur == 1\nassert w._listener is not None, w._listener`);
  assert.equal(after.status, "ok", after.error?.traceback.join(""));
  assert.equal(await next.session.runTurn("suite"), "Repris", "le modèle reste utilisable après le clic");
  await next.close();
});

test("un fork ou worker refuse toujours la poignée w, la copie de reprise l'accepte", limit, async t => {
  const { start } = setup(t);
  const session = await start(model => reply(model), { widgets: true });
  session.session.widgets!.connect(() => {});
  const result = await session.session.runtime.execute(`import os, shutil, harness_fork
w = await ui.show("<p>fork</p>", title="Fork")
branch = harness_fork.snapshot()
try:
    assert "w" in branch["skipped"], branch
finally:
    shutil.rmtree(branch["directory"], ignore_errors=True)
resume = os.path.join(${JSON.stringify(session.log.directory)}, "copie-directe")
os.makedirs(resume)
harness_fork.snapshot_for_resume(resume, False, False)
import json
with open(os.path.join(resume, "manifest.json")) as manifest:
    assert "w" in json.load(manifest)["savedNames"], manifest.read()`);
  assert.equal(result.status, "ok", result.error?.traceback.join(""));
  await session.close();
});

test("une sauvegarde au repos suit un clic traité hors tour, sans changer les tours ni le requestKey", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>repos</p>", title="Repos", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstDir = generationDir(old.resumeDir);
  const firstTranscript = JSON.parse(readFileSync(join(firstDir, "transcript.json"), "utf8")) as { turns: number; requestKey?: string };
  const firstVersion = firstDir.split("/").at(-1);
  old.session.widgets!.deliver(id, "clic", 1);
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 4000);
  const nextDir = generationDir(old.resumeDir);
  const nextTranscript = JSON.parse(readFileSync(join(nextDir, "transcript.json"), "utf8")) as { turns: number; requestKey?: string; checkpoint?: boolean };
  assert.equal(nextTranscript.turns, firstTranscript.turns, "les tours ne changent pas");
  assert.equal(nextTranscript.checkpoint, undefined, "pas un checkpoint");
  assert.equal(nextTranscript.requestKey, firstTranscript.requestKey, "même requestKey que la dernière génération");
  assert.ok(existsSync(join(nextDir, "widgets.json")));
  assert.equal(old.events().some(event => event.type === "resume_save_failed"), false);
  await old.close();
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 1 });
});

test("close exécute une sauvegarde au repos en attente avant de fermer le Python", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>ferme</p>", title="Ferme", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  old.session.widgets!.deliver(id, "clic", 1);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  await old.close();
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 1 }, "donnée du clic sauvée à la fermeture");
});

test("close sauve un clic même quand son gestionnaire travaille encore", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`import asyncio
compteur = 0
w = await ui.show("<p>ferme</p>", title="Ferme", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})
    await asyncio.sleep(30)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  old.session.widgets!.deliver(id, "clic", 1);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  assert.equal(old.session.widgets!.handlerBusy, true, "le gestionnaire travaille encore à la fermeture");
  await old.close();
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 1 }, "donnée du clic sauvée à la fermeture");
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: saved });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("ce qu'un gestionnaire change après la copie de fin de tour est sauvé à la fermeture", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`import asyncio
compteur = 0
w = await ui.show("<p>tour</p>", title="Tour", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    await asyncio.sleep(1.2)
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  old.session.widgets!.deliver(id, "clic", null);
  await until(() => old.session.widgets!.handlerBusy, 2000);
  const turnVersion = generationDir(old.resumeDir).split("/").at(-1);
  await old.session.runTurn("suite");
  assert.notEqual(generationDir(old.resumeDir).split("/").at(-1), turnVersion, "copie de fin de tour publiée");
  assert.equal(old.session.widgets!.handlerBusy, true, "la copie de fin de tour a eu lieu pendant le gestionnaire");
  await until(() => !old.session.widgets!.handlerBusy, 5000);
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("ce qu'un gestionnaire encore en cours a changé après la copie de fin de tour est sauvé à la fermeture", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`import asyncio
compteur = 0
w = await ui.show("<p>encore</p>", title="Encore", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    await asyncio.sleep(1.2)
    compteur += 1
    await asyncio.sleep(30)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  old.session.widgets!.deliver(id, "clic", null);
  await until(() => old.session.widgets!.handlerBusy, 2000);
  await old.session.runTurn("suite");
  const kernel = await old.session.runtime.execute(`import asyncio
while compteur == 0:
    await asyncio.sleep(0.05)`);
  assert.equal(kernel.status, "ok", kernel.error?.traceback.join(""));
  assert.equal(old.session.widgets!.handlerBusy, true, "le gestionnaire travaille encore à la fermeture");
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

for (const [label, handler] of [
  ["retire son écoute", `@w.on("x")
async def h(e):
    global compteur
    w.off()
    await asyncio.sleep(1.2)
    compteur += 1`],
  ["ferme son widget", `@w.on("x")
async def h(e):
    global compteur
    await w.close()
    await asyncio.sleep(1.2)
    compteur += 1`],
  ["voit son widget fermé par un autre", `w2 = await ui.show("<p>b</p>", title="B")
@w.on("x")
async def h(e):
    global compteur
    await asyncio.sleep(1.2)
    compteur += 1
@w2.on("fermer")
async def f(e):
    await ui.close(w.id)`],
] as const) {
  test(`un gestionnaire qui ${label} puis change Python après la copie de fin de tour est sauvé à la fermeture`, limit, async t => {
    const { start, load } = setup(t);
    const scripts = [`import asyncio
compteur = 0
w = await ui.show("<p>e</p>", title="E", data={"n": 0})
${handler}`];
    const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
    old.session.widgets!.connect(() => {});
    await old.session.runTurn("montre");
    const ids = old.session.widgets!.list().map(widget => widget.id);
    old.session.widgets!.deliver(ids[0]!, "x", null);
    await until(() => old.session.widgets!.handlerBusy, 2000);
    if (ids.length > 1) {
      old.session.widgets!.deliver(ids[1]!, "fermer", null);
      await until(() => old.session.widgets!.list().length === 1, 2000);
    }
    await old.session.runTurn("suite");
    assert.equal(old.session.widgets!.handlerBusy, true, "copie de fin de tour pendant le gestionnaire");
    await until(() => !old.session.widgets!.handlerBusy, 5000);
    await old.close();
    const base = await load(old.id);
    const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
    const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
    assert.equal(state.status, "ok", state.error?.traceback.join(""));
    await next.close();
  });
}

test("une copie au repos plus longue que l'espacement ne fait pas partir la suivante juste derrière", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>long</p>", title="Long", data={"n": 0})`];
  const spacing = 200;
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: spacing });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const starts: number[] = [], ends: number[] = [];
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = async (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume")) return originalExecute(code, ...args);
    starts.push(Date.now());
    if (starts.length === 1) await new Promise(resolve => setTimeout(resolve, 600));
    try { return await originalExecute(code, ...args); } finally { ends.push(Date.now()); }
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => starts.length === 1, 2000);
  await new Promise(resolve => setTimeout(resolve, 50));
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
  await until(() => starts.length === 2, 3000);
  assert.ok(starts[1]! - ends[0]! >= spacing, `seconde copie ${starts[1]! - ends[0]!} ms après la première`);
  await old.close();
});

for (const [label, body] of [
  ["finit", ""],
  ["arrête son écoute puis finit", "    w.off()\n"],
  ["remplace son écoute puis finit", "    w.off(\"clic\")\n    w.on(\"autre\", autre)\n"],
] as const) {
  test(`un gestionnaire async qui ${label} juste après la copie de fermeture voit son changement sauvé`, limit, async t => {
    const { start, load, root } = setup(t);
    const flag = join(root, "copie-faite");
    const scripts = [`import asyncio, os
compteur = 0
w = await ui.show("<p>fin</p>", title="Fin", data={"n": 0})
def autre(e):
    pass
@w.on("clic")
async def clic(e):
    global compteur
${body}    while not os.path.exists(${JSON.stringify(flag)}):
        await asyncio.sleep(0.005)
    compteur += 1`];
    const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
    old.session.widgets!.connect(() => {});
    await old.session.runTurn("montre");
    const id = old.session.widgets!.list()[0]!.id;
    // Ordre forcé : le gestionnaire change Python juste après la copie de fermeture, et finit avant sa publication.
    let copies = 0, waitError: unknown;
    const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
    old.session.runtime.execute = async (code, ...args) => {
      if (!code.includes("_harness_fork.snapshot_for_resume") || copies++ > 0) return originalExecute(code, ...args);
      const result = await originalExecute(code, ...args);
      writeFileSync(flag, "");
      // Une attente expirée deviendrait une copie en échec, rattrapée par la fermeture : elle est gardée et affirmée.
      try { await until(() => !old.session.widgets!.handlerBusy, 3000); } catch (error) { waitError = error; }
      return result;
    };
    old.session.widgets!.deliver(id, "clic", null);
    await until(() => old.session.widgets!.handlerBusy, 2000);
    await old.close();
    assert.equal(waitError, undefined, "le gestionnaire a fini avant la publication de la copie de fermeture");
    assert.equal(copies, 2, "une seconde copie de fermeture suit la fin du gestionnaire");
    const base = await load(old.id);
    const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
    const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
    assert.equal(state.status, "ok", state.error?.traceback.join(""));
    await next.close();
  });
}

test("le second clic d'une rafale, servi par la file, voit son changement sauvé à la fermeture", limit, async t => {
  const { start, load, root } = setup(t);
  const flag = join(root, "copie-faite");
  const scripts = [`import asyncio, os
compteur = 0
vus = 0
w = await ui.show("<p>rafale</p>", title="Rafale", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur, vus
    vus += 1
    if vus == 1:
        await asyncio.sleep(0.2)
        return
    while not os.path.exists(${JSON.stringify(flag)}):
        await asyncio.sleep(0.005)
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  let copies = 0, waitError: unknown;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = async (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume") || copies++ > 0) return originalExecute(code, ...args);
    const result = await originalExecute(code, ...args);
    writeFileSync(flag, "");
    try { await until(() => !old.session.widgets!.handlerBusy, 3000); } catch (error) { waitError = error; }
    return result;
  };
  old.session.widgets!.deliver(id, "clic", null);
  old.session.widgets!.deliver(id, "clic", null);
  const served = await old.session.runtime.execute(`import asyncio
for _ in range(200):
    if vus >= 2:
        break
    await asyncio.sleep(0.01)
assert vus == 2, vus`);
  assert.equal(served.status, "ok", served.error?.traceback.join(""));
  assert.equal(old.session.widgets!.handlerBusy, true, "le second gestionnaire, servi par la file, travaille");
  await old.close();
  assert.equal(waitError, undefined);
  assert.equal(copies, 2, "une seconde copie de fermeture suit la fin du second gestionnaire");
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("un clic retenu puis remis au relâchement voit son changement sauvé à la fermeture", limit, async t => {
  const { start, load, root } = setup(t);
  const flag = join(root, "copie-faite");
  const scripts = [`import asyncio, os
compteur = 0
w = await ui.show("<p>retenu</p>", title="Retenu", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    while not os.path.exists(${JSON.stringify(flag)}):
        await asyncio.sleep(0.005)
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 20, widgetSaveSpacingMs: 60_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const board = old.session.widgets!;
  const id = board.list()[0]!.id;
  let copies = 0, waitError: unknown, closing: Promise<void> | undefined, timerAtClose: boolean | undefined;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = async (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume")) return originalExecute(code, ...args);
    copies++;
    if (copies === 1) {
      // Copie au repos : le clic arrive pendant la retenue et n'est remis qu'au relâchement. Son minuteur part pendant
      // la copie, et la fermeture commence avant la publication : aucun minuteur n'attend la fermeture.
      board.deliver(id, "clic", null);
      await new Promise(resolve => setTimeout(resolve, 100));
      const result = await originalExecute(code, ...args);
      timerAtClose = (old.session as unknown as { saver: { timer?: unknown } }).saver.timer !== undefined;
      closing = old.close();
      return result;
    }
    if (copies > 2) return originalExecute(code, ...args);
    const result = await originalExecute(code, ...args);
    writeFileSync(flag, "");
    try { await until(() => !board.handlerBusy, 3000); } catch (error) { waitError = error; }
    return result;
  };
  board.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => closing !== undefined, 3000);
  await closing;
  assert.equal(timerAtClose, false, "la seconde copie de fermeture ne vient pas d'un minuteur armé");
  assert.equal(waitError, undefined);
  assert.equal(copies, 3, "une seconde copie de fermeture suit la fin du gestionnaire");
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("les reports pendant un gestionnaire occupé gardent le rythme du délai, même au-delà du délai maximal", limit, async t => {
  const { start } = setup(t);
  const scripts = [`import asyncio
w = await ui.show("<p>long</p>", title="Long", data={"n": 0})
@w.on("clic")
async def clic(e):
    await asyncio.sleep(1.5)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveMaxWaitMs: 100, widgetSaveSpacingMs: 60_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const board = old.session.widgets!;
  const id = board.list()[0]!.id;
  const getter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(board), "handlerBusy")!.get!;
  let reads = 0;
  Object.defineProperty(board, "handlerBusy", { get() { reads++; return getter.call(board); } });
  board.deliver(id, "clic", null);
  await new Promise(resolve => setTimeout(resolve, 1300));
  // Une tentative toutes les 30 ms environ : quelques dizaines de lectures, pas une relance immédiate en boucle.
  assert.ok(reads < 150, `${reads} lectures de handlerBusy en 1,3 s`);
  await old.close();
});

test("un tour refusé après une copie au repos en échec ne relance pas de tentative sans changement", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>q6</p>", title="Q6", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 50 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) { attempts++; return Promise.reject(new Error("copie forcée en échec")); }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => attempts >= 1, 2000);
  await new Promise(resolve => setTimeout(resolve, 200));
  await assert.rejects(old.session.runTurn("refusé", AbortSignal.abort()));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(attempts, 1);
  await old.close();
});

test("une copie de fin de tour qui échoue après coup sans changement pendant elle met en pause la sauvegarde au repos", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>p</p>", title="P", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model, "FINI"),
    { widgets: true, widgetSaveDelayMs: 200, widgetSaveSpacingMs: 50 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const runtime = old.session.runtime;
  // Un historique non sérialisable fait échouer la publication après la copie Python.
  (runtime as { captureHistory: () => unknown }).captureHistory = () => ({ bad: 1n });
  let copies = 0;
  const originalExecute = runtime.execute.bind(runtime);
  runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) copies++;
    return originalExecute(code, ...args);
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  assert.equal(await old.session.runTurn("encore"), "FINI");
  assert.equal(old.session.lastSave?.state, "failed");
  assert.equal(copies, 1);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(copies, 1, "aucune tentative au repos avant le prochain changement");
  await old.close();
});

test("une copie de fermeture en échec n'est pas retentée sans changement depuis", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>p1</p>", title="P1", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 5_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) { attempts++; return Promise.reject(new Error("copie forcée en échec")); }
    return originalExecute(code, ...args);
  };
  const signal = new AbortController().signal;
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, signal);
  await until(() => attempts >= 1, 3000);
  // Un nouveau changement lève la pause et arme le minuteur : la fermeture le lance tout de suite.
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, signal);
  const before = attempts;
  await old.close();
  assert.equal(attempts - before, 1, "une seule copie tentée à la fermeture");
});

test("la fermeture fait au plus deux copies, même quand chaque copie libère un gestionnaire", limit, async t => {
  const { start, root } = setup(t);
  const scripts = [`import asyncio, os
n = 0
w = await ui.show("<p>borne</p>", title="Borne", data={"n": 0})
@w.on("clic")
async def clic(e):
    global n
    n += 1
    k = n
    while not os.path.exists(os.path.join(${JSON.stringify(root)}, f"f{k}")):
        await asyncio.sleep(0.005)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
  const board = old.session.widgets!;
  board.connect(() => {});
  await old.session.runTurn("montre");
  const id = board.list()[0]!.id;
  let copies = 0, changes = 0, waitError: unknown;
  board.watch(() => { changes++; });
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = async (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume")) return originalExecute(code, ...args);
    const k = ++copies;
    const result = await originalExecute(code, ...args);
    // Chaque copie libère le gestionnaire k, qui finit après elle et laisse les widgets marqués non sauvés.
    const before = changes;
    writeFileSync(join(root, `f${k}`), "");
    try { await until(() => changes > before, 1500); } catch (error) { if (k <= 2) waitError = error; }
    return result;
  };
  board.deliver(id, "clic", null); board.deliver(id, "clic", null); board.deliver(id, "clic", null);
  await until(() => board.handlerBusy, 2000);
  await old.close();
  assert.equal(waitError, undefined);
  assert.equal(copies, 2);
});

test("un gestionnaire répond encore à un clic après une sauvegarde au repos sans clic pendant elle", limit, async t => {
  const { start } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>g</p>", title="G", data={"n": 0})
@w.on("clic")
def clic(e):
    global compteur
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  const board = old.session.widgets!;
  board.connect(() => {});
  await old.session.runTurn("montre");
  const id = board.list()[0]!.id;
  const first = generationDir(old.resumeDir);
  board.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => generationDir(old.resumeDir) !== first, 3000);
  board.deliver(id, "clic", null);
  const state = await old.session.runtime.execute(`import asyncio
for _ in range(100):
    if compteur:
        break
    await asyncio.sleep(0.01)
assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await old.close();
});

test("un changement de widget dont la copie de fin de tour échoue part avec la sauvegarde au repos suivante", limit, async t => {
  const { start, load } = setup(t);
  let old: Awaited<ReturnType<typeof start>> | undefined;
  const steps: ((model: Parameters<StreamFn>[0]) => ReturnType<typeof reply>)[] = [
    model => cell(model, `w = await ui.show("<p>f</p>", title="F", data={"n": 0})`), model => reply(model),
    model => {
      // Changement pendant le tour, après tout point de reprise : seule la copie de fin de tour le prend.
      const board = old!.session.widgets!;
      board.handle({ type: "ui.update", id: board.list()[0]!.id, data: { n: 1 } }, new AbortController().signal);
      return reply(model);
    }];
  old = await start(model => (steps.shift() ?? reply)(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 50 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  let copies = 0;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume")) return originalExecute(code, ...args);
    // 1 : copie de fin de tour, en échec ; 2 : copie au repos.
    if (++copies === 1) return Promise.reject(new Error("copie forcée en échec"));
    return originalExecute(code, ...args);
  };
  await old.session.runTurn("change");
  // La sauvegarde de fin de tour publie le fil sans Python ni widgets.
  assert.equal(old.session.lastSave?.state, "partial");
  await until(() => copies >= 2, 3000);
  await old.close();
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as WidgetState | undefined)?.data, { n: 1 });
});

test("une copie au repos en échec avec un changement pendant elle est retentée une fois", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>b1</p>", title="B1", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 50 });
  const board = old.session.widgets!;
  board.connect(() => {});
  await old.session.runTurn("montre");
  const id = board.list()[0]!.id;
  let attempts = 0;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume")) return originalExecute(code, ...args);
    if (++attempts === 1) board.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
    return Promise.reject(new Error("copie forcée en échec"));
  };
  board.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => attempts >= 2, 2000);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(attempts, 2, "une seconde tentative pour le changement arrivé pendant la première, pas de troisième");
  await old.close();
});

test("une sauvegarde au repos qui échoue avant sa copie n'est pas retentée sans changement", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>h</p>", title="H", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 50 });
  const board = old.session.widgets!;
  board.connect(() => {});
  await old.session.runTurn("montre");
  const id = board.list()[0]!.id;
  let attempts = 0;
  (old.session.runtime as { captureHistory: () => unknown }).captureHistory = () => {
    attempts++;
    throw new Error("historique illisible");
  };
  board.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => attempts >= 1, 2000);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(attempts, 1);
  await old.close();
});

test("un échec passager de la copie au repos laisse la fermeture sauver le clic", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>e</p>", title="E", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 40 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume") && ++attempts === 1)
      return originalExecute(code.replace("    _harness_fork.snapshot_for_resume", "    raise RuntimeError('Copie impossible')\n    _harness_fork.snapshot_for_resume"), ...args);
    return originalExecute(code, ...args);
  };
  old.session.widgets!.deliver(old.session.widgets!.list()[0]!.id, "clic", null);
  await until(() => attempts >= 1, 3000);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(attempts, 1, "pas de nouvelle tentative au repos avant le prochain changement");
  await old.close();
  assert.equal(attempts, 2, "la fermeture retente la copie");
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as WidgetState).data, { n: 1 });
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("une copie de fin de tour qui échoue après coup avec un changement pendant elle laisse partir la sauvegarde au repos", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>b</p>", title="B", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model, "FINI"),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 300 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const runtime = old.session.runtime;
  const originalHistory = runtime.captureHistory.bind(runtime);
  let breakHistory = true;
  // Un historique non sérialisable fait échouer la publication après la copie Python.
  (runtime as { captureHistory: () => unknown }).captureHistory = () => breakHistory ? { bad: 1n } : originalHistory();
  let copies = 0;
  const originalExecute = runtime.execute.bind(runtime);
  runtime.execute = async (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume") && ++copies === 1) {
      old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
      const result = await originalExecute(code, ...args);
      breakHistory = false;
      return result;
    }
    return originalExecute(code, ...args);
  };
  assert.equal(await old.session.runTurn("encore"), "FINI");
  assert.equal(old.session.lastSave?.state, "failed");
  await until(() => copies >= 2 && old.session.lastSave?.state === "complete", 3000);
  await old.close();
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as WidgetState).data, { n: 2 });
});

test("une sauvegarde au repos refusée pendant la fermeture laisse partir la copie de fermeture", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`import asyncio
compteur = 0
w = await ui.show("<p>course</p>", title="Course", data={"n": 0})
@w.on("lent")
async def lent(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})
    await asyncio.sleep(30)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  // Ordre forcé : la sauvegarde au repos a passé son premier test d'occupation, puis un clic occupe un gestionnaire
  // et la fermeture commence avant sa copie.
  const { saver } = old.session as unknown as { saver: { save: (kind: string) => Promise<string> } };
  const original = saver.save.bind(saver);
  let closing: Promise<void> | undefined;
  const outcomes: string[] = [];
  saver.save = async kind => {
    if (kind === "idle" && !closing) {
      old.session.widgets!.deliver(id, "lent", null);
      await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
      closing = old.close();
    }
    const outcome = await original(kind);
    outcomes.push(`${kind}:${outcome}`);
    return outcome;
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 0 } }, new AbortController().signal);
  await until(() => closing !== undefined, 3000);
  await closing;
  assert.deepEqual(outcomes, ["idle:busy", "closing:saved"]);
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 1 }, "la copie de fermeture a sauvé le clic");
});

test("un gestionnaire en échec dans dill ne fait pas passer à tort le suivant ni perdre un gestionnaire sain", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`class Nope:
    def __reduce__(self):
        raise TypeError("non copiable")
def fabriquer(n):
    data = b"x" * n
    def gros(e):
        return len(data)
    return gros
w = await ui.show("<p>dill</p>", title="Dill", data={"n": 0})
def a(e, x=Nope()):
    pass
def c(e):
    pass
w.on("a", a)
w.on("b", fabriquer(20_000_000))
w.on("c", c)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert list(w._handlers) == ["c"], list(w._handlers)
assert sorted(w._dropped_handlers) == ["a", "b"], w._dropped_handlers
assert w._dropped_reason is None, w._dropped_reason`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("une vue en composants reprise garde ses composants, ses données et son gestionnaire", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`rows = [{"titre": "Une file vidée deux fois", "avis": None}]
w = await ui.view([{"title": "Relecture"}, {"list": "rows", "label": "titre", "choice": "avis", "actions": ["Corriger"], "emit": "avis"}], {"rows": rows})
@w.on("avis")
async def noter(e):
    rows[e["value"]["index"]]["avis"] = e["value"]["action"]
    await w.update({"rows": rows})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  await old.close();

  const next = await start(model => reply(model, "OK"), { widgets: true, resume: await load(old.id) });
  next.session.widgets!.connect(() => {});
  assert.deepEqual(next.session.widgets!.list()[0]!.data, shown.data);
  next.session.widgets!.deliver(shown.id, "avis", { index: 0, label: "Une file vidée deux fois", action: "Corriger" }, true);
  const check = await next.session.runtime.execute(`import asyncio
for _ in range(100):
    if rows[0]["avis"]: break
    await asyncio.sleep(0.02)
assert type(w).__name__ == "ViewWidget" and rows[0]["avis"] == "Corriger", rows
await w.redraw([{"title": "Relecture finie"}])`);
  assert.equal(check.status, "ok", check.error?.traceback.join(""));
  assert.deepEqual(next.session.widgets!.list()[0]!.data, { view: [{ title: "Relecture finie" }], data: { rows: [{ titre: "Une file vidée deux fois", avis: "Corriger" }] } });
  await next.close();
});

test("un FlowWidget repris garde spec, étape et états, et un gestionnaire non copiable est seulement nommé", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`class Impossible:
    def __call__(self, e):
        pass
    def __reduce__(self):
        raise TypeError("non copiable")
spec = {"title": "Flux", "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}], "edges": [{"from": "a", "to": "b"}], "steps": [{"title": "S1", "show": ["a"]}, {"title": "S2", "show": ["b"]}]}
w = await ui.flow(spec)
@w.on("clic")
def garder(e):
    pass
w.on("perdu", Impossible())
await w.goto(2)
await w.status("b", "done")`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  assert.equal(shown.title, "Flux");
  assert.equal((shown.data as { step?: number; stepRev?: number; status?: unknown }).step, 2);
  assert.equal((old.events().find(event => event.type === "resume_saved")?.data.skipped as string[]).includes("w"), false);
  await old.close();

  const base = await load(old.id);
  assert.equal(base.widgets?.length, 1);
  let notice = "";
  const next = await start((model, context) => {
    notice = JSON.stringify(context.messages.at(-1));
    return reply(model, "OK");
  }, { widgets: true, resume: base });
  assert.deepEqual(next.session.widgets!.list()[0]!.data, shown.data);
  const check = await next.session.runtime.execute(`assert type(w).__name__ == "FlowWidget"
assert w._step == 2 and w._step_rev == 1 and w._status == {"b": "done"}, (w._step, w._step_rev, w._status)
assert w._spec["title"] == "Flux"
assert list(w._handlers) == ["clic"], w._handlers
assert w._listener is not None
assert w._dropped_handlers == ["perdu"], w._dropped_handlers`);
  assert.equal(check.status, "ok", check.error?.traceback.join(""));
  const traceData = next.events().find(event => event.type === "session_resumed")?.data as Record<string, unknown>;
  assert.equal(traceData.widgets, 1);
  assert.equal(traceData.widgetHandlers, 1);
  assert.equal(traceData.widgetHandlersLost, 1);
  await next.session.runTurn("suite");
  assert.match(notice, new RegExp(`${shown.id} \\(perdu\\)`), "l'avis nomme le gestionnaire perdu");
  assert.match(notice, /not restored/);
  await next.close();
});

test("une copie sans tableau de widgets conserve les widgets sans les rouvrir", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>sans-page</p>", title="Gardé", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const gui = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  gui.session.widgets!.connect(() => {});
  await gui.session.runTurn("montre");
  const savedWidget = gui.session.widgets!.list()[0]!;
  await gui.close();
  const base = await load(gui.id);
  assert.equal(base.widgets?.length, 1);

  const tui = await start(model => reply(model, "TUI"), { resume: base });
  assert.equal(tui.session.widgets, undefined);
  assert.equal((tui.events().find(event => event.type === "session_resumed")?.data as Record<string, unknown>).widgets, 0,
    "sans tableau, aucun widget reopened");
  await tui.session.runTurn("continue sans page");
  await tui.close();
  const rewritten = await load(tui.id);
  assert.equal(rewritten.widgets?.length, 1);
  const rewrittenWidget = rewritten.widgets?.[0] as WidgetState;
  assert.deepEqual([rewrittenWidget.id, rewrittenWidget.title, rewrittenWidget.html, rewrittenWidget.data, rewrittenWidget.pinned,
    rewrittenWidget.version, rewrittenWidget.agentId, rewrittenWidget.cellId, rewrittenWidget.createdAt],
  [savedWidget.id, savedWidget.title, savedWidget.html, savedWidget.data, savedWidget.pinned,
    savedWidget.version, savedWidget.agentId, savedWidget.cellId, savedWidget.createdAt]);
  assert.ok(existsSync(join(rewritten.versionDirectory, "widgets.json")));

  const frames: WidgetFrame[] = [];
  const back = await start(model => reply(model, "Retour"), { widgets: true, resume: rewritten });
  back.session.widgets!.connect(frame => frames.push(frame));
  assert.deepEqual(back.session.widgets!.list(), [savedWidget]);
  back.session.widgets!.deliver(savedWidget.id, "clic", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  const state = await back.session.runtime.execute("import asyncio\nawait asyncio.sleep(0.03)\nassert compteur == 1, compteur");
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await back.close();
});

test("un échec du réarmement laisse la reprise utilisable avec ses widgets ouverts", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>casse</p>", title="Casse", data={"n": 1})
@w.on("clic")
def clic(e):
    global compteur
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  await old.close();
  const base = await load(old.id);
  assert.equal(base.widgets?.length, 1);

  const original = PythonRuntime.prototype.execute;
  t.mock.method(PythonRuntime.prototype, "execute", function (this: PythonRuntime, code: string, signal?: AbortSignal,
    options?: Parameters<PythonRuntime["execute"]>[2]) {
    if (code.includes(".rearm()")) {
      return Promise.resolve({ status: "error", stdout: "", stderr: "", error: { ename: "RuntimeError", evalue: "réarmement forcé", traceback: [] } } as unknown as ReturnType<PythonRuntime["execute"]>);
    }
    return original.call(this, code, signal, options);
  });
  let notice = "";
  try {
    const next = await start((model, context) => {
      notice = JSON.stringify(context.messages.at(-1));
      return reply(model, "Repris");
    }, { widgets: true, resume: base });
    assert.deepEqual(next.session.widgets!.list(), [shown], "les widgets restent ouverts");
    assert.equal(await next.session.runTurn("suite"), "Repris");
    assert.match(notice, /1 widget reopened \(/);
    assert.match(notice, /handlers not rearmed/);
    assert.doesNotMatch(notice, /handler rearmed:/);
    const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
    assert.equal(trace.widgets, 1);
    assert.equal(trace.widgetHandlers, 0);
    assert.equal(trace.widgetsLost, 0);
    assert.equal(trace.widgetHandlersLost, 1);
    const state = await next.session.runtime.execute(`import harness_ui
assert w._listener is None, w._listener
assert "clic" in w._handlers
assert compteur == 0`);
    assert.equal(state.status, "ok", state.error?.traceback.join(""));
  } finally {
    t.mock.restoreAll();
  }
});

test("rearm n'arme qu'une écoute pour deux poignées du même id et un clic n'est traité qu'une fois", limit, async t => {
  const { start } = setup(t);
  const session = await start(model => reply(model), { widgets: true });
  const board = session.session.widgets!;
  const frames: WidgetFrame[] = [];
  board.connect(frame => frames.push(frame));
  let listens = 0;
  const handle = board.handle.bind(board);
  board.handle = ((data: Record<string, unknown>, signal: AbortSignal, agentId?: string) => {
    if (data.type === "ui.listen") listens++;
    return handle(data, signal, agentId);
  }) as typeof board.handle;
  const cellResult = await session.session.runtime.execute(`import harness_ui
w = await ui.show("<p>double</p>", title="Double")
compteur = 0
def clic(e):
    global compteur
    compteur += 1
a = harness_ui._revive(harness_ui.Widget, w.id, "Double", None)
b = harness_ui._revive(harness_ui.Widget, w.id, "Double", None)
a.__setstate__({"handlers": {"clic": clic}, "dropped": []})
b.__setstate__({"handlers": {"clic": clic}, "dropped": []})
harness_ui.rearm()`);
  assert.equal(cellResult.status, "ok", cellResult.error?.traceback.join(""));
  const open = frames.find(frame => frame.op === "open");
  assert.ok(open?.op === "open");
  const id = open.widget.id;
  const report = JSON.parse(cellResult.stdout.trim().split("\n").at(-1)!) as { rearmed: string[]; dead: string[]; dropped: Record<string, string[]> };
  assert.deepEqual(report, { rearmed: [id], dead: [], dropped: {} });
  assert.equal(listens, 1, "un seul ui.listen pour le même id");
  const state = await session.session.runtime.execute(`assert a._listener is not None
assert b._listener is None, b._listener
assert list(b._handlers) == ["clic"], b._handlers
assert compteur == 0`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  board.deliver(id, "clic", null);
  const after = await session.session.runtime.execute(`import asyncio
await asyncio.sleep(0.08)
assert compteur == 1, compteur`);
  assert.equal(after.status, "ok", after.error?.traceback.join(""));
  await session.close();
});

test("deux méthodes liées et des fermetures qui capturent w se sauvegardent vite et revivent la même poignée", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`class App:
    def __init__(self, w):
        self.w = w
        self.n = 0
    async def plus(self, e):
        self.n += 1
        await self.w.update({"n": self.n})
    async def moins(self, e):
        self.n -= 1
        await self.w.update({"n": self.n})
w = await ui.show("<p>cycle</p>", title="Cycle", data={"n": 0})
app = App(w)
w.on("plus", app.plus)
w.on("moins", app.moins)
def lier(widget, nom, valeur):
    async def f(e):
        await widget.update({"n": valeur})
    widget.on(nom, f)
lier(w, "un", 1)
lier(w, "deux", 2)
w.on("dix", lambda e, w=w: w.update({"n": 10}))`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  const started = Date.now();
  await old.session.runTurn("montre");
  assert.ok(Date.now() - started < 5000, `sauvegarde trop lente : ${Date.now() - started} ms`);
  assert.equal(old.events().find(event => event.type === "resume_saved")?.data.python, "python");
  const saved = old.session.widgets!.list()[0]!;
  await old.close();
  const base = await load(old.id);
  assert.equal(base.widgets?.length, 1);

  const listens: unknown[] = [];
  const originalHandle = WidgetBoard.prototype.handle;
  t.mock.method(WidgetBoard.prototype, "handle", function (this: WidgetBoard, data: Record<string, unknown>, signal: AbortSignal, agentId?: string) {
    if (data.type === "ui.listen") listens.push(data);
    return originalHandle.call(this, data, signal, agentId);
  });
  const frames: WidgetFrame[] = [];
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  t.mock.restoreAll();
  next.session.widgets!.connect(frame => frames.push(frame));
  assert.deepEqual(next.session.widgets!.list(), [saved]);
  assert.equal(listens.length, 1, `un seul ui.listen : ${JSON.stringify(listens)}`);
  const state = await next.session.runtime.execute(`assert app.w is w, (app.w, w)
assert w._handlers["plus"].__self__ is app
assert w._handlers["plus"].__func__ is App.plus
assert len(w._handlers) == 5, w._handlers
assert w._listener is not None
import harness_ui
assert harness_ui._rearmed_pending == []
assert app.n == 0`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));

  next.session.widgets!.deliver(saved.id, "plus", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  assert.equal(frames.filter(frame => frame.op === "data").length, 1, "un clic traité une seule fois");
  const plus = await next.session.runtime.execute(`import asyncio\nawait asyncio.sleep(0.05)\nassert app.n == 1, app.n`);
  assert.equal(plus.status, "ok", plus.error?.traceback.join(""));
  next.session.widgets!.deliver(saved.id, "dix", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 10));
  await next.close();
});

test("une reprise avec tableau de widgets ne laisse pas harness_ui dans les variables sauvegardées", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>fuite</p>", title="Fuite")`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "Suite"), { widgets: true, resume: base });
  await next.session.runTurn("suite");
  const saved = next.events().filter(event => event.type === "resume_saved").at(-1)!.data as { state: string; skipped: string[] };
  assert.equal(saved.state, "complete");
  assert.deepEqual(saved.skipped, []);
  const state = await next.session.runtime.execute(`assert "harness_ui" not in globals(), "harness_ui lié dans l'espace de noms"`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("un clic avant le premier tour d'une reprise en attente ne publie aucune sauvegarde au repos", limit, async t => {
  const { start, load, root } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>attente</p>", title="Attente", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const admitted = old.session.admit("demande-en-attente", "demande en attente");
  assert.ok(admitted?.row);
  const pendingKey = admitted.row.key;
  await old.close();
  const base = await load(old.id);
  assert.equal(base.pending?.key, pendingKey);
  assert.match(base.warning ?? "", /No automatic replay/);

  const resumedFrames: WidgetFrame[] = [];
  const second = await start(model => reply(model, "jamais"), { widgets: true, resume: base, widgetSaveDelayMs: 30 });
  second.session.widgets!.connect(frame => resumedFrames.push(frame));
  const id = second.session.widgets!.list()[0]!.id;
  second.session.widgets!.deliver(id, "clic", null);
  await until(() => resumedFrames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(existsSync(join(second.resumeDir, "current.json")), false, "aucune sauvegarde au repos avant le premier tour");
  await second.close();
  assert.equal(existsSync(join(second.resumeDir, "current.json")), false, "ni de sauvegarde à la fermeture");
  const again = await loadResume(root, process.cwd());
  assert.equal(again.pending?.key, pendingKey);
  assert.match(again.warning ?? "", /No automatic replay/);
});

test("une copie Python impossible pendant la sauvegarde au repos ne publie rien", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>echec</p>", title="Échec", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 40 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const pointer = join(old.resumeDir, "current.json");
  const before = readFileSync(pointer, "utf8");
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) {
      attempts++;
      const broken = code.replace("    _harness_fork.snapshot_for_resume", "    raise RuntimeError('Copie impossible')\n    _harness_fork.snapshot_for_resume");
      return originalExecute(broken, ...args);
    }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.deliver(old.session.widgets!.list()[0]!.id, "clic", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.ok(attempts > 0);
  assert.equal(readFileSync(pointer, "utf8"), before, "la génération courante ne change pas");
  await old.close();
  assert.equal(readFileSync(pointer, "utf8"), before);
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 0 }, "pas de widgets partiels publiés");
});

test("une copie en échec avec Python vivant met en pause la sauvegarde au repos jusqu'au prochain changement", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>abandon</p>", title="Abandon", data={"n": 0})`];
  const delay = 30, spacing = 140;
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: delay, widgetSaveSpacingMs: spacing });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const pointer = join(old.resumeDir, "current.json");
  const before = readFileSync(pointer, "utf8");
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) {
      attempts++;
      return Promise.reject(new Error("copie forcée en échec"));
    }
    return originalExecute(code, ...args);
  };
  const signal = new AbortController().signal;
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, signal);
  await until(() => attempts >= 1, 2000);
  await new Promise(resolve => setTimeout(resolve, 6 * delay));
  assert.equal(attempts, 1, "aucune nouvelle tentative sans changement de widget");
  assert.equal(readFileSync(pointer, "utf8"), before);
  await new Promise(resolve => setTimeout(resolve, spacing));
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, signal);
  await until(() => attempts >= 2, 2000);
  assert.equal(attempts, 2, "une seule tentative par changement après l'abandon");
  assert.equal(readFileSync(pointer, "utf8"), before);
  await old.close();
  assert.equal(readFileSync(pointer, "utf8"), before, "la fermeture non plus ne republie rien");
});

test("une exécution en cours pendant la sauvegarde au repos la reprogramme", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>occupe</p>", title="Occupé", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 25, widgetSaveSpacingMs: 30 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume") && ++attempts === 1) {
      return Promise.reject(new Error("A Python cell is already running. Run cells sequentially."));
    }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.deliver(old.session.widgets!.list()[0]!.id, "clic", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  assert.ok(attempts >= 2, `tentatives : ${attempts}`);
  await old.close();
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 1 });
});

test("un changement après la capture de fin de tour finit sauvé au repos", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>tard</p>", title="Tard", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  let injected = false;
  const saved = old.session.widgets!.saved.bind(old.session.widgets!);
  old.session.widgets!.saved = () => {
    const copy = saved();
    if (!injected) {
      injected = true;
      queueMicrotask(() => old.session.widgets!.handle({ type: "ui.update", id, data: { n: 99 } }, new AbortController().signal));
    }
    return copy;
  };
  await old.session.runTurn("suite");
  assert.equal(injected, true);
  const turnVersion = generationDir(old.resumeDir).split("/").at(-1);
  await until(() => {
    const dir = generationDir(old.resumeDir);
    if (dir.split("/").at(-1) === turnVersion) return false;
    const row = JSON.parse(readFileSync(join(dir, "widgets.json"), "utf8")) as { widgets: WidgetState[] };
    return (row.widgets[0]!.data as { n?: number } | undefined)?.n === 99;
  }, 3000);
  await old.close();
  const loaded = await load(old.id);
  assert.deepEqual((loaded.widgets?.[0] as WidgetState).data, { n: 99 });
});

test("un tour refusé n'annule pas la sauvegarde au repos programmée", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>refus</p>", title="Refus", data={"n": 0})
@w.on("clic")
async def clic(e):
    global compteur
    compteur += 1
    await w.update({"n": compteur})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 400 });
  const frames: WidgetFrame[] = [];
  old.session.widgets!.connect(frame => frames.push(frame));
  await old.session.runTurn("montre");
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  old.session.widgets!.deliver(old.session.widgets!.list()[0]!.id, "clic", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(old.session.runTurn("refusé", aborted.signal));
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  await old.close();
  const first = await load(old.id);
  assert.deepEqual((first.widgets?.[0] as WidgetState).data, { n: 1 });
  assert.equal(first.transcript.turns, 1, "aucun tour ajouté par le refus");
});

test("un tour admis annule la sauvegarde programmée et sa fin sauvegarde les widgets", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>admis</p>", title="Admis", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 400 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
  const before = old.events().filter(event => event.type === "resume_saved").length;
  assert.equal(await old.session.runTurn("suite"), "OK");
  const turnDir = generationDir(old.resumeDir);
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.equal(generationDir(old.resumeDir), turnDir, "aucune sauvegarde au repos après l'annulation");
  assert.equal(old.events().filter(event => event.type === "resume_saved").length, before + 1);
  await old.close();
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 2 });
});

test("une rafale de changements de widget donne une seule sauvegarde au repos", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>rafale</p>", title="Rafale", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 80, widgetSaveSpacingMs: 1000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  const before = old.events().filter(event => event.type === "resume_saved").length;
  for (let n = 1; n <= 5; n++) {
    old.session.widgets!.handle({ type: "ui.update", id, data: { n } }, new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.equal(old.events().filter(event => event.type === "resume_saved").length, before + 1, "une seule sauvegarde pour la rafale");
  await old.close();
  const saved = await load(old.id);
  assert.deepEqual((saved.widgets?.[0] as WidgetState).data, { n: 5 });
});

test("des changements continus sont sauvés avant le plafond d'attente", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>continu</p>", title="Continu", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 80, widgetSaveMaxWaitMs: 200, widgetSaveSpacingMs: 0 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  let n = 1;
  const timer = setInterval(() => {
    old.session.widgets!.handle({ type: "ui.update", id, data: { n: n++ } }, new AbortController().signal);
  }, 25);
  const started = Date.now();
  try {
    await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 1200);
    assert.ok(Date.now() - started < 500, `sauvegarde pendant les changements à ${Date.now() - started} ms`);
  } finally {
    clearInterval(timer);
  }
  await old.close();
});

test("deux sauvegardes au repos sont espacées au moins de l'espacement configuré", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>espace</p>", title="Espace", data={"n": 0})`];
  const spacing = 250;
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: spacing });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  const firstSaved = JSON.parse(readFileSync(join(generationDir(old.resumeDir), "transcript.json"), "utf8")).savedAt as string;
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
  await until(() => {
    try {
      const row = JSON.parse(readFileSync(join(generationDir(old.resumeDir), "widgets.json"), "utf8")) as { widgets: WidgetState[] };
      return (row.widgets[0]?.data as { n?: number } | undefined)?.n === 2;
    } catch { return false; }
  }, 3000);
  const secondSaved = JSON.parse(readFileSync(join(generationDir(old.resumeDir), "transcript.json"), "utf8")).savedAt as string;
  const gap = Date.parse(secondSaved) - Date.parse(firstSaved);
  assert.ok(gap >= spacing - 20, `espacement trop court : ${gap} ms`);
  await old.close();
});

test("un changement pendant une sauvegarde au repos attend l'espacement avant la copie suivante", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>pendant</p>", title="Pendant", data={"n": 0})`];
  const spacing = 400;
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: spacing });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const copies: number[] = [];
  let releaseGate!: () => void;
  const gate = new Promise<void>(resolve => { releaseGate = resolve; });
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  const ends: number[] = [];
  old.session.runtime.execute = async (code, ...args) => {
    if (!code.includes("_harness_fork.snapshot_for_resume")) return originalExecute(code, ...args);
    copies.push(Date.now());
    if (copies.length === 1) await gate;
    try { return await originalExecute(code, ...args); } finally { ends.push(Date.now()); }
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => copies.length === 1, 2000);
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
  await new Promise(resolve => setTimeout(resolve, 80));
  releaseGate();
  // Le changement pendant la copie laisse les widgets non sauvés : une seconde copie part, mais après l'espacement.
  await until(() => copies.length === 2, 3000);
  assert.ok(copies[1]! - ends[0]! >= spacing, `seconde copie ${copies[1]! - ends[0]!} ms après la fin de la première`);
  await old.close();
});

test("le repli texte seul ne restaure pas les widgets", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>texte</p>", title="Texte", data={"n": 1})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.close();
  const base = await load(old.id);
  assert.ok(base.snapshot);
  for (const name of readdirSync(old.resumeDir)) {
    if (/^\d+$/.test(name)) writeFileSync(join(old.resumeDir, name, "python", "state.bin"), "endommagé");
  }
  const fallback = await load(old.id);
  assert.equal(fallback.snapshot, null);
  assert.equal(fallback.widgets, undefined, "sans copie Python, pas de widgets");
  assert.match(fallback.warning ?? "", /Python snapshot damaged/);
});

test("la branche reuse avec un snapshot nul ne recopie pas widgets.json", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>reuse-nul</p>", title="Nul", data={"n": 1})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.close();
  const base = await load(old.id);
  assert.ok(base.snapshot);
  for (const name of readdirSync(old.resumeDir)) {
    if (/^\d+$/.test(name)) writeFileSync(join(old.resumeDir, name, "python", "state.bin"), "endommagé");
  }
  const fallback = await load(old.id);
  assert.equal(fallback.snapshot, null);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: fallback });
  next.session.configure({ model: otherModel });
  await next.session.waitForResumeSave();
  await next.close();
  const generation = generationDir(next.resumeDir);
  assert.equal(existsSync(join(generation, "widgets.json")), false);
  const transcript = JSON.parse(readFileSync(join(generation, "transcript.json"), "utf8")) as { widgets?: unknown; python: string | null; model: string };
  assert.equal(transcript.widgets, undefined);
  assert.equal(transcript.python, null);
  assert.equal(transcript.model, otherModel);
});

test("les noms de réveil reviennent à la reprise et un clic sans gestionnaire réveille", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>reveil</p>", title="Réveil", wake=["analyser"])
w.wake_on("suite")`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  await old.close();
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as { wake?: string[] }).wake?.slice().sort(), ["analyser", "suite"]);
  let wakes = 0;
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  next.session.widgets!.connect(() => {}, () => { wakes++; });
  const listed = next.session.widgets!.handle({ type: "ui.list" }, new AbortController().signal) as { id: string; wake: string[]; handlers: string[] }[];
  assert.deepEqual(listed[0]!.wake.slice().sort(), ["analyser", "suite"]);
  assert.deepEqual(listed[0]!.handlers, []);
  const state = await next.session.runtime.execute(`assert w._wake == {"analyser", "suite"}, w._wake`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  next.session.widgets!.deliver(shown.id, "analyser", null, true);
  assert.equal(next.session.widgets!.wakePending, true);
  assert.equal(wakes, 1);
  await next.close();
});

test("la vérification des gestionnaires ne parcourt pas un gros objet public partagé, dans les deux ordres", limit, async t => {
  for (const appFirst of [true, false]) {
    const { start, load } = setup(t);
    const scripts = [`class App:
    def __init__(self):
        self.lines = ["ligne-%05d-%s" % (i, "x" * 80) for i in range(16000)]
    async def clic(self, e):
        await w.update({"n": len(self.lines)})
${appFirst ? 'app = App()\nw = await ui.show("<p>gros</p>", title="Gros", data={"n": 0})' : 'w = await ui.show("<p>gros</p>", title="Gros", data={"n": 0})\napp = App()'}
w.on("n0", app.clic)
for i in range(1, 10):
    w.on(f"n{i}", app.clic)`];
    const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
    old.session.widgets!.connect(() => {});
    await old.session.runTurn("montre");
    const limit = appFirst ? 64 * 1024 : 3_000_000;
    const check = await old.session.runtime.execute(`import harness_ui
assert sum(map(len, app.lines)) > 1_000_000
assert 0 < harness_ui._verified_bytes < ${limit}, harness_ui._verified_bytes`);
    assert.equal(check.status, "ok", `${appFirst ? "app avant w" : "w avant app"}\n` + check.error?.traceback.join(""));
    const shown = old.session.widgets!.list()[0]!;
    await old.close();
    const base = await load(old.id);
    const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
    const state = await next.session.runtime.execute(`assert len(w._handlers) == 10, w._handlers
assert w._handlers["n0"].__self__ is app
assert w._listener is not None`);
    assert.equal(state.status, "ok", state.error?.traceback.join(""));
    assert.equal(JSON.stringify(next.session.widgets!.list()[0]!.id), JSON.stringify(shown.id));
    await next.close();
  }
});

test("un contrôleur de 2 Mo partagé par 10 méthodes après w est gardé pour les 10", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`class Ctrl:
    def __init__(self):
        self.data = b"y" * 2_000_000
    async def clic(self, e):
        await w.update({"n": len(self.data)})
w = await ui.show("<p>memo</p>", title="Memo", data={"n": 0})
ctrl = Ctrl()
for i in range(10):
    w.on(f"n{i}", ctrl.clic)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const saved = old.events().find(event => event.type === "resume_saved")!.data as { python: string | null; skipped: string[] };
  assert.equal(saved.python, "python");
  assert.equal(saved.skipped.includes("w"), false);
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert len(w._handlers) == 10, w._handlers
assert list(w._dropped_handlers) == [], w._dropped_handlers
assert all(h.__self__ is ctrl for h in w._handlers.values())`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("un clic reçu pendant la copie de fin de tour est sauvé au repos", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>copie</p>", title="Copie", data={"n": 0})
@w.on("clic")
def clic(e):
    global compteur
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 150 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  let triggered = false;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (!triggered && code.includes("_harness_fork.snapshot_for_resume")) {
      triggered = true;
      const pending = originalExecute(code, ...args);
      old.session.widgets!.deliver(id, "clic", null);
      return pending;
    }
    return originalExecute(code, ...args);
  };
  await old.session.runTurn("suite");
  assert.equal(triggered, true);
  const kernel = await old.session.runtime.execute(`import asyncio
await asyncio.sleep(0.08)
assert compteur == 1, compteur`);
  assert.equal(kernel.status, "ok", kernel.error?.traceback.join(""));
  const turnVersion = generationDir(old.resumeDir).split("/").at(-1);
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== turnVersion, 3000);
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert compteur == 1, compteur`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("un changement après la capture de fin de tour part à la fermeture même sans minuteur", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>fermeture</p>", title="Fermeture", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 60_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  let injected = false;
  let closing: Promise<void> | undefined;
  const originalSaved = old.session.widgets!.saved.bind(old.session.widgets!);
  old.session.widgets!.saved = () => {
    const copy = originalSaved();
    if (!injected) {
      injected = true;
      queueMicrotask(() => {
        old.session.widgets!.handle({ type: "ui.update", id, data: { n: 99 } }, new AbortController().signal);
        closing = old.close();
      });
    }
    return copy;
  };
  await old.session.runTurn("suite").catch(() => {});
  assert.equal(injected, true);
  await (closing ?? old.close());
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as WidgetState).data, { n: 99 });
});

test("les avertissements de widgets et de repli se cumulent", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>avert</p>", title="Avert", data={"n": 0})`, `gen = (x for x in range(3))`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("un");
  await old.session.runTurn("deux");
  await old.close();
  // La dernière génération est illisible : la reprise se replie sur la copie complète, dont les widgets ont changé.
  writeFileSync(join(generationDir(old.resumeDir), "transcript.json"), "{");
  const { version } = JSON.parse(readFileSync(join(old.resumeDir, "previous.json"), "utf8")) as { version: string };
  const widgetsPath = join(old.resumeDir, version, "widgets.json");
  const row = JSON.parse(readFileSync(widgetsPath, "utf8")) as { widgets: WidgetState[] };
  row.widgets[0]!.data = { n: 42 };
  writeFileSync(widgetsPath, JSON.stringify(row) + "\n");
  const base = await load(old.id);
  assert.match(base.warning ?? "", /Widgets were not restored/);
  assert.match(base.warning ?? "", /Resuming from the previous complete generation/);
});

test("une sauvegarde au repos occupée reste silencieuse et ne change pas saved", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>silence</p>", title="Silence", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 20, widgetSaveSpacingMs: 500 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const failedBefore = old.session.lastSave;
  const resumeEventsBefore = old.events().filter(event => event.type.startsWith("resume_")).length;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  let attempts = 0;
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) {
      attempts++;
      return Promise.reject(new Error("A Python cell is already running. Run cells sequentially."));
    }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => attempts >= 1, 2000);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(old.session.lastSave, failedBefore);
  assert.equal(old.events().filter(event => event.type.startsWith("resume_")).length, resumeEventsBefore);
  await old.close();
  assert.deepEqual(old.session.lastSave, failedBefore);
  assert.equal(old.events().filter(event => event.type === "resume_save_failed").length, 0);
});

test("une reprise sans demande en attente ne sauvegarde pas un clic avant son premier tour", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>avant</p>", title="Avant", data={"n": 0})
@w.on("clic")
async def clic(e):
    await w.update({"n": 1})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  await old.close();
  const base = await load(old.id);
  assert.equal(base.pending, undefined);
  const frames: WidgetFrame[] = [];
  const second = await start(model => reply(model, "jamais"), { widgets: true, resume: base, widgetSaveDelayMs: 30 });
  second.session.widgets!.connect(frame => frames.push(frame));
  second.session.widgets!.deliver(shown.id, "clic", null);
  await until(() => frames.some(frame => frame.op === "data" && (frame.data as { n?: number }).n === 1));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(existsSync(join(second.resumeDir, "current.json")), false);
  await second.close();
  assert.equal(existsSync(join(second.resumeDir, "current.json")), false);
});

test("une poignée hors des variables publiques laisse son gestionnaire nommé dans l'avis", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`_w = await ui.show("<p>prive</p>", title="Privé", data={"n": 0})
_w.on("clic", lambda e: None)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  await old.close();
  const base = await load(old.id);
  let notice = "";
  const next = await start((model, context) => {
    notice = JSON.stringify(context.messages.at(-1));
    return reply(model, "OK");
  }, { widgets: true, resume: base });
  await next.session.runTurn("suite");
  assert.match(notice, new RegExp(`handlers not restored: ${shown.id} clic \\(handle not restored: not a public variable or variable not saved\\)`));
  const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
  assert.equal(trace.widgetsLost, 0);
  assert.equal(trace.widgetHandlersLost, 1);
  await next.close();
});

test("un tour refusé pendant l'attente d'une sauvegarde programme la sauvegarde au repos", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>attend</p>", title="Attend", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  old.session.configure({ model: otherModel });
  const aborted = new AbortController();
  aborted.abort();
  const refused = old.session.runTurn("refusé", aborted.signal);
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 9 } }, new AbortController().signal);
  await assert.rejects(refused);
  await until(() => {
    try {
      const row = JSON.parse(readFileSync(join(generationDir(old.resumeDir), "widgets.json"), "utf8")) as { widgets: WidgetState[] };
      return (row.widgets[0]?.data as { n?: number } | undefined)?.n === 9;
    } catch { return false; }
  }, 3000);
  await old.close();
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as WidgetState).data, { n: 9 });
});

test("un gestionnaire lié à un objet ingérable est écarté sans faire perdre la poignée", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`class Ctrl:
    def __init__(self):
        self.gen = (x for x in range(3))
    def clic(self, e):
        pass
w = await ui.show("<p>ctrl</p>", title="Ctrl", data={"n": 0})
ctrl = Ctrl()
w.on("clic", ctrl.clic)
@w.on("autre")
def autre(e):
    pass`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  await old.close();
  const base = await load(old.id);
  assert.ok(base.skipped.includes("ctrl"));
  assert.equal(base.skipped.includes("w"), false, "w reste sauvé");
  let notice = "";
  const next = await start((model, context) => {
    notice = JSON.stringify(context.messages.at(-1));
    return reply(model, "OK");
  }, { widgets: true, resume: base });
  assert.deepEqual(next.session.widgets!.list().map(widget => widget.id), [shown.id]);
  const state = await next.session.runtime.execute(`assert list(w._handlers) == ["autre"], w._handlers
assert w._dropped_handlers == ["clic"], w._dropped_handlers
assert w._listener is not None`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.session.runTurn("suite");
  assert.match(notice, new RegExp(`${shown.id} \\(clic\\) cannot be copied`));
  const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
  assert.equal(trace.widgetHandlers, 1);
  assert.equal(trace.widgetHandlersLost, 1);
  await next.close();
});

test("le budget cumulé des gestionnaires d'une poignée écarte ceux qui dépassent", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`def gros(taille):
    data = b"x" * taille
    def f(e):
        return len(data)
    return f
w = await ui.show("<p>budget</p>", title="Budget", data={"n": 0})
w.on("a", gros(6_000_000))
w.on("b", gros(6_000_000))
w.on("c", gros(6_000_000))`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  const saved = old.events().find(event => event.type === "resume_saved")!.data as { python: string | null; skipped: string[] };
  assert.equal(saved.python, "python");
  assert.equal(saved.skipped.includes("w"), false);
  await old.close();
  const base = await load(old.id);
  let notice = "";
  const next = await start((model, context) => {
    notice = JSON.stringify(context.messages.at(-1));
    return reply(model, "OK");
  }, { widgets: true, resume: base });
  const state = await next.session.runtime.execute(`assert list(w._handlers) == ["a", "b"], w._handlers
assert w._dropped_handlers == ["c"], w._dropped_handlers
assert w._listener is not None`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.session.runTurn("suite");
  assert.match(notice, new RegExp(`${shown.id} \\(c\\) cannot be copied`));
  const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
  assert.equal(trace.widgetHandlers, 2);
  assert.equal(trace.widgetHandlersLost, 1);
  await next.close();
});

test("un long gestionnaire synchrone ne coince ni ne tue le kernel, la sauvegarde au repos part après lui", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`import time
termine = 0.0
w = await ui.show("<p>lent</p>", title="Lent", data={"n": 0})
@w.on("lancer")
def lancer(e):
    time.sleep(0.35)
    global termine
    termine = time.time()`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 30, widgetSaveMaxWaitMs: 10_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  const snapshots: number[] = [];
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) snapshots.push(Date.now());
    return originalExecute(code, ...args);
  };
  old.session.widgets!.deliver(id, "lancer", null);
  await until(() => snapshots.length > 0 && generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 4000);
  assert.equal(old.session.closed, false, "le kernel reste vivant");
  const py = await old.session.runtime.execute(`assert termine > 0, termine\nprint(f"{termine:.6f}")`);
  assert.equal(py.status, "ok", py.error?.traceback.join(""));
  const termine = Number(py.stdout.trim().split("\n").at(-1));
  assert.ok(snapshots[0]! / 1000 + 0.03 >= termine, `copie à ${snapshots[0]! / 1000}, gestionnaire fini à ${termine}`);
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const resumed = await next.session.runtime.execute(`assert termine > 0, termine`);
  assert.equal(resumed.status, "ok", resumed.error?.traceback.join(""));
  await next.close();
});

test("un report pour gestionnaire occupé ne repousse pas la sauvegarde au repos de tout l'espacement", limit, async t => {
  const { start } = setup(t);
  const scripts = [`import time
w = await ui.show("<p>lent</p>", title="Lent", data={"n": 0})
@w.on("lancer")
def lancer(e):
    time.sleep(0.35)`];
  // Espacement par défaut (30 s) : seule une vraie copie doit le déclencher.
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  old.session.widgets!.deliver(id, "lancer", null);
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  await old.close();
});

test("un gestionnaire qui retire son écoute puis calcule longtemps reste occupé jusqu'à sa fin", limit, async t => {
  const { start } = setup(t);
  const scripts = [`import time
termine = 0.0
w = await ui.show("<p>lent</p>", title="Lent", data={"n": 0})
@w.on("lancer")
def lancer(e):
    w.off("lancer")
    time.sleep(0.35)
    global termine
    termine = time.time()`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 30, widgetSaveMaxWaitMs: 10_000 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  const snapshots: number[] = [];
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) snapshots.push(Date.now());
    return originalExecute(code, ...args);
  };
  old.session.widgets!.deliver(id, "lancer", null);
  await until(() => snapshots.length > 0 && generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 4000);
  assert.equal(old.session.closed, false, "le kernel reste vivant");
  assert.equal(old.session.widgets!.handlerBusy, false, "la fin de la boucle d'écoute libère le gestionnaire");
  const py = await old.session.runtime.execute(`assert termine > 0, termine\nprint(f"{termine:.6f}")`);
  assert.equal(py.status, "ok", py.error?.traceback.join(""));
  const termine = Number(py.stdout.trim().split("\n").at(-1));
  assert.ok(snapshots[0]! / 1000 + 0.03 >= termine, `copie à ${snapshots[0]! / 1000}, gestionnaire fini à ${termine}`);
  await old.close();
});

test("un clic reçu pendant une sauvegarde au repos attend la fin de la copie et garde l'ordre", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>ordre</p>", title="Ordre", data={"n": 0})
recus = []
@w.on("clic")
def clic(e):
    recus.append(e["value"])`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true, widgetSaveDelayMs: 30 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  let paused = false;
  let releaseGate!: () => void;
  const gate = new Promise<void>(resolve => { releaseGate = resolve; });
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = async (code, ...args) => {
    if (!paused && code.includes("_harness_fork.snapshot_for_resume")) {
      paused = true;
      await gate;
    }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => paused, 2000);
  try {
    old.session.widgets!.deliver(id, "clic", 1, false);
    old.session.widgets!.deliver(id, "clic", 2, false);
    const before = await old.session.runtime.execute(`assert recus == [], recus`);
    assert.equal(before.status, "ok", before.error?.traceback.join(""));
  } finally {
    releaseGate();
  }
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  const after = await old.session.runtime.execute(`import asyncio
await asyncio.sleep(0.1)
assert recus == [1, 2], recus`);
  assert.equal(after.status, "ok", after.error?.traceback.join(""));
  await old.close();
});

test("un échec après la copie Python garde les widgets non sauvés pour la fermeture", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>apres</p>", title="Après", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 500 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const pointer = join(old.resumeDir, "current.json");
  const before = readFileSync(pointer, "utf8");
  let fake = true;
  let copies = 0;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (fake && code.includes("_harness_fork.snapshot_for_resume")) {
      copies++;
      return Promise.resolve({ status: "ok", stdout: "", stderr: "", result: "", truncated: false } as Awaited<ReturnType<typeof originalExecute>>);
    }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => copies >= 1, 2000);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(copies, 1, "aucune nouvelle tentative après l'échec");
  assert.equal(readFileSync(pointer, "utf8"), before);
  fake = false;
  await old.close();
  const base = await load(old.id);
  assert.deepEqual((base.widgets?.[0] as WidgetState).data, { n: 1 });
});

test("un changement pendant une copie au repos qui échoue après coup garde sa tentative suivante", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>apres</p>", title="Après", data={"n": 0})`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 300 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  let copies = 0;
  const originalExecute = old.session.runtime.execute.bind(old.session.runtime);
  old.session.runtime.execute = (code, ...args) => {
    if (code.includes("_harness_fork.snapshot_for_resume")) {
      copies++;
      // Un changement pendant la tentative, puis une copie « réussie » sans fichiers Python : échec après la copie.
      if (copies === 1) old.session.widgets!.handle({ type: "ui.update", id, data: { n: 2 } }, new AbortController().signal);
      return Promise.resolve({ status: "ok", stdout: "", stderr: "", result: "", truncated: false } as Awaited<ReturnType<typeof originalExecute>>);
    }
    return originalExecute(code, ...args);
  };
  old.session.widgets!.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => copies >= 2, 2000);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(copies, 2, "la seconde tentative, sans changement pendant elle, met en pause");
  await old.close();
});

test("un gestionnaire qui remplace son écoute par un autre nom libère handlerBusy et laisse partir la sauvegarde au repos", limit, async t => {
  const { start } = setup(t);
  const scripts = [`w = await ui.show("<p>bascule</p>", title="Bascule", data={"n": 0})
def stop(e):
    pass
@w.on("start")
def start(e):
    w.off("start")
    w.on("stop", stop)`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 30 });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const id = old.session.widgets!.list()[0]!.id;
  const firstVersion = generationDir(old.resumeDir).split("/").at(-1);
  old.session.widgets!.deliver(id, "start", null);
  await until(() => generationDir(old.resumeDir).split("/").at(-1) !== firstVersion, 3000);
  assert.equal(old.session.widgets!.handlerBusy, false, "le ui.next suivant libère l'écoute drainée");
  const state = await old.session.runtime.execute(`assert list(w._handlers) == ["stop"], w._handlers`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await old.close();
});

test("un gestionnaire qui fait échouer la copie avec ses gestionnaires fait garder la variable sans gestionnaires", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`def lier(widget, blob):
    def f(e):
        return widget.id, len(blob)
    return f
def gros(taille):
    data = b"x" * taille
    def f(e):
        return len(data)
    return f
w = await ui.show("<p>w</p>", title="W", data={"n": 0})
w2 = await ui.show("<p>w2</p>", title="W2", data={"n": 0})
w2.on("x", gros(9_000_000))
w.on("a", lier(w2, b"y" * 9_000_000))`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const widgets = old.session.widgets!.list();
  const w = widgets.find(widget => widget.title === "W")!;
  const saved = old.events().find(event => event.type === "resume_saved")!.data as { python: string | null; skipped: string[] };
  assert.equal(saved.python, "python");
  assert.equal(saved.skipped.includes("w"), false, "w est sauvé par le filet");
  assert.equal(saved.skipped.includes("w2"), false);
  await old.close();
  const base = await load(old.id);
  let notice = "";
  const next = await start((model, context) => {
    notice = JSON.stringify(context.messages.at(-1));
    return reply(model, "OK");
  }, { widgets: true, resume: base });
  assert.equal(next.session.widgets!.list().length, 2);
  const state = await next.session.runtime.execute(`assert list(w._handlers) == [], w._handlers
assert w._dropped_handlers == ["a"], w._dropped_handlers
assert list(w2._handlers) == ["x"], w2._handlers`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.session.runTurn("suite");
  assert.match(notice, new RegExp(`${w.id} \\(a\\) handler was not saved because the variable could not be copied with its handlers`));
  const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
  assert.equal(trace.widgetHandlers, 1);
  assert.equal(trace.widgetHandlersLost, 1);
  await next.close();
});

test("un gestionnaire non copiable que la vérification ne voit pas laisse la poignée revenir sans lui", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`class Piege:
    def __init__(self):
        self.appels = 0
    def __call__(self, e):
        pass
    def __reduce__(self):
        self.appels += 1
        if self.appels % 2 == 0:
            raise TypeError("pas cette fois")
        return (Piege, ())
w = await ui.show("<p>piege</p>", title="Piège", data={"n": 0})
w.on("casse", Piege())`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  const shown = old.session.widgets!.list()[0]!;
  const saved = old.events().find(event => event.type === "resume_saved")!.data as { skipped: string[] };
  assert.equal(saved.skipped.includes("w"), false, "w revient par le filet");
  await old.close();
  const base = await load(old.id);
  let notice = "";
  const next = await start((model, context) => {
    notice = JSON.stringify(context.messages.at(-1));
    return reply(model, "OK");
  }, { widgets: true, resume: base });
  assert.equal(next.session.widgets!.list().length, 1);
  const state = await next.session.runtime.execute(`assert list(w._handlers) == [], w._handlers
assert w._dropped_handlers == ["casse"], w._dropped_handlers`);
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.session.runTurn("suite");
  assert.match(notice, new RegExp(`${shown.id} \\(casse\\) handler was not saved`));
  await next.close();
});

test("un clic retenu juste après la prise de la retenue finit sauvé", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`compteur = 0
w = await ui.show("<p>retenu</p>", title="Retenu", data={"n": 0})
@w.on("clic")
def clic(e):
    global compteur
    compteur += 1`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model),
    { widgets: true, widgetSaveDelayMs: 30, widgetSaveSpacingMs: 30 });
  const board = old.session.widgets!;
  board.connect(() => {});
  await old.session.runTurn("montre");
  const id = board.list()[0]!.id;
  const savedBefore = old.events().filter(event => event.type === "resume_saved").length;
  let injected = false;
  const originalHold = board.holdDeliveries.bind(board);
  board.holdDeliveries = () => {
    const release = originalHold();
    if (!injected) {
      injected = true;
      board.deliver(id, "clic", null, false);
    }
    return release;
  };
  board.handle({ type: "ui.update", id, data: { n: 1 } }, new AbortController().signal);
  await until(() => old.events().filter(event => event.type === "resume_saved").length >= savedBefore + 2, 3000);
  assert.equal(injected, true);
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  const state = await next.session.runtime.execute("assert compteur == 1, compteur");
  assert.equal(state.status, "ok", state.error?.traceback.join(""));
  await next.close();
});

test("une poignée morte au réarmement est comptée dans widgetHandlersLost", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [`w = await ui.show("<p>mort</p>", title="Mort", data={"n": 0})
@w.on("clic")
def clic(e):
    pass`];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model), { widgets: true });
  old.session.widgets!.connect(() => {});
  await old.session.runTurn("montre");
  await old.close();
  const base = await load(old.id);
  (base.widgets![0] as { html: string }).html = " ";
  const next = await start(model => reply(model, "OK"), { widgets: true, resume: base });
  assert.deepEqual(next.session.widgets!.list(), []);
  await next.session.runTurn("suite");
  const trace = next.events().find(event => event.type === "session_resumed")!.data as Record<string, unknown>;
  assert.equal(trace.widgetsLost, 1);
  assert.equal(trace.widgetHandlers, 0);
  assert.equal(trace.widgetHandlersLost, 1);
  const rearm = await next.session.runtime.execute(`import io, json, contextlib, harness_ui
w3 = harness_ui._revive(harness_ui.Widget, "w99-ffff", "Inconnu", None)
w3.__setstate__({"handlers": {"clic": lambda e: None}, "dropped": []})
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    report = harness_ui.rearm()
parsed = json.loads(buf.getvalue())
assert parsed["dead"] == ["w99-ffff"], parsed
assert parsed["deadHandlers"] == {"w99-ffff": ["clic"]}, parsed`);
  assert.equal(rearm.status, "ok", rearm.error?.traceback.join(""));
  await next.close();
});
