import syncFs from "node:fs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { EngineHub } from "../src/engine/hub.ts";
import { ChatUI } from "../src/chat-ui.ts";
import type { EngineMessage } from "../src/engine/protocol.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import type { PythonRuntime } from "../src/python-runtime.ts";
import { ResumeSaver } from "../src/resume-saver.ts";
import { SESSION_EXCERPT_CHARS, SessionLog, inspectSession } from "../src/session-log.ts";
import type { SessionEvent } from "../src/session-log.ts";
import { loadResume } from "../src/session-resume.ts";
import type { ResumeSettings } from "../src/session-resume.ts";
import { parseSubagentsArgs } from "../src/cli-options.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-seulement", OPENCODE_GO_API_KEY: "test-seulement" });
const selector = "openai/gpt-4.1-mini";
const otherModel = "opencode-go/deepseek-v4.1-flash";
const limit = { timeout: 15_000 };
const reply = (model: Parameters<StreamFn>[0], text: string) => response(model, [{ type: "text", text }], "stop");
const cell = (model: Parameters<StreamFn>[0], code: string, id = "python-1") =>
  response(model, [{ type: "toolCall", name: "python_repl", id, arguments: { code } }], "toolUse");

function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], stopReason: Exclude<AssistantMessage["stopReason"], "pending">) {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  if (stopReason === "error" || stopReason === "aborted") stream.push({ type: "error", reason: stopReason, error: message });
  else stream.push({ type: "done", reason: stopReason, message });
  stream.end();
  return stream;
}

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-reprise-"));
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    try { for (const close of cleanup) await close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  const load = (id?: string, cwd = process.cwd()) => loadResume(root, cwd, id);
  async function start(stream: StreamFn, options: SessionOptions = {}, mode: "chat" | "one-shot" = "chat", timeoutMs?: number) {
    const from = options.resume?.transcript;
    const model = from?.model ?? selector;
    const log = new SessionLog({ cwd: options.cwd, root, model, mode, resumedFrom: from?.sessionId, subagents: options.subagents ?? from?.subagents,
      environment: {}, secrets: options.secrets });
    let session: AgentSession | undefined;
    const close = async () => { try { await session?.close(); } finally { log.finish("finished"); } };
    cleanup.push(close);
    session = await AgentSession.start({ ...catalog, stream }, model, undefined, { resourceDiscovery: "none", onAgent: log.onAgent,
      ...(mode === "chat" ? { resumeSave: { directory: log.directory, sessionId: log.identity.sessionId, timeoutMs } } : {}), ...options,
      onTrace(event) { log.onTrace(event); options.onTrace?.(event); } });
    const events = (): SessionEvent[] => readFileSync(log.path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    return { session, log, close, events, id: log.identity.sessionId, resumeDir: join(log.directory, "resume") };
  }
  function cli(mode: "--chat" | "--serve", args: string[], input = "/exit\n", model = "") {
    return spawnSync(process.execPath, [resolve("src/cli.ts"), mode, "--resume", ...args], { encoding: "utf8", input, timeout: 5_000,
      env: { ...process.env, HARNESS_SESSION_LOG_DIR: root, HARNESS_AUTH_DIR: join(root, "auth"), PI_MODEL: model, OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "" } });
  }
  return { root, load, start, cli };
}

test("fermer, relancer, retrouver un fait ancien et une variable Python", limit, async t => {
  const { start, load, cli } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "valeur = 42\n__import__ = 'nom repris par l’agent'\nprint('SORTIE-ANCIENNE')") : reply(model, "Le code de la porte est turquoise."));
  const providerId = old.session.agent.sessionId;
  assert.equal(await old.session.runTurn("Mémorise le code de la porte."), "Le code de la porte est turquoise.");
  const original = JSON.parse(JSON.stringify(old.session.agent.state.messages));
  const history = old.session.runtime.captureHistory();
  await old.close();
  const resume = await load(old.id.slice(0, 12));
  assert.deepEqual(resume.transcript.messages, original);
  assert.deepEqual(resume.history, history);
  let seen = "";
  const next = await start((model, context, options) => {
    assert.equal(options?.sessionId, providerId);
    if (!seen) {
      seen = JSON.stringify(context.messages);
      return cell(model, "assert valeur == 42\nassert 'SORTIE-ANCIENNE' in (await repl.read('cell-2'))['text']\nprint('REPRISE-OK')", "python-2");
    }
    assert.match(JSON.stringify(context.messages.at(-1)), /REPRISE-OK/);
    assert.equal(JSON.stringify(context.messages).split("Session resumed").length - 1, 1);
    return reply(model, "Turquoise, 42");
  }, { resume });
  assert.deepEqual(next.session.runtime.captureHistory(), history);
  assert.equal(await next.session.runTurn("Quel était le code ?"), "Turquoise, 42");
  assert.match(seen, /code de la porte est turquoise/);
  assert.match(seen, /Session resumed.*Quel était le code/);
  assert.equal(JSON.stringify(next.session.agent.state.messages).split("Session resumed").length - 1, 1);
  assert.equal(next.session.runtime.captureHistory().sequence, history.sequence + 1);
  await next.close();
  const command = cli("--chat", [old.id]);
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, /Session resumed.*turns 1.*variables restored 1/);
  assert.match(command.stdout, /Last message.*Mémorise.*Last response.*turquoise/s);
});

test("a restored variable named discover stays private to the session and its fork", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "discover = 42") : reply(model, "saved"), { discovery: false });
  await old.session.runTurn("save");
  await old.close();
  const resume = await load(old.id);
  assert.ok(resume.snapshot);
  const prompts: string[] = [];
  const next = await start((model, context) => {
    prompts.push(getCurrentSystemPrompt(context.messages));
    return cell(model, prompts.length === 1
      ? `assert discover == 42
branch = await task.wait(await task.fork("check the inherited value"))
await task.finish(dict(status="done", artifact=branch.artifact, checks=[], remaining=[]))`
      : "await task.finish(dict(status='done', artifact=discover, checks=[], remaining=[]))",
    "resume-" + prompts.length);
  }, { discovery: true, resume, maxModelCalls: 1 });
  assert.equal(JSON.parse(await next.session.runTurn("continue")).artifact, 42);
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.doesNotMatch(prompt, /discover\(/);
});

test("une variable non sérialisable est signalée", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "generateur = (n for n in range(3))") : reply(model, "Terminé"));
  await old.session.runTurn("Prépare un générateur");
  await old.close();
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, ["generateur"]);
  let user = "";
  const next = await start((model, context) => { user = JSON.stringify(context.messages.at(-1)); return reply(model, "Je pourrai le recalculer."); }, { resume: await load(old.id) });
  assert.equal(await next.session.runTurn("Où en sommes-nous ?"), "Je pourrai le recalculer.");
  assert.match(user, /not restored: generateur \(their values are lost; rerunning a cell .*started with subprocess may still be running\..*Où en sommes-nous/);
  const resumed = next.events()[0];
  assert.equal(resumed?.type, "session_resumed");
  assert.deepEqual(resumed?.data.failed, ["generateur"]);
  assert.equal(next.log.identity.resumedFrom, old.id);
});

/** Un premier tour exécute `before`, la session reprise exécute `after` : la reprise doit l'imprimer sans erreur. */
async function resumeAndRun(t: TestContext, before: string, after: string, marker: string, cwd?: string) {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, before) : reply(model, "Prêt"), { cwd });
  await old.session.runTurn("Prépare l'état");
  await old.close();
  let notice = "", result = "";
  const next = await start((model, context) => {
    if (!notice) {
      notice = JSON.stringify(context.messages.at(-1));
      return cell(model, after, "python-2");
    }
    result = JSON.stringify(context.messages.at(-1));
    return reply(model, "Vérifié");
  }, { cwd, resume: await load(old.id, cwd) });
  await next.session.runTurn("Vérifie l'état");
  assert.match(result, new RegExp(marker), result);
  return { old, notice };
}

test("la reprise conserve les fonctions décorées et une variable personnelle nommée observe", limit, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "octave-observe-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  await resumeAndRun(t, `@observe(kind="workflow")
async def review():
    return 42
globals = {}
observe = "personal"`, `assert await review() == 42
assert globals == {}
assert observe == "personal"
print("RESTORED")`, "RESTORED", cwd);
});

test("les classes, les méthodes et les objets partagés reviennent à l'identique", limit, async t => {
  const { old } = await resumeAndRun(t, [
    "limit = 10", "k = 0", "def helper(): return 'ancien'",
    "class Compteur:", "    def lire(self): return limit", "    def appeler(self): return helper()",
    "    def avancer(self):", "        global k", "        k += 1", "        return k",
    "c = Compteur()", "def f(): return 1", "handlers = [f]", "a = [1]", "b = a", "pile = []", "empiler = pile.append",
    "cfg = {'x': [1]}", "sous = cfg['x']", "import weakref", "class Noeud: pass", "cache = {'k': Noeud()}", "lien = weakref.ref(cache['k'])",
  ].join("\n"), [
    "limit = 99", "def helper(): return 'nouveau'",
    "assert isinstance(c, Compteur), 'instance détachée de sa classe'",
    "assert c.lire() == 99 and c.appeler() == 'nouveau', 'méthodes liées à une copie des globales'",
    "assert c.avancer() == 1 and k == 1, 'global modifiée dans une copie'",
    "assert handlers[0] is f, 'fonction dupliquée'", "assert a is b, 'alias perdu'",
    "empiler(1)", "assert pile == [1], 'méthode liée détachée de sa liste'",
    "assert sous is cfg['x'], 'objet intérieur dupliqué'", "assert lien() is cache['k'], 'référence faible morte'", "print('IDENTIQUE')",
  ].join("\n"), "IDENTIQUE");
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, []);
});

test("une valeur non sérialisable n'emporte que les noms qui en dépendent", limit, async t => {
  // mixte et compte ne se sérialisent pas : ils sont écartés seuls, et a, b, c, d restent deux listes partagées.
  const { old, notice } = await resumeAndRun(t, "import itertools, socket\na = [1]\nb = a\nmixte = [a, socket.socket()]\nc = [2]\nd = c\ncompte = [c, itertools.count()]",
    "assert a is b and c is d, 'alias perdu'\nassert 'mixte' not in globals() and 'compte' not in globals()\nprint('LIENS-OK')", "LIENS-OK");
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, ["mixte", "compte"]);
  assert.match(notice, /not restored: mixte, compte \(/);
});

test("une classe reconstruite au chargement retrouve les noms dont elle dépend", limit, async t => {
  // __reduce__ appelle une fonction de cellule qui cherche Point dans les globales ; __setstate__ lit json, importé en cellule.
  const { old, notice } = await resumeAndRun(t, [
    "import json", "def make_point(x, y): return Point(x, y)",
    "class Point:", "    def __init__(self, x, y): self.x, self.y = x, y", "    def __reduce__(self): return (make_point, (self.x, self.y))",
    "p = Point(1, 2)", "history = [p]",
    "class Settings:", "    def __init__(self): self.raw = '{\"a\": 1}'", "    def __getstate__(self): return {'raw': self.raw}",
    "    def __setstate__(self, state): self.raw, self.data = state['raw'], json.loads(state['raw'])",
    "settings = Settings()",
  ].join("\n"), [
    "assert isinstance(p, Point) and history[0] is p and (p.x, p.y) == (1, 2), 'point mal reconstruit'",
    "assert settings.data == {'a': 1}", "print('CHARGE-OK')",
  ].join("\n"), "CHARGE-OK");
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, []);
  assert.doesNotMatch(notice, /not restored/);
});

test("un nom relu à la seconde passe garde ses liens avec les noms suivants", limit, async t => {
  // result, d'abord None, garde sa place avant json : son __setstate__ échoue au premier passage et réussit au second.
  // Les noms suivants doivent alors désigner ses objets, pas une copie de secours.
  const { notice } = await resumeAndRun(t, [
    "result = None", "import json", "class Settings:", "    def __init__(self):", "        self.data = {'k': [1]}",
    "    def __setstate__(self, state):", "        self.__dict__.update(state)", "        self.parsed = json.loads('1')",
    "result = Settings()", "alias = result.data",
  ].join("\n"), [
    "assert isinstance(result, Settings), 'instance détachée de sa classe'", "assert alias is result.data, 'copie de secours prise à tort'",
    "print('SECONDE-OK')",
  ].join("\n"), "SECONDE-OK");
  assert.doesNotMatch(notice, /not restored/);
});

test("une variable qui ne se relit pas n'emporte que les noms qui en dépendent", limit, async t => {
  // Un fichier ouvert par descripteur se sauvegarde mais refuse de se relire. items, défini après bag, désigne une liste
  // rangée dans bag : il revient, et seuls raw et bag, qui contient le fichier, sont perdus.
  const { notice } = await resumeAndRun(t, [
    "import os, tempfile", "raw = os.fdopen(tempfile.mkstemp()[0], 'r+')",
    "class Item: pass", "bag = [[Item(), Item()], raw]", "items = bag[0]", "class Other: pass", "other = Other()", "empty = ()",
  ].join("\n"), [
    "assert 'raw' not in globals() and 'bag' not in globals()",
    "assert len(items) == 2 and isinstance(items[0], Item) and isinstance(other, Other) and empty == ()", "print('ISOLE-OK')",
  ].join("\n"), "ISOLE-OK");
  assert.match(notice, /not restored: raw, bag \(/);
});

test("une exception qui ne se relit pas n'emporte pas les objets de la bibliothèque standard qu'elle partage", limit, async t => {
  // HTTPError se sauvegarde mais ne se relit pas. note et pol partagent avec elle la politique du module email :
  // ils reviennent quand même.
  const { notice } = await resumeAndRun(t, [
    "import email.message, email.policy, urllib.error",
    "err = urllib.error.HTTPError('u', 404, 'nf', email.message.Message(), None)",
    "note = email.message.Message()", "pol = email.policy.compat32",
  ].join("\n"), [
    "assert 'err' not in globals()",
    "assert isinstance(note, email.message.Message) and type(pol).__name__ == 'Compat32'", "print('EXCEPTION-OK')",
  ].join("\n"), "EXCEPTION-OK");
  assert.match(notice, /not restored: err \(/);
});

test("une classe d'un module disparu n'emporte pas les autres classes", limit, async t => {
  // Job dépend d'un module supprimé avant la reprise. Les dataclasses suivantes partagent avec elle des objets internes
  // de la bibliothèque standard : elles reviennent quand même.
  const { notice } = await resumeAndRun(t, [
    "import dataclasses, os, shutil, sys, tempfile", "lib = tempfile.mkdtemp()",
    "with open(os.path.join(lib, 'disparu.py'), 'w') as source: source.write('class Piece:\\n    pass\\n')",
    "sys.path.insert(0, lib)", "import disparu",
    "@dataclasses.dataclass", "class Job:", "    piece: disparu.Piece", "job = Job(disparu.Piece())",
    "@dataclasses.dataclass", "class Order:", "    id: int", "orders = [Order(1), Order(2)]",
    "sys.path.remove(lib)", "shutil.rmtree(lib)", "del lib, source",
  ].join("\n"), [
    "assert 'Job' not in globals() and 'job' not in globals()",
    "assert isinstance(orders[1], Order) and orders[1] == Order(2) and repr(orders[0]) == 'Order(id=1)'", "print('CLASSES-OK')",
  ].join("\n"), "CLASSES-OK");
  assert.match(notice, /not restored: disparu, Job, job \(/);
});

test("une classe d'un module du dossier de lancement est restaurée", limit, async t => {
  // Le dossier de lancement entre dans sys.path au bootstrap : la restauration, qui le précède, doit déjà y importer.
  const cwd = mkdtempSync(join(tmpdir(), "harness-reprise-cwd-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "outils.py"), "class Outil:\n    pass\n\ndef fabrique():\n    def interne():\n        return 7\n    return interne\n");
  const { notice } = await resumeAndRun(t, [
    "import dataclasses, outils", "@dataclasses.dataclass", "class Tache:", "    outil: outils.Outil",
    "tache = Tache(outils.Outil())", "rappel = outils.fabrique()", "rappels = [rappel]",
  ].join("\n"), [
    "assert isinstance(tache.outil, outils.Outil) and rappel() == 7", "assert rappels[0] is rappel, 'fonction dupliquée'", "print('DOSSIER-OK')",
  ].join("\n"), "DOSSIER-OK", cwd);
  assert.doesNotMatch(notice, /not restored/);
});

test("un fichier restauré fermé se sauvegarde encore à la reprise suivante", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const first = await start(model => ++calls === 1 ? cell(model, "import tempfile\nfh = open(tempfile.mkstemp()[1], 'w')") : reply(model, "Prêt"));
  await first.session.runTurn("Ouvre un fichier");
  await first.close();
  let notice = "", result = "";
  const run = (marker: string): StreamFn => (model, context) => {
    if (!notice) { notice = JSON.stringify(context.messages.at(-1)); return cell(model, `assert 'restored from snapshot' in repr(fh)\nprint('${marker}')`, "python-2"); }
    result = JSON.stringify(context.messages.at(-1));
    return reply(model, "Vérifié");
  };
  const second = await start(run("SOUCHE-1"), { resume: await load(first.id) });
  await second.session.runTurn("Vérifie le fichier");
  assert.match(result, /SOUCHE-1/, result);
  assert.deepEqual(second.events().find(event => event.type === "resume_saved")?.data.skipped, []);
  await second.close();
  notice = "";
  const third = await start(run("SOUCHE-2"), { resume: await load(second.id) });
  await third.session.runTurn("Vérifie encore le fichier");
  assert.match(result, /SOUCHE-2/, result);
  assert.doesNotMatch(notice, /not restored/);
});

test("un objet qui laisse lui-même sa ressource vivante de côté est restauré", limit, async t => {
  // Le pickle de Client passe par __getstate__ et celui d'une exception laisse sa trace : ni le socket ni les frames ne sont atteints.
  const { old } = await resumeAndRun(t, [
    "import socket", "class Client:", "    def __init__(self): self.sock, self.host = socket.socket(), 'local'",
    "    def __getstate__(self): return {'host': self.host}", "client = Client()",
    "try:", "    1 / 0", "except ZeroDivisionError as error:", "    err = error",
  ].join("\n"), "assert client.host == 'local' and isinstance(err, ZeroDivisionError)\nprint('ETAT-OK')", "ETAT-OK");
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, []);
});

test("un processus subprocess vivant est signalé au lieu de revenir terminé avec succès", limit, async t => {
  // Repris, un Popen n'est plus l'enfant du kernel : poll() y répond 0 même si le processus tourne encore ou a échoué.
  const { old, notice } = await resumeAndRun(t, [
    "import subprocess", "avant = [1]", "vivant = subprocess.Popen(['sleep', '60'])", "pid = vivant.pid", "lot = {'p': vivant, 'mesure': 7}",
    "class Service(subprocess.Popen): pass", "derive = Service(['true'])", "import os", "os.waitid(os.P_PID, derive.pid, os.WEXITED | os.WNOWAIT)",
    "class Recette(subprocess.Popen):", "    def __reduce__(self): return (dict, ([('cmd', self.args)],))", "recette = Recette(['true'])",
    "fini = subprocess.Popen(['sh', '-c', 'exit 3'])", "fini.wait()", "apres = [avant]",
  ].join("\n"), [
    "import os, signal", "os.kill(pid, signal.SIGKILL)", "assert not {'vivant', 'lot', 'derive'} & set(globals())",
    "assert apres[0] is avant", "assert fini.poll() == 3, fini.poll()", "assert recette == {'cmd': ['true']}", "print('ETAT-OK')",
  ].join("\n"), "ETAT-OK");
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, ["vivant", "lot", "derive"]);
  assert.match(notice, /not restored: vivant, lot, derive /);
});

test("un process terminé revient avec son résultat, un process vivant est signalé", limit, async t => {
  const { old, notice } = await resumeAndRun(t, [
    "fini = await process.start('echo un; echo deux; exit 3')", "await fini.wait()", "lot = {'job': fini, 'mesure': 7}",
    "tardif = await process.start('(sleep 0.3; echo tard) & echo tot')", "vivant = await process.start('sleep 60')",
    "descendant = await process.start('sleep 60 & echo a')", "await descendant.wait()",
    "import asyncio, dill", "while (await tardif.status()).running: await asyncio.sleep(0.05)",
    // La copie ne consomme pas l'avis de fin d'une commande que l'agent n'a pas encore lue.
    "discret = await process.start('true')", "while not discret._handle._reaped: await asyncio.sleep(0.02)",
    "etat = discret._handle._notice_state", "dill.dumps(discret)", "intact = (etat.name, discret._handle._notice_state.name)",
  ].join("\n"), [
    "import dill", "assert intact == ('QUEUED', 'QUEUED'), intact", "assert await tardif.tail() == 'tot\\ntard' and (await tardif.wait()).output == 'tot\\n'",
    "assert lot['job'] is fini and lot['mesure'] == 7", "etat = await fini.status()", "assert etat == {'pid': fini.pid, 'running': False, 'exit_code': 3}, etat",
    "assert await fini.tail(1) == 'deux'", "attendu = await fini.wait(timeout=5)", "assert attendu.output == 'un\\ndeux\\n' and await fini.stop() == attendu",
    "assert repr(fini) == f'Job(pid={fini.pid}, running=False)'", "assert await dill.loads(dill.dumps(fini)).wait() == attendu",
    "assert not {'vivant', 'descendant'} & set(globals())", "print('ETAT-OK')",
  ].join("\n"), "ETAT-OK");
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, ["vivant", "descendant"]);
  assert.match(notice, /not restored: vivant, descendant /);
});

test("un avertissement Python ne rend pas la sauvegarde partielle", limit, async t => {
  const { start } = setup(t);
  const scripts = ["import warnings\nwarnings.warn('essai')\nassert '__warningregistry__' in globals()\ngarde = 1"];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model, "fin"));
  await old.session.runTurn("avertis");
  const saved = old.events().find(event => event.type === "resume_saved")?.data;
  assert.deepEqual([saved?.state, saved?.skipped], ["complete", []]);
});

test("un objet qui refuse l'inspection ne bloque pas la sauvegarde", limit, async t => {
  // Un weakref.proxy mort lève ReferenceError dès qu'on lit son __class__ ; la métaclasse lève dès qu'on compare ses classes.
  const { old } = await resumeAndRun(t, [
    "import weakref", "class Cible: pass", "cible = Cible()", "proxy = weakref.proxy(cible)", "del cible", "valeur = 1",
    "class Piege:", "    def __bool__(self): raise TypeError('comparaison piégée')",
    "class Meta(type):", "    def __eq__(cls, other): return Piege()", "    __hash__ = type.__hash__",
    "class Model(metaclass=Meta): pass", "m = Model()",
  ].join("\n"), "assert valeur == 1 and isinstance(m, Model)\nprint('PROXY-OK')", "PROXY-OK");
  assert.equal(old.events().find(event => event.type === "resume_saved")?.data.python, "python");
});

test("le budget total garde les variables qui y tiennent", limit, () => {
  // Dix dicts liés par cfg dépassent ensemble le budget de 64 Kio : ceux qui tiennent restent, avec cfg.
  const script = [
    "import json, os, sys, tempfile", "sys.path.insert(0, 'python')", "from rlm import repl",
    "cfg = {'k': 1}", "ns = {'cfg': cfg, **{f't{i}': {'cfg': cfg, 'blob': bytes([i]) * 10_000} for i in range(10)}}",
    "with tempfile.TemporaryDirectory() as folder:",
    "    result = repl._snapshot_state(ns, os.path.join(folder, 'state.bin'), os.path.join(folder, 'manifest.json'), max_bytes=64 * 1024, max_variable_bytes=16 * 1024)",
    "print(json.dumps(result))",
  ].join("\n");
  const run = spawnSync(resolve(".venv/bin/python"), ["-c", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout.trim().split("\n").at(-1)!);
  assert.ok(result.saved.includes("cfg") && result.saved.length >= 6, run.stdout);
  assert.deepEqual(new Set(result.skipped.map((row: { reason: string }) => row.reason)), new Set(["exceeds aggregate snapshot size cap"]));
  assert.equal(result.saved.length + result.skipped.length, 11);
});

test("la mémoire de la sauvegarde ne grandit pas avec le nombre de variables", limit, () => {
  // Pic tracé par tracemalloc : dix variables de 5 000 dicts ne doivent pas coûter dix fois une seule.
  const script = [
    "import json, os, sys, tempfile, tracemalloc, types", "sys.path.insert(0, 'python')", "from rlm import repl",
    "def peak(count):",
    "    ns = {f't{k}': [{'id': i, 'nom': f'ligne {i}'} for i in range(5000)] for k in range(count)}",
    "    with tempfile.TemporaryDirectory() as folder:",
    "        tracemalloc.start()",
    "        repl._snapshot_state(ns, os.path.join(folder, 'state.bin'), os.path.join(folder, 'manifest.json'))",
    "        top = tracemalloc.get_traced_memory()[1]",
    "        tracemalloc.stop()",
    "    return top",
    "print(json.dumps([peak(1), peak(10)]))",
  ].join("\n");
  const run = spawnSync(resolve(".venv/bin/python"), ["-c", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  const [one, ten] = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as [number, number];
  assert.ok(ten < 2 * one, `pic pour une variable : ${one} octets ; pour dix : ${ten}`);
});

test("les données simples passent par le pickler C, avec les octets et les partages de dill", limit, () => {
  // Le premier passage refuse le pickler C : dill copie alors tous les noms, comme référence.
  const script = [
    "import json, os, sys, tempfile, types", "sys.path.insert(0, 'python')", "import dill", "from rlm import repl",
    "class Reglage:", "    def __init__(self, lignes): self.lignes = lignes",
    "lignes = [{'id': i, 'nom': f'ligne {i}', 'ref': (i, [i / 3])} for i in range(3000)]", "boucle = {'soi': []}", "boucle['soi'].append(boucle)",
    "ns = {'lignes': lignes, 'paires': lignes[::2], 'reglage': Reglage(lignes), 'boucle': boucle, 'apres': [lignes[1], boucle, None, {1.5, b'x'}], 'gros': 'x' * 400_000,",
    "  'texte': ['é' * 5000], 'livre': 'é' * 400_000}", "weigh = lambda: [sys.getsizeof(ns['texte'][0]), sys.getsizeof(ns['livre'])]", "before = weigh()",
    "current, slow, dump = None, [], dill.Pickler.dump",
    "def name(value):", "    global current", "    current = value",
    "def traced(self, value):", "    if current is not None: slow.append(current)", "    return dump(self, value)",
    "dill.Pickler.dump = traced",
    "def copy():",
    "    tables, back = [], {}", "    slow.clear()", "    name(None)",
    "    with tempfile.TemporaryDirectory() as folder:", "        path = os.path.join(folder, 'state.bin')",
    "        result = repl._snapshot_state(ns, path, os.path.join(folder, 'manifest.json'), max_variable_bytes=300_000, on_shared=tables.append, on_name=name)",
    "        with open(path, 'rb') as fh: data = fh.read()", "        repl._restore_state(back, path)",
    "    linked = back['paires'][1] is back['lignes'][2] and back['reglage'].lignes is back['lignes'] and back['apres'][1] is back['boucle'] is back['boucle']['soi'][0]",
    "    return data, len(tables[0]), list(slow), result['skipped'], linked",
    "class Refused:", "    def __init__(self, *args, **options): self.memo = {}", "    def dump(self, value): raise RuntimeError('refused')", "    def clear_memo(self): pass",
    "real = repl.pickle", "repl.pickle = types.SimpleNamespace(**{**vars(real), 'Pickler': Refused})", "reference = copy()", "repl.pickle = real", "fast = copy()",
    "print(json.dumps({'fast': fast[1:], 'reference': reference[1:], 'same': fast[0] == reference[0], 'heavier': weigh() != before}))",
  ].join("\n");
  const run = spawnSync(resolve(".venv/bin/python"), ["-c", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  const { fast, reference, same, heavier } = JSON.parse(run.stdout.trim().split("\n").at(-1)!);
  assert.deepEqual(fast[1], ["reglage", "texte", "livre"], "seuls un objet du code de l'agent et un long texte accentué passent par dill");
  assert.deepEqual(reference[1], ["lignes", "paires", "reglage", "boucle", "apres", "gros", "texte", "livre"]);
  assert.equal(heavier, false, "le pickler C laisserait dans chaque texte accentué une copie UTF-8 pour toute sa vie");
  assert.ok(same, "le fichier est celui que dill écrit");
  assert.equal(fast[0], reference[0], "les mêmes objets sont partageables");
  assert.deepEqual([fast[2], fast[3]], [["gros", "livre"].map(name => ({ name, reason: "exceeds per-variable snapshot size cap" })), true]);
});

test("une donnée de la bibliothèque standard ne reçoit pas de copie de secours", limit, () => {
  // Des lignes avec une date et une vue sur la moitié : rien ne peut y échouer à la relecture, donc aucune copie de secours.
  const script = [
    "import datetime, json, os, sys, tempfile", "sys.path.insert(0, 'python')", "from rlm import repl",
    "rows = [{'id': i, 'quand': datetime.datetime(2026, 1, 1) + datetime.timedelta(days=i)} for i in range(100)]",
    "ns = {'rows': rows, 'evens': rows[::2]}",
    "with tempfile.TemporaryDirectory() as folder:", "    path = os.path.join(folder, 'state.bin')",
    "    repl._snapshot_state(ns, path, os.path.join(folder, 'manifest.json'))",
    "    with open(path, 'rb') as fh:", "        fh.read(len(repl._SNAPSHOT_MAGIC))",
    "        keys = [key for key, _ in repl._read_snapshot_records(fh, repl.DEFAULT_SNAPSHOT_MAX_BYTES, repl.DEFAULT_SNAPSHOT_MAX_VARIABLE_BYTES)]",
    "print(json.dumps(keys))",
  ].join("\n");
  const run = spawnSync(resolve(".venv/bin/python"), ["-c", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  const keys = JSON.parse(run.stdout.trim().split("\n").at(-1)!) as unknown[];
  assert.deepEqual(keys.filter(key => Array.isArray(key)), [], run.stdout);
  assert.ok(keys.includes("rows") && keys.includes("evens"), run.stdout);
});

test("une copie Python d'un ancien format reprend la conversation et nomme les variables perdues", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "valeur = 42") : reply(model, "Prêt"));
  await old.session.runTurn("Prépare l'état");
  await old.close();
  const generation = join(old.resumeDir, JSON.parse(readFileSync(join(old.resumeDir, "current.json"), "utf8")).version);
  const state = join(generation, "python", "state.bin");
  writeFileSync(state, Buffer.from("PRIME-AGENT-KERNEL-SNAPSHOT-V2\n"));
  const integrity = JSON.parse(readFileSync(join(generation, "integrity.json"), "utf8"));
  const bytes = readFileSync(state);
  integrity.files["python/state.bin"] = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  writeFileSync(join(generation, "integrity.json"), JSON.stringify(integrity) + "\n");
  let notice = "";
  const next = await start((model, context) => { notice = JSON.stringify(context.messages.at(-1)); return reply(model, "Compris"); }, { resume: await load(old.id) });
  assert.equal(await next.session.runTurn("Où en sommes-nous ?"), "Compris");
  assert.match(notice, /0 variables restored; not restored: valeur/);
  assert.deepEqual(next.events()[0]?.data.failed, ["valeur"]);
});

test("un échec de sauvegarde ne casse pas le tour", limit, async t => {
  const { start, load } = setup(t);
  const { session, events, resumeDir, id, close } = await start(model => reply(model, "Réponse normale"));
  writeFileSync(resumeDir, "Obstacle", { mode: 0o600 });
  assert.equal(await session.runTurn("Premier tour"), "Réponse normale");
  assert.equal(session.lastSave?.state, "failed");
  await session.waitForResumeSave();
  assert.match(String((events().find(event => event.type === "resume_save_failed")?.data.reason as { text: string })?.text), /private/);
  assert.equal(session.closed, false);
  rmSync(resumeDir);
  assert.equal(await session.runTurn("Deuxième tour"), "Réponse normale");
  await close();
  assert.equal((await load(id)).transcript.turns, 2);
});

test("une session encore ouverte ne se reprend pas", limit, async t => {
  const { start, load, cli, root } = setup(t);
  const { session, id, log } = await start(model => reply(model, "En cours"));
  await assert.rejects(load(id), /still active/);
  await session.runTurn("Tour sauvegardé, session ouverte");
  await session.waitForResumeSave();
  // Simule explicitement une identité ps indisponible, même hors du bac à sable.
  writeFileSync(join(log.directory, "session.json"), JSON.stringify({ ...log.identity, processStarted: null, processStartedUtc: null }));
  for (const mode of ["--chat", "--serve"] as const) {
    const command = cli(mode, [id]);
    assert.equal(command.status, 1, command.stderr);
    assert.match(command.stderr, /Session .* is still active/);
  }
  assert.deepEqual(readdirSync(root), [id]);
});

test("les fichiers de reprise restent privés et hors du journal", limit, async t => {
  const { start, load } = setup(t);
  const secret = "SECRET_TRANSCRIPT_PRIVE";
  const value = "SORTIE_PYTHON_JAMAIS_JOURNALISEE";
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "valeur = bytes.fromhex('" + Buffer.from(value).toString("hex") + "').decode()\nprint(valeur)") : reply(model, "C'est fait"), { secrets: [secret] });
  await old.session.runTurn(secret);
  await old.close();
  const resume = await load(old.id);
  assert.ok(resume.snapshot);
  const version = resume.versionDirectory;
  for (const path of [old.resumeDir, version, resume.snapshot]) assert.equal(lstatSync(path).mode & 0o777, 0o700, path);
  for (const path of [join(old.resumeDir, "current.json"), join(version, "transcript.json"), join(version, "history.json"),
    join(resume.snapshot, "state.bin"), join(resume.snapshot, "manifest.json")]) assert.equal(lstatSync(path).mode & 0o777, 0o600, path);
  assert.match(JSON.stringify(resume.transcript.messages), new RegExp(secret));
  assert.match(JSON.stringify(resume.history.outputs), new RegExp(value));
  assert.ok(readFileSync(join(resume.snapshot, "state.bin")).includes(value));
  const log = readFileSync(old.log.path, "utf8");
  assert.doesNotMatch(log, new RegExp(`${secret}|${value}|transcript\\.json`));
  assert.match(log, /REDACTED/);
});

test("le moteur détaché reprend une session", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "Réponse du moteur initiale"));
  const open = (source: typeof old) => {
    const hub = new EngineHub(source.session, source.log);
    const frames: EngineMessage[] = [];
    const peer = { send: (json: string) => frames.push(JSON.parse(json)), close() {}, buffered: () => 0 };
    hub.attach(peer);
    t.after(() => hub.close("Fin de l’essai."));
    const send = (text: string, id = "1") => hub.handle(peer, JSON.stringify({ type: "send", id, text }));
    return { hub, frames, send };
  };
  const first = open(old);
  first.send("Ancienne consigne");
  await first.hub.waitForTurn();
  assert.equal(first.frames.at(-1)?.type, "result");
  assert.equal(old.events().some(event => event.type === "resume_saved"), true);
  await old.close();
  const sourceIds = new Set(old.events().map(event => event.sessionId));
  let calls = 0;
  const next = await start((model, context) => {
    ++calls;
    assert.match(JSON.stringify(context.messages), /Ancienne consigne.*Réponse du moteur initiale/);
    return reply(model, "Le moteur s'en souvient");
  }, { resume: await load(old.id) });
  const second = open(next);
  const replay = second.frames.flatMap(frame => frame.type === "event" ? [frame.event] : []);
  assert.ok(replay.every(event => !sourceIds.has(event.sessionId)));
  const resumed = replay.find(event => event.type === "session_resumed");
  assert.equal(resumed?.data.from, old.id);
  assert.equal((resumed?.data.lastUser as { text: string })?.text, "Ancienne consigne");
  assert.equal((resumed?.data.lastAssistant as { text: string })?.text, "Réponse du moteur initiale");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const execute = next.session.runtime.execute.bind(next.session.runtime);
  next.session.runtime.execute = async (code, ...args) => { if (code.includes("_harness_fork.snapshot_for_resume")) await gate; return execute(code, ...args); };
  try {
    second.send("Continue");
    while (calls === 0) await setImmediate(undefined, { signal: t.signal });
    assert.equal(second.frames.some(frame => frame.type === "result"), false);
    assert.equal(calls, 1);
  } finally { release(); }
  await second.hub.waitForTurn();
  assert.deepEqual(second.frames.at(-1), { type: "result", turnId: `${next.id}:1`, ok: true, text: "Le moteur s'en souvient" });
  second.send("Tour suivant", "2");
  await second.hub.waitForTurn();
  assert.equal(calls, 2);
  await next.close();
  assert.equal((await load(next.id)).transcript.turns, 3);
});

test("le mode one-shot et les benchmarks ne sauvegardent rien", limit, async t => {
  const { start } = setup(t);
  const oneShot = await start(model => reply(model, "Ponctuel"), {}, "one-shot");
  assert.equal(await oneShot.session.run("Une demande"), "Ponctuel");
  assert.equal(existsSync(oneShot.resumeDir), false);
  const benchmark = await start(model => reply(model, "Évaluation"), { resumeSave: undefined });
  await benchmark.session.run("Demande d’un benchmark");
  assert.equal(existsSync(benchmark.resumeDir), false);
});

test("la version publiée survit à une sauvegarde interrompue et les orphelins sont nettoyés", limit, async t => {
  const { start, load } = setup(t);
  const { session, id, close, resumeDir } = await start(model => reply(model, "OK"));
  await session.runTurn("Version publiée");
  await session.waitForResumeSave();
  const pointer = join(resumeDir, "current.json");
  const previous = readFileSync(pointer, "utf8");
  const temp = join(resumeDir, "current-aaaaaaaa.tmp");
  const orphan = join(resumeDir, "2");
  mkdirSync(orphan, { mode: 0o700 });
  writeFileSync(join(orphan, "transcript.json"), "{", { mode: 0o600 });
  writeFileSync(temp, '{"version":"2"}', { mode: 0o600 });
  assert.equal(readFileSync(pointer, "utf8"), previous);
  assert.match(readFileSync(join(resumeDir, "1/transcript.json"), "utf8"), /Version publiée/);
  await session.runTurn("Publication suivante");
  await close();
  assert.deepEqual(readdirSync(resumeDir).sort(), ["1", "2", "current.json", "previous.json"]);
  assert.equal(existsSync(temp), false);
  mkdirSync(join(resumeDir, "3"), { mode: 0o700 });
  writeFileSync(join(resumeDir, "3/transcript.json"), "{", { mode: 0o600 });
  writeFileSync(temp, '{"version":"3"}', { mode: 0o600 });
  assert.equal((await load(id)).transcript.turns, 2);
});

test("une reprise crée une sauvegarde à son tour et prolonge exactement le transcript", limit, async t => {
  const { start, load, cli, root } = setup(t);
  const old = await start(model => reply(model, "Première réponse"));
  await old.session.runTurn("Premier tour");
  await old.close();
  const base = await load(old.id);
  const next = await start(model => reply(model, "Deuxième réponse"), { resume: base });
  next.session.configure({ model: otherModel, effort: "low" });
  await next.session.runTurn("Deuxième tour");
  await next.close();
  const resumed = await load(next.id);
  assert.equal(resumed.transcript.model, otherModel);
  assert.equal(resumed.transcript.effort, "low");
  assert.equal(resumed.transcript.turns, 2);
  assert.deepEqual(resumed.transcript.messages.slice(0, base.transcript.messages.length), base.transcript.messages);
  assert.deepEqual(await load(old.id), base);
  const before = new Set(readdirSync(root));
  const command = cli("--chat", [next.id, "--debug"], "/new\n/exit\n", selector);
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, /agent=main model=openai\/gpt-4\.1-mini requested=low/);
  const created = readdirSync(root).filter(name => !before.has(name) && name !== "auth");
  assert.equal(created.length, 2);
  const identities = created.map(name => JSON.parse(readFileSync(join(root, name, "session.json"), "utf8")));
  assert.deepEqual(identities.map(identity => identity.resumedFrom ?? "").sort(), ["", next.id]);
  assert.deepEqual(await load(next.id), resumed);
  const third = await start(model => reply(model, "Troisième réponse"), { resume: resumed });
  assert.equal(third.session.thinking.requestedThinkingLevel, "low");
  await third.session.runTurn("Troisième tour");
  await third.close();
  assert.equal((await load(third.id)).transcript.turns, 3);
});

test("le journal masque les noms non sérialisables et borne les extraits de reprise", limit, async t => {
  const { start, load } = setup(t);
  const secret = "SECRET_DANS_VARIABLE";
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, `variable_${secret} = (x for x in range(3))`) : reply(model, `Fin ${secret}`), { secrets: [secret] });
  await old.session.runTurn("x".repeat(SESSION_EXCERPT_CHARS - 3) + secret + " encore");
  await old.close();
  const next = await start(model => reply(model, "OK"), { secrets: [secret], resume: await load(old.id) });
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, ["variable_[REDACTED]"]);
  const resumed = next.events().find(event => event.type === "session_resumed");
  assert.deepEqual(resumed?.data.failed, ["variable_[REDACTED]"]);
  assert.equal((resumed?.data.lastUser as { text: string }).text.length, SESSION_EXCERPT_CHARS);
  assert.equal((resumed?.data.lastUser as { truncated: boolean }).truncated, true);
  assert.match((resumed?.data.lastAssistant as { text: string }).text, /REDACTED/);
  assert.doesNotMatch(readFileSync(next.log.path, "utf8"), new RegExp(secret));
});

test("la reprise conserve la vue compactée et la variable Python avec la compaction active", limit, async t => {
  const { start, load, root } = setup(t);
  const compaction = { directory: join(root, "compact-1"), objective: "Se souvenir de la valeur", thresholdTokens: 14000, keepRecentTokens: 20 };
  let calls = 0;
  const old = await start((model, _context, options) => {
    if (options?.sessionId?.endsWith(":compaction")) return reply(model, "Synthèse gardée : le code est 314.");
    return ++calls === 2 ? cell(model, "code = 314\nprint('DETAIL-ANCIEN-' + 'x'*22000)") : reply(model, "Étape terminée");
  }, { replDisplayChars: 32768, compaction });
  await old.session.runTurn("Tour de départ");
  await old.session.runTurn("Produis un grand détail");
  await old.session.waitForResumeSave();
  await old.session.compaction!.handle({ type: "compaction.compact" });
  await old.session.runTurn("Clôture");
  assert.equal(old.session.compaction?.status().status, "published", JSON.stringify(old.session.compaction?.status()));
  await old.close();
  const resume = await load(old.id);
  assert.match(JSON.stringify(resume.transcript.messages), /Synthèse gardée/);
  assert.doesNotMatch(JSON.stringify(resume.transcript.messages), /DETAIL-ANCIEN/);
  calls = 0;
  const next = await start((model, context) => {
    assert.match(JSON.stringify(context.messages), /Synthèse gardée/);
    return ++calls === 1 ? cell(model, "assert code == 314\nassert (await compaction.status())['status'] == 'idle'\nprint('COMPACTION-OK')", "suite")
      : reply(model, JSON.stringify(context.messages.at(-1)).includes("COMPACTION-OK") ? "Code retrouvé" : "Python perdu");
  }, { resume, compaction: { ...compaction, directory: join(root, "compact-2") } });
  assert.equal(await next.session.runTurn("Vérifie le code"), "Code retrouvé");
  await next.close();
  assert.equal((await load(next.id)).transcript.turns, 4);
});

test("la sélection prend savedAt et refuse les sources non privées, incompatibles ou étrangères", limit, async t => {
  const { start, load, root } = setup(t);
  assert.deepEqual(parseSubagentsArgs(["--serve", "--port", "0", "--resume", "abc", "--allow-origin", "http://localhost"]).resume, { id: "abc" });
  const first = await start(model => reply(model, "Le premier"));
  await first.session.runTurn("Plus tôt");
  await first.close();
  const base = await load(first.id);
  const second = await start(model => reply(model, "Le second"));
  await second.session.runTurn("Plus tard");
  await second.close();
  assert.equal((await load()).transcript.sessionId, second.id);
  const transcript = join(base.versionDirectory, "transcript.json");
  // Ancien format, sans empreinte. Les nouvelles générations refusent toute modification du transcript.
  rmSync(join(base.versionDirectory, "integrity.json"));
  delete base.transcript.integrity;
  writeFileSync(transcript, JSON.stringify({ ...base.transcript, savedAt: "2099-01-01T00:00:00.000Z" }));
  assert.equal((await load()).transcript.sessionId, first.id);
  await assert.rejects(load("pas-un-id"), /Unknown session ID/);
  const collision = first.id.slice(0, -1) + (first.id.endsWith("a") ? "b" : "a");
  mkdirSync(join(root, collision), { mode: 0o700 });
  await assert.rejects(load(first.id.slice(0, -1)), /Ambiguous session ID/);
  const empty = await start(model => reply(model, "Aucun tour"));
  await empty.close();
  await assert.rejects(load(empty.id), /No saved session/);
  await assert.rejects(loadResume(root, dirname(process.cwd()), first.id), /Run the command again in/);
  assert.ok(base.snapshot);
  const state = join(base.snapshot, "state.bin");
  chmodSync(state, 0o644);
  await assert.rejects(load(first.id), /private/);
  chmodSync(state, 0o600);
  renameSync(state, state + ".origin");
  symlinkSync(state + ".origin", state);
  await assert.rejects(load(first.id), /symbolic links/);
  rmSync(state);
  renameSync(state + ".origin", state);
  writeFileSync(transcript, JSON.stringify({ ...base.transcript, schemaVersion: 999 }));
  await assert.rejects(load(first.id), /Unknown transcript\.json version/);
  writeFileSync(transcript, "{");
  await assert.rejects(load(first.id), /transcript\.json is unreadable/);
});

test("les tours en échec et interrompus publient aussi un point de reprise", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0, began!: () => void;
  const streaming = new Promise<void>(resolve => { began = resolve; });
  const old = await start((model, _context, options) => {
    if (++calls === 1) return response(model, [], "error");
    const stream = createAssistantMessageEventStream();
    options!.signal!.addEventListener("abort", () => {
      stream.push({ type: "error", reason: "aborted", error: { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
        stopReason: "aborted", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
      stream.end();
    }, { once: true });
    began();
    return stream;
  });
  await assert.rejects(old.session.runTurn("Tour en échec"), /Provider error/);
  const turn = old.session.runTurn("Tour interrompu");
  await streaming;
  old.session.interrupt();
  await assert.rejects(turn, /Turn interrupted/);
  assert.equal(old.session.closed, false);
  await old.close();
  assert.equal(old.events().filter(event => event.type === "resume_saved").length, 2);
  assert.equal((await load(old.id)).transcript.turns, 2);
});

test("l'avis de reprise survit à un échec et reste unique pendant le tour avec outil", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "Premier contexte"));
  await old.session.runTurn("Premier tour");
  await old.close();
  const calls: string[] = [];
  const next = await start((model, context) => {
    calls.push(JSON.stringify(context.messages));
    if (calls.length === 1) return response(model, [], "error");
    if (calls.length === 2) return cell(model, "print('OUTIL-OK')");
    return reply(model, "Terminé");
  }, { resume: await load(old.id) });
  await assert.rejects(next.session.runTurn("Première tentative"), /Provider error/);
  assert.equal(await next.session.runTurn("Nouvelle tentative"), "Terminé");
  assert.equal(await next.session.runTurn("Encore un tour"), "Terminé");
  assert.equal(calls.length, 4);
  for (const [index, call] of calls.entries()) {
    assert.equal(call.split("Session resumed").length - 1, 1);
    if (index > 0) assert.match(call, /Session resumed[^\]]*\].*Nouvelle tentative/);
  }
  assert.match(calls[0]!, /Session resumed.*Première tentative/);
  assert.match(calls[2]!, /OUTIL-OK/);
  await next.close();
  const { messages } = (await load(next.id)).transcript;
  assert.equal(JSON.stringify(messages).split("Session resumed").length - 1, 1);
  assert.match(JSON.stringify(messages.find(message => message.role === "user" && JSON.stringify(message.content).includes("Nouvelle tentative"))),
    /Session resumed.*Nouvelle tentative/);
});

test("la copie Python réussit dès la première sauvegarde après avoir vidé sys.path", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "valeur = 42\nsys.path[:] = []") : reply(model, "OK"));
  await old.session.runTurn("Vide le chemin des imports");
  await old.close();
  assert.equal(old.events().some(event => event.type === "resume_save_failed"), false);
  const resume = await load(old.id);
  assert.equal(resume.transcript.python, "python");
  calls = 0;
  const next = await start((model, context) => ++calls === 1 ? cell(model, "assert valeur == 42\nprint('VALEUR-OK')", "verifier")
    : reply(model, JSON.stringify(context.messages.at(-1)).includes("VALEUR-OK") ? "Valeur retrouvée" : "Valeur perdue"), { resume });
  assert.equal(await next.session.runTurn("Vérifie la valeur"), "Valeur retrouvée");
});

test("une copie Python en échec publie le transcript et le chat signale une fois chaque série", limit, async t => {
  const { start, load, cli } = setup(t);
  let output = "";
  const ui = new ChatUI({ terminal: false, onInterrupt() {}, output: new Writable({
    write(chunk, _encoding, done) { output += chunk.toString(); done(); },
  }) });
  t.after(() => ui.close());
  const old = await start(model => reply(model, "Réponse conservée"), { onTrace: ui.trace });
  const execute = old.session.runtime.execute.bind(old.session.runtime);
  let fail = true;
  old.session.runtime.execute = (code, ...args) => {
    if (fail && code.includes("_harness_fork.snapshot_for_resume")) {
      return execute(code.replace("    _harness_fork.snapshot_for_resume", "    raise RuntimeError('Copie indisponible')\n    _harness_fork.snapshot_for_resume"), ...args);
    }
    return execute(code, ...args);
  };
  for (const prompt of ["Sans Python", "Toujours sans Python", "Python rétabli", "Perte suivante"]) {
    fail = prompt !== "Python rétabli";
    assert.equal(await old.session.runTurn(prompt), "Réponse conservée");
    await old.session.waitForResumeSave();
    if (prompt === "Sans Python") {
      old.session.configure({ effort: "low" });
      await old.session.waitForResumeSave();
    }
  }
  const history = old.session.runtime.captureHistory();
  await old.close();
  assert.equal(output.split("Python variable snapshot unavailable.").length - 1, 2);
  assert.equal(old.events().filter(event => event.type === "resume_save_failed" && event.data.transcriptSaved).length, 3);
  const resume = await load(old.id);
  assert.equal(resume.transcript.effort, "low");
  assert.equal(resume.transcript.python, null);
  assert.equal(resume.snapshot, null);
  assert.equal(existsSync(join(resume.versionDirectory, "python")), false);
  assert.match(JSON.stringify(resume.transcript.messages), /Sans Python.*Réponse conservée/);
  assert.deepEqual(resume.history, history);
  const next = await start((model, context) => {
    assert.match(JSON.stringify(context.messages), /Python variables were not restored \(the last save could not copy them\)/);
    return reply(model, "Repris");
  }, { resume });
  assert.equal(await next.session.runTurn("Continue"), "Repris");
  await next.close();
  const command = cli("--chat", [old.id]);
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, /Python variables were not restored/);
});

test("la perte du kernel pendant un tour conserve le transcript et les cellules précédentes", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => {
    if (++calls === 1) return cell(model, "valeur = 42\nprint('HISTORIQUE')", "garder");
    if (calls === 3) return cell(model, "import os\nos._exit(5)", "terminer");
    return reply(model, "Historique prêt");
  });
  await old.session.runTurn("Prépare les données");
  await assert.rejects(old.session.runTurn("Tour avec arrêt Python"), /Python is unavailable/);
  await old.close();
  const resume = await load(old.id);
  assert.equal(resume.transcript.python, null);
  assert.match(JSON.stringify(resume.transcript.messages), /Historique prêt.*Tour avec arrêt Python/);
  assert.match(JSON.stringify(resume.history.outputs), /HISTORIQUE/);
});

test("la reprise applique les réglages de délégation et refuse les drapeaux contradictoires", limit, async t => {
  const { start, load, cli } = setup(t);
  const old = await start(model => reply(model, "Solo"), { subagents: "disabled", maxDepth: 1 });
  await old.session.runTurn("Travaille seul");
  await old.close();
  const resume = await load(old.id);
  assert.equal(resume.transcript.subagents, "disabled");
  assert.equal(resume.transcript.maxDepth, 1);
  let calls = 0;
  const next = await start((model, context) => ++calls === 1 ? cell(model, "assert 'team' not in globals() and 'rlm' not in globals()\nprint('SOLO')")
    : reply(model, JSON.stringify(context.messages.at(-1)).includes("SOLO") ? "Façades solo" : "Façades incohérentes"), { resume });
  assert.equal(next.session.subagents, "disabled");
  assert.equal(await next.session.runTurn("Vérifie les façades"), "Façades solo");
  await next.close();
  assert.equal(cli("--chat", [old.id]).status, 0);
  assert.equal(cli("--chat", [old.id, "--subagents", "off", "--max-depth", "1"]).status, 0);
  for (const [args, saved] of [[["--subagents", "on"], "--subagents off"], [["--max-depth", "2"], "--max-depth 1"]] as const) {
    const command = cli("--serve", [old.id, ...args]);
    assert.equal(command.status, 1);
    assert.ok(command.stderr.includes(`saved setting is ${saved}`), command.stderr);
  }
});

test("la reprise signale les noms privés et borne les listes à 64 noms", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "_secret = 42\nglobals().update((f'var{i:03}', (x for x in ())) for i in range(400))")
    : reply(model, "Prêt"));
  await old.session.runTurn("Prépare les variables");
  await old.close();
  const resume = await load(old.id);
  assert.ok(resume.skipped.includes("_secret"));
  assert.ok(!resume.skipped.includes("__builtins__") && !resume.skipped.includes("_harness_fork"));
  const skipped = [...resume.skipped.slice(0, 64), "… and 337 more"];
  assert.deepEqual(old.events().find(event => event.type === "resume_saved")?.data.skipped, skipped);
  const next = await start((model, context) => {
    const user = JSON.stringify(context.messages.at(-1));
    assert.match(user, /names that start with _ are never saved/i);
    assert.ok(user.includes(skipped.join(", ")));
    assert.doesNotMatch(user, /var064/);
    return reply(model, "Compris");
  }, { resume });
  await next.session.runTurn("Continue");
  assert.deepEqual(next.events()[0]?.data.failed, skipped);
});

test("les réglages du modèle et de l'effort republient le point de reprise sans copie Python", limit, async t => {
  const { start, load, cli, root } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 1 ? cell(model, "valeur = 42\nprint('VALEUR')") : reply(model, "Prêt"));
  await old.session.runTurn("Tour avec données");
  await old.session.waitForResumeSave();
  const previous = join(old.resumeDir, "2");
  const transcript = JSON.parse(readFileSync(join(previous, "transcript.json"), "utf8"));
  const content = ["history.json", "python/state.bin", "python/manifest.json"].map(path => [path, readFileSync(join(previous, path))] as const);
  old.session.runtime.execute = async () => { throw new Error("Aucune cellule attendue après le dernier tour"); };
  old.session.configure({ model: otherModel });
  old.session.configure({ effort: "low" });
  await old.close();
  const resume = await load(old.id);
  assert.deepEqual(readdirSync(old.resumeDir).sort(), ["3", "4", "current.json", "previous.json"]);
  assert.equal(resume.transcript.model, otherModel);
  assert.equal(resume.transcript.effort, "low");
  assert.equal(resume.transcript.turns, transcript.turns);
  assert.deepEqual(resume.transcript.messages, transcript.messages);
  for (const [path, bytes] of content) assert.deepEqual(readFileSync(join(resume.versionDirectory, path)), bytes);
  assert.equal(old.events().filter(event => event.type === "resume_save_failed").length, 0);
  const before = new Set(readdirSync(root));
  const command = cli("--chat", [old.id], "/effort medium\n/exit\n");
  assert.equal(command.status, 0, command.stderr);
  const created = readdirSync(root).find(name => !before.has(name) && name !== "auth");
  assert.ok(created);
  const configured = await load(created);
  assert.equal(configured.transcript.effort, "medium");
  assert.deepEqual(configured.transcript.messages, resume.transcript.messages);
  for (const [path, bytes] of content) assert.deepEqual(readFileSync(join(configured.versionDirectory, path)), bytes);
});

test("tout le point est vidé sur disque avant son pointeur et une erreur conserve l'ancienne version", limit, async t => {
  const { start } = setup(t);
  const old = await start(model => reply(model, "OK"));
  await old.session.runTurn("Ancre");
  await old.session.waitForResumeSave();
  const resume = old.resumeDir, pointer = join(resume, "current.json"), previous = join(resume, "1");
  const operations: string[] = [];
  const { open, rename, writeFile, rm } = fs;
  t.mock.method(fs, "open", async (path: string, ...args: [string?]) => {
    const handle = await open(path, ...args);
    if (path === resume || path.startsWith(resume + "/")) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        if (path === resume && operations.includes("rename")) throw new Error("Synchronisation du pointeur refusée");
        await sync();
        operations.push(path);
      };
    }
    return handle;
  });
  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
    const [path, , options] = args;
    if (typeof path === "string" && path.startsWith(resume + "/")) {
      const flushed = typeof options === "object" && options?.flush === true;
      if (path.endsWith(".tmp")) assert.ok(flushed, path);
      await writeFile(...args);
      if (flushed) operations.push(path.endsWith(".tmp") ? "pointeur" : path);
      return;
    }
    return writeFile(...args);
  });
  t.mock.method(fs, "rename", async (source: string, path: string) => {
    await rename(source, path);
    if (path === pointer) operations.push("rename");
  });
  t.mock.method(fs, "rm", async (...args: Parameters<typeof rm>) => {
    if (args[0] === previous) operations.push("remove " + previous);
    return rm(...args);
  });
  syncBuiltinESMExports();
  try {
    await old.session.runTurn("Publication suivante");
    await old.session.waitForResumeSave();
    const next = join(resume, "2");
    const published = operations.indexOf("rename");
    assert.deepEqual(operations.slice(0, published).filter(path => path.startsWith(next)).sort(), ["", "/history.json", "/integrity.json", "/python",
      "/python/manifest.json", "/python/state.bin", "/transcript.json"].map(name => next + name));
    // Un vidage coûte plusieurs millisecondes et chaque lot de cellules attend cette sauvegarde : aucun de trop.
    assert.deepEqual(operations.filter(path => !path.startsWith(next)), ["pointeur", "pointeur", "rename"]);
    assert.ok(existsSync(previous));
    assert.equal(old.events().filter(event => event.type === "resume_save_failed").length, 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  await old.session.runTurn("Nouvelle publication");
  await old.close();
  assert.deepEqual(readdirSync(resume).sort(), ["2", "3", "current.json", "previous.json"]);
});

test("les droits et liens de la sauvegarde sont revérifiés juste avant de charger Python", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "Privé"));
  await old.session.runTurn("Sauvegarde");
  await old.close();
  const resume = await load(old.id);
  assert.ok(resume.snapshot);
  const state = join(resume.snapshot, "state.bin");
  chmodSync(state, 0o644);
  await assert.rejects(start(model => reply(model, "Inattendu"), { resume }), /private/);
  chmodSync(state, 0o600);
  renameSync(state, state + ".original");
  symlinkSync(state + ".original", state);
  await assert.rejects(start(model => reply(model, "Inattendu"), { resume }), /symbolic links/);
});

test("sans identifiant le démarrage signale la sauvegarde récente invalide et reprend la précédente", limit, async t => {
  const { start, load, cli } = setup(t);
  const old = await start(model => reply(model, "Réponse valide"));
  await old.session.runTurn("Tour valide");
  await old.close();
  const recent = await start(model => reply(model, "Réponse récente"));
  await recent.session.runTurn("Tour récent");
  await recent.close();
  const version = (await load(recent.id)).versionDirectory;
  writeFileSync(join(version, "history.json"), "{}");
  const command = cli("--chat", []);
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, new RegExp(`Skipped snapshot ${recent.id.slice(0, 8)}.*Invalid history\\.json`));
  assert.match(command.stdout, /Last message.*Tour valide/);
  writeFileSync(join(version, "transcript.json"), "{");
  const unreadable = cli("--chat", []);
  assert.equal(unreadable.status, 0, unreadable.stderr);
  assert.match(unreadable.stdout, new RegExp(`Skipped snapshot ${recent.id.slice(0, 8)}.*transcript\\.json is unreadable`));
  assert.match(unreadable.stdout, /Last message.*Tour valide/);
  writeFileSync(join(recent.log.directory, "session.json"), "{}");
  const invalidIdentity = cli("--chat", []);
  assert.equal(invalidIdentity.status, 0, invalidIdentity.stderr);
  assert.match(invalidIdentity.stdout, new RegExp(`Skipped snapshot ${recent.id.slice(0, 8)}.*Invalid session\\.json`));
  assert.match(invalidIdentity.stdout, /Last message.*Tour valide/);
});

test("une sauvegarde plus récente dans un dossier de session non privé est signalée", limit, async t => {
  const { root, start } = setup(t);
  const old = await start(model => reply(model, "Ancienne"));
  await old.session.runTurn("Ancien tour");
  await old.close();
  const recent = await start(model => reply(model, "Récente"));
  await recent.session.runTurn("Tour récent");
  await recent.close();
  chmodSync(recent.log.directory, 0o755);
  try {
    const skipped: string[] = [];
    const selected = await loadResume(root, process.cwd(), undefined, id => skipped.push(id));
    assert.equal(selected.transcript.sessionId, old.id);
    assert.deepEqual(skipped, [recent.id.slice(0, 8)]);
  } finally { chmodSync(recent.log.directory, 0o700); }
});

test("le journal d'une session reprise garde le message tapé sans l'avis de reprise", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "Première réponse"));
  await old.session.runTurn("Premier tour");
  await old.close();
  const next = await start(model => reply(model, "Réponse après reprise"), { resume: await load(old.id) });
  await next.session.runTurn("Question après reprise");
  const user = next.events().find(event => event.type === "user_message");
  assert.equal((user?.data.excerpt as { text: string }).text, "Question après reprise");
  const sent = next.session.agent.state.messages.findLast(message => message.role === "user");
  assert.match(JSON.stringify(sent?.content), /Session resumed/, "le modèle a bien reçu l'avis");
});

test("une copie Python corrompue revient à une génération cohérente", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "OK"));
  await old.session.runTurn("Un");
  await old.session.runTurn("Deux");
  await old.close();
  const base = await load(old.id);
  writeFileSync(join(base.snapshot!, "state.bin"), "corruption");
  const fallback = await load(old.id);
  assert.equal(fallback.transcript.turns, 1);
  assert.match(JSON.stringify(fallback.transcript.messages), /Un/);
  assert.doesNotMatch(JSON.stringify(fallback.transcript.messages), /Deux/);
  writeFileSync(join(old.resumeDir, "current.json"), "{");
  assert.equal((await load(old.id)).transcript.turns, 1);
});

test("une même demande durable ne réexécute pas la cellule après reprise", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const stream: StreamFn = model => ++calls === 1 ? cell(model, "valeur = 42") : reply(model, "terminé");
  const old = await start(stream);
  const send = async (target: typeof old, text: string, unavailableReason?: string) => {
    const hub = new EngineHub(target.session, target.log, { unavailableReason });
    const frames: EngineMessage[] = [];
    const peer = { send: (raw: string) => frames.push(JSON.parse(raw)), close() {}, buffered: () => 0 };
    hub.attach(peer);
    hub.handle(peer, JSON.stringify({ type: "send", id: "efea52cc-6944-4f34-8898-8672d3323faa", text }));
    await hub.waitForTurn();
    hub.close("fin");
    return frames;
  };
  await send(old, "Calcul");
  await old.close();
  const next = await start(stream, { resume: await load(old.id) });
  const result = await send(next, "Calcul", "accès refusé");
  assert.equal(calls, 2);
  assert.ok(result.some(f => f.type === "result" && f.ok && f.text === "terminé"));
  assert.ok((await send(next, "Différent")).some(f => f.type === "ack" && !f.ok));
  assert.equal(calls, 2);
});

test("deux publications partielles préservent la dernière copie complète", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 2 ? cell(model, "flux = (i for i in range(3))") : reply(model, "fin"));
  await old.session.runTurn("complet");
  await old.session.runTurn("partiel");
  await old.close();
  assert.deepEqual((await load(old.id)).skipped, ["flux"]);
  const safe = await load(old.id + "@complete");
  assert.equal(safe.transcript.turns, 1);
  assert.deepEqual(safe.skipped, []);
});

test("le retour à une ancienne copie complète n'est proposé que si Python manque en entier", limit, async t => {
  const { start, load } = setup(t);
  const scripts = ["avant = 1", "flux = (i for i in range(3))", "apres = 2"];
  const old = await start(model => scripts.length ? cell(model, scripts.shift()!) : reply(model, "fin"));
  await old.session.runTurn("complet");
  await old.close();
  // Un générateur ne se copie jamais : revenir en arrière ne le rend pas, et perdrait `apres`.
  const partial = await load(old.id);
  assert.deepEqual(partial.skipped, ["flux"]);
  assert.equal(partial.warning, undefined);
  assert.deepEqual((await load(old.id + "@complete")).skipped, []);
  const dead = [["avant = 1"], ["import os; os._exit(1)"]];
  let codes: string[] = [];
  const lost = await start(model => codes.length ? cell(model, codes.shift()!) : reply(model, "fin"));
  for (codes of dead) await lost.session.runTurn("suite").catch(() => {});
  await lost.close();
  const missing = await load(lost.id);
  assert.equal(missing.snapshot, null);
  assert.match(missing.warning ?? "", new RegExp(`--resume ${lost.id}@python`));
  assert.equal((await load(lost.id + "@python")).versionDirectory, (await load(lost.id + "@complete")).versionDirectory);
});

test("si le dernier point n'a pas Python, @python rend la copie la plus récente qui le contient, omissions comprises", limit, async t => {
  const { start, load } = setup(t);
  const scripts = [["valeur = 1"], ["valeur = 2\nflux = (i for i in range(3))"], ["valeur = 3"], ["import os; os._exit(1)"]];
  let codes: string[] = [];
  const old = await start(model => codes.length ? cell(model, codes.shift()!) : reply(model, "fin"));
  for (codes of scripts) await old.session.runTurn("suite").catch(() => {});
  await old.close();
  const last = await load(old.id);
  assert.equal(last.snapshot, null);
  assert.match(last.warning ?? "", new RegExp(`--resume ${old.id}@python`));
  const complete = await load(old.id + "@complete");
  assert.deepEqual([complete.skipped, JSON.stringify(complete.transcript.messages).includes("valeur = 2")], [[], false], "la dernière copie sans omission reste disponible");
  const recent = await load(old.id + "@python");
  assert.deepEqual(recent.skipped, ["flux"]);
  assert.match(recent.warning ?? "", /Resuming from an earlier generation\. Check the effects/);
  let seen = "";
  const next = await start((model, context) => { seen ||= JSON.stringify(context.messages); return context.messages.at(-1)?.role === "toolResult" ? reply(model, "fin") : cell(model, "print('valeur', valeur)"); }, { resume: recent });
  await next.session.runTurn("continue");
  assert.match(JSON.stringify(next.session.agent.state.messages), /valeur 3/);
  assert.match(seen, /not restored: flux/);
  assert.deepEqual(readdirSync(old.resumeDir).filter(name => /^\d+$/.test(name)).length, 3, "la dernière, la dernière avec Python et la dernière complète");
  await next.close();
  // Une copie saine publiée ensuite ne garde plus de secours intermédiaire.
  assert.equal((await load(next.id + "@python")).versionDirectory, (await load(next.id)).versionDirectory);
});

for (const [title, interrupted] of [["après une question sans outil", false], ["après un arrêt pendant la lecture qui précède l'appel", true]] as const)
test(`une fermeture ${title} attend un Python retenu et sauve ses variables`, limit, async t => {
  const { start, load, root } = setup(t), held = join(root, "pris");
  const codes = [`import asyncio, time\nvaleur = 42\nasync def bloquer():\n    await asyncio.sleep(0.3)\n    open(${JSON.stringify(held)}, "w").close()\n    time.sleep(2)\ntache = asyncio.create_task(bloquer())`];
  const old = await start(model => codes.length ? cell(model, codes.shift()!) : reply(model, "FIN"));
  await old.session.runTurn("Lance la tâche");
  while (!existsSync(held)) await delay(5);
  const turn = old.session.runTurn("Une question");
  if (interrupted) { await delay(50); old.session.interrupt(); await assert.rejects(turn); } else await turn;
  await old.close();
  const last = await load(old.id);
  assert.ok(last.snapshot, last.warning);
  assert.deepEqual(last.skipped, ["tache"]);
});

test("une reprise impossible propose @python si une copie antérieure de Python reste lisible", limit, async t => {
  const { start, load } = setup(t);
  const codes = ["valeur = 1\nflux = (i for i in range(3))", "import os; os._exit(1)"];
  const old = await start(model => codes.length ? cell(model, codes.shift()!) : reply(model, "fin"));
  for (let i = 0; i < 2; i++) await old.session.runTurn("suite").catch(() => {});
  await old.close();
  const last = await load(old.id);
  assert.equal(last.snapshot, null);
  writeFileSync(join(last.versionDirectory, "transcript.json"), "{");
  await assert.rejects(load(old.id), new RegExp(`--resume ${old.id}@python`));
  const recent = await load(old.id + "@python");
  assert.deepEqual([recent.transcript.turns, recent.skipped], [1, ["flux"]]);
});

/** Sauvegarde réelle dont seule la copie de Python est simulée : chaque copie prend la prochaine issue, une erreur ou rien. */
function simulatedSaver(root: string) {
  const log = new SessionLog({ cwd: process.cwd(), root, model: selector, mode: "chat", environment: {} });
  const saved: unknown[] = [], outcomes: string[] = [];
  const settings: ResumeSettings = { schemaVersion: 1, sessionId: log.identity.sessionId, providerSessionId: "p", model: selector, effort: "low", subagents: "enabled", maxDepth: 2, compaction: "off" };
  const host = { stopped: false, copies: 0 };
  const saver = new ResumeSaver({ directory: log.directory, sessionId: settings.sessionId, widgetDelayMs: 5, widgetMaxWaitMs: 5, widgetSpacingMs: 5 }, {
    active: false, get stopped() { return host.stopped; }, requestKey: undefined, settings: () => settings, messages: () => [{ role: "user", content: "x", timestamp: 1 }], published() {},
    async copyPython(directory) {
      host.copies++;
      const failure = outcomes.shift();
      if (failure) throw new Error(failure);
      writeFileSync(join(directory, "state.bin"), "s", { mode: 0o600 });
      writeFileSync(join(directory, "manifest.json"), '{"version":1,"savedNames":["a"],"skipped":[]}', { mode: 0o600 });
    },
    trace(event) { if (event.type === "resume_saved") saved.push(event.python); },
  }, { usable: true, hasBackground: false, hasBackgroundCode: false, captureHistory: () => ({ sequence: 0, outputs: [] }) } as unknown as PythonRuntime);
  const turn = async (...copies: string[]) => { outcomes.push(...copies); saver.beginTurn(); saver.turns++; await saver.saveTurn(); saver.endTurn(); saver.schedule(); };
  return { saver, host, outcomes, saved, turn, finish: () => log.finish("finished") };
}

for (const [title, failure, stopped, copies] of [
  ["n'attend pas Python deux fois si la sauvegarde du tour arrêté l'a déjà attendu", "Python is held by a background task.", true, 1],
  ["attend Python si seule une sauvegarde antérieure à l'arrêt l'a attendu", "Python is held by a background task.", false, 2],
  ["retente une copie refusée sans attente", "A Python cell is already running. Run cells sequentially.", true, 3],
] as const) test(`la fermeture ${title}`, limit, async t => {
  const { saver, host, outcomes, turn, finish } = simulatedSaver(setup(t).root);
  host.stopped = stopped;
  await turn(failure);
  host.stopped = true;
  outcomes.push(failure, failure);
  await saver.close();
  finish();
  assert.equal(host.copies, copies);
});

test("une copie au repos en échec n'empêche pas de compléter un point publié plus tard sans Python", limit, async t => {
  const { saver, outcomes, saved, turn, finish } = simulatedSaver(setup(t).root);
  await turn("Python is held by a background task.", "disque plein");
  while (outcomes.length) await delay(5);
  await saver.pending;
  await turn();
  await turn("Python is held by a background task.");
  assert.equal(saved.at(-1), null);
  for (let i = 0; i < 200 && saved.at(-1) === null; i++) await delay(5);
  await saver.pending;
  finish();
  assert.equal(saved.at(-1), "python");
});

test("une demande acceptée reste consultable si la publication du tour échoue", limit, async t => {
  const { start } = setup(t);
  const old = await start(model => reply(model, "résultat conservé"));
  writeFileSync(old.resumeDir, "Obstacle", { mode: 0o600 });
  const hub = new EngineHub(old.session, old.log);
  const frames: EngineMessage[] = [];
  const peer = { send: (raw: string) => frames.push(JSON.parse(raw)), close() {}, buffered: () => 0 };
  hub.attach(peer);
  for (let i = 0; i < 2; i++) {
    hub.handle(peer, JSON.stringify({ type: "send", id: "essai", text: "calcul" }));
    await hub.waitForTurn();
  }
  hub.close("fin");
  assert.equal(frames.filter(f => f.type === "result" && f.ok && f.text === "résultat conservé").length, 2);
});

test("deux interruptions après admission conservent la génération choisie et les demandes", limit, async t => {
  const { start, load } = setup(t);
  let calls = 0;
  const old = await start(model => ++calls === 2 ? cell(model, "flux = (i for i in range(3))") : reply(model, "fin"));
  await old.session.runTurn("complet");
  await old.session.runTurn("partiel");
  await old.close();
  const safe = await load(old.id + "@complete");
  const second = await start(model => reply(model, "fin"), { resume: safe });
  second.session.admit("a", "demande B interrompue");
  await second.close();
  const again = await load(second.id);
  assert.equal(again.versionDirectory, safe.versionDirectory);
  const third = await start(model => reply(model, "fin"), { resume: again });
  third.session.admit("b", "demande C interrompue");
  await third.close();
  const base = await load(third.id);
  assert.equal(base.snapshot, safe.snapshot);
  assert.match(JSON.stringify(base.transcript.messages), /demande B interrompue/);
  assert.equal(base.pending?.prompt, "demande C interrompue");
});

test("une copie Python unique endommagée laisse la conversation vérifiée accessible", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "fin"));
  await old.session.runTurn("à conserver");
  await old.close();
  const first = await load(old.id);
  writeFileSync(join(first.snapshot!, "state.bin"), "endommagé");
  const recovered = await load(old.id);
  assert.equal(recovered.snapshot, null);
  assert.match(JSON.stringify(recovered.transcript.messages), /à conserver/);
  assert.match(recovered.warning!, /Python/);
  writeFileSync(join(first.versionDirectory, "history.json"), '{"sequence":1,"outputs":[]}');
  await assert.rejects(load(old.id), /Invalid snapshot digest/);
});

test("une lignée refuse deux moteurs même après une pause du premier", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "fin"));
  await old.session.runTurn("complet");
  await old.close();
  const resume = await load(old.id);
  const next = await start(model => reply(model, "fin"), { resume });
  const path = join(old.log.directory, "requests.lock");
  if (existsSync(path)) await fs.utimes(path, new Date(0), new Date(0));
  await assert.rejects(start(model => reply(model, "autre"), { resume }), /already in use/);
  await next.close();
  await start(model => reply(model, "fin"), { resume });
});

test("un PID réutilisé ne bloque pas une lignée, un propriétaire non identifié la protège", limit, async t => {
  const { root } = setup(t);
  const log = new SessionLog({ root, model: selector, mode: "chat", environment: {} });
  log.finish("finished");
  const requests = join(log.directory, "requests");
  mkdirSync(requests, { mode: 0o700 });
  const claim = (start: string | null) => writeFileSync(join(requests, "owner.json"), JSON.stringify({ pid: process.pid, start, token: "ancien" }), { mode: 0o600 });
  claim(null);
  await assert.rejects(ExecutionStore.open(log.directory), /already in use/);
  claim("Thu Jan  1 00:00:00 1970");
  const store = await ExecutionStore.open(log.directory);
  store.guard();
  await store.close();
});

test("un moteur vivant reste reconnu depuis une autre langue et un autre fuseau", limit, async t => {
  const { root } = setup(t);
  const ambient = { TZ: process.env.TZ, LC_ALL: process.env.LC_ALL };
  const use = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  };
  t.after(() => use(ambient));
  const started = () => spawnSync("ps", ["-p", String(process.pid), "-o", "lstart="], { encoding: "utf8" }).stdout.trim();
  use({ TZ: "CET-1", LC_ALL: "C" });
  const log = new SessionLog({ root, model: selector, mode: "chat", environment: {} });
  const store = await ExecutionStore.open(log.directory), id = log.identity.sessionId;
  const owner = join(log.directory, "requests/owner.json"), identity = join(log.directory, "session.json");
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  // Un lanceur ou un service d'une version antérieure compare ces deux champs à son propre `ps`.
  assert.equal(read(identity).processStarted, started(), "session.json lu par une version antérieure");
  assert.equal(read(owner).start, started(), "owner.json lu par une version antérieure");
  const alive = async (where: string) => {
    assert.equal((await inspectSession(root, id)).status, "active", where);
    await assert.rejects(loadResume(root, process.cwd(), id), /still active/, where);
    await assert.rejects(ExecutionStore.open(log.directory), /already in use/, where);
  };
  use({ TZ: "EST5", LC_ALL: "fr_FR.UTF-8" });
  await alive("autre langue et autre fuseau");
  // Un moteur d'une version antérieure n'a noté que la date telle que `ps` l'affichait chez lui.
  for (const [locale, reader] of [["fr_FR.UTF-8", "fr_FR.UTF-8"], ["C", "fr_FR.UTF-8"], ["fr_FR.UTF-8", "C"], ["ja_JP.UTF-8", "en_US.UTF-8"]] as const) {
    const here = `écrit en ${locale}, lu en ${reader}`;
    use({ LC_ALL: locale });
    const recorded = started();
    use({ LC_ALL: reader });
    writeFileSync(identity, JSON.stringify({ ...log.identity, processStarted: recorded, processStartedUtc: undefined }));
    writeFileSync(owner, JSON.stringify({ ...read(owner), start: recorded, processStartedUtc: undefined }));
    await alive(here);
  }
  await store.close();
  log.finish("finished");
});

test("une cellule dont le reçu ne peut pas s'écrire est refusée avant tout effet", limit, async t => {
  const { root, start } = setup(t);
  const effect = join(root, "effet.txt");
  let calls = 0;
  const { session, log } = await start(model => {
    if (++calls > 1) return reply(model, "suite");
    // La demande est admise : son registre devient refusé juste avant la cellule.
    chmodSync(join(log.directory, "requests"), 0o755);
    return cell(model, `open(${JSON.stringify(effect)}, 'w').write('X')`);
  });
  await session.runTurn("Écrire une fois").catch(() => {});
  chmodSync(join(log.directory, "requests"), 0o700);
  assert.match(JSON.stringify(session.agent.state.messages), /Cell rejected before execution/);
  assert.equal(existsSync(effect), false);
});

test("une écriture interrompue en pleine cellule reste incertaine sans rejeu", limit, async t => {
  const { root, load, start } = setup(t);
  const id = "13d99067-d14a-4f90-bd7f-53e7b2387ce9";
  const child = spawnSync(process.execPath, [resolve("tests/fixtures/interruption-cellule.ts"), root, id],
    { timeout: 8000, encoding: "utf8" });
  assert.equal(child.signal, "SIGKILL", child.stderr);
  const base = await load();
  assert.match(base.warning!, /unknown outcomes/);
  assert.equal(base.pending?.operations[0]?.call, "action-unique");
  assert.equal(base.pending?.operations[0]?.state, "unknown");
  const next = await start(() => { throw new Error("Aucun appel attendu."); }, { resume: base });
  for (let i = 0; i < 100; ++i) assert.equal(next.session.admit(id, "Écrire une fois")?.duplicate, true);
  assert.equal(readFileSync(join(root, "effet.txt"), "utf8"), "X");
  assert.equal(next.events().filter(e => e.type === "model_attempt").length, 0);
});

test("une admission refusée sur disque peut être retentée avec le même identifiant", limit, async t => {
  const { start } = setup(t);
  const old = await start(model => reply(model, "fin"));
  const head = join(old.log.directory, "request.json");
  mkdirSync(head, { mode: 0o700 });
  assert.throws(() => old.session.admit("refus", "calcul"));
  rmSync(head, { recursive: true });
  assert.equal(old.session.admit("refus", "calcul")?.duplicate, false);
  assert.equal(old.session.admit("refus", "calcul")?.duplicate, true);
});

test("une demande entre deux sauvegardes manquées reste récupérable", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "réponse durable"));
  await old.session.runTurn("début");
  chmodSync(old.resumeDir, 0o755);
  try { await old.session.runTurn("message intermédiaire"); }
  finally { chmodSync(old.resumeDir, 0o700); }
  old.session.admit("suite", "dernier message");
  await old.close();
  const base = await load(old.id);
  assert.match(JSON.stringify(base.transcript.messages), /message intermédiaire/);
  assert.equal(base.pending?.prompt, "dernier message");
});

test("une sauvegarde renonce sans tuer Python retenu par une tâche de fond", { timeout: 25_000 }, async t => {
  const { start } = setup(t);
  const codes = [`import asyncio, time
trace = []
async def bloquer():
    await asyncio.sleep(0)
    time.sleep(7)
    trace.append("finie")
tache = asyncio.create_task(bloquer())`, "await tache\nprint(trace)"];
  const old = await start(model => codes.length ? cell(model, codes.shift()!) : reply(model, "FIN"), {}, "chat", 1_000);
  assert.equal(await old.session.runTurn("Lance la tâche"), "FIN");
  assert.deepEqual(old.events().filter(event => event.type === "resume_save_failed").map(event => event.data.transcriptSaved), [true]);
  const last = old.events().findLast(event => event.type === "resume_saved")!;
  assert.deepEqual([last.data.python, last.data.skipped], ["python", ["tache"]], "libre de nouveau, Python est copié");
  assert.match(JSON.stringify(old.session.agent.state.messages), /finie/);
});

test("un réglage changé pendant qu'une tâche de fond retient Python ne retarde pas l'appel au modèle", limit, async t => {
  const { start, root } = setup(t), held = join(root, "pris");
  // Python se bloque une fois le tour fini : rien ne le signale à l'hôte.
  const codes = [`import asyncio, time\nasync def bloquer():\n    await asyncio.sleep(0.5)\n    open(${JSON.stringify(held)}, "w").close()\n    time.sleep(3)\n    globals()['fini'] = True\ntache = asyncio.create_task(bloquer())`];
  let called = 0;
  const old = await start(model => { called = performance.now(); return codes.length ? cell(model, codes.shift()!) : reply(model, "FIN"); }, {}, "one-shot");
  await old.session.runTurn("Lance la tâche");
  const sent: string[] = [], stdin = old.session.runtime.process.stdin, write = stdin.write.bind(stdin);
  stdin.write = ((line: string) => { sent.push(JSON.parse(line).type); return write(line); }) as typeof write;
  while (!existsSync(held)) await delay(5);
  assert.equal(old.session.runtime.hasBackground, false);
  // Ce modèle ne lit pas les images : Python doit l'apprendre avant l'appel.
  old.session.configure({ model: otherModel });
  const before = performance.now(), turn = old.session.runTurn("Continue");
  await delay(50);
  old.session.interrupt();
  await assert.rejects(turn);
  assert.ok(!sent.includes("interrupt"), "un arrêt n'interrompt pas un Python qui ne peut pas répondre");
  assert.equal(await old.session.runTurn("Reprends"), "FIN");
  assert.ok(called - before < 2_000, `appel au modèle après ${Math.round(called - before)} ms`);
  codes.push("await tache\nprint(fini)");
  await old.session.runTurn("Attends la tâche");
  assert.match(JSON.stringify(old.session.agent.state.messages), /True\\n/);
});

test("un point publié sans Python est complété dès que Python se libère, ou à la fermeture", { timeout: 25_000 }, async t => {
  const { start, load } = setup(t);
  const code = `import asyncio, time
valeur = 42
async def bloquer():
    await asyncio.sleep(0)
    time.sleep(2.5)
tache = asyncio.create_task(bloquer())`;
  for (const [moment, widgetSaveDelayMs] of [["au repos", 20], ["à la fermeture", 60_000]] as const) {
    const codes = [code], old = await start(model => codes.length ? cell(model, codes.shift()!) : reply(model, "FIN"), { widgetSaveDelayMs }, "chat", 1_000);
    assert.equal(await old.session.runTurn("Lance la tâche"), "FIN");
    const saves = () => old.events().filter(event => event.type === "resume_saved").map(event => event.data.python);
    assert.deepEqual(saves(), [null], "Python est encore retenu à la fin du tour");
    while (moment === "au repos" ? saves().length < 2 : old.session.runtime.hasBackground) await delay(20);
    await old.close();
    assert.deepEqual(saves(), [null, "python"], moment);
    assert.ok((await load(old.id)).snapshot, moment);
  }
});

test("un réglage changé avant de poursuivre une demande interrompue ne la fait pas oublier", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "réponse durable"));
  await old.session.runTurn("début");
  old.session.admit("suite", "demande interrompue");
  await old.close();
  const next = await start(model => reply(model, "suite"), { resume: await load() });
  next.session.configure({ effort: "low" });
  await next.close();
  const again = await load();
  assert.equal(again.pending?.prompt, "demande interrompue");
  const last = await start(model => reply(model, "fin"), { resume: again });
  last.session.configure({ effort: "low" });
  await last.session.runTurn("continuer");
  await last.close();
  assert.equal((await load(last.id)).transcript.effort, "low");
  // Même règle pour un dernier reçu illisible : son avertissement ne tient qu'au point d'origine.
  writeFileSync(join(last.log.directory, "request.json"), "{");
  const warned = await load();
  assert.match(warned.warning!, /Latest receipt unreadable/);
  const cautious = await start(model => reply(model, "suite"), { resume: warned });
  cautious.session.configure({ effort: "high" });
  await cautious.close();
  assert.match((await load()).warning ?? "", /Latest receipt unreadable/);
});

test("le reçu retrouve la seule génération publiée si son pointeur est illisible", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "conversation conservée"));
  await old.session.runTurn("début");
  await old.close();
  const base = await load(old.id);
  writeFileSync(join(old.resumeDir, "current.json"), "{");
  assert.equal((await load(old.id)).versionDirectory, base.versionDirectory);
  rmSync(join(old.resumeDir, "current.json"));
  assert.equal((await load(old.id)).snapshot, base.snapshot);
});

test("une erreur de lecture du curseur des demandes préserve le point vérifié", limit, async t => {
  const { start, load } = setup(t);
  const old = await start(model => reply(model, "conversation conservée"));
  await old.session.runTurn("début");
  await old.close();
  const original = await load(old.id);
  writeFileSync(join(old.log.directory, "request.json"), "{");
  const base = await load(old.id);
  assert.match(base.warning!, /receipt/i);
  assert.equal(base.snapshot, original.snapshot);
  const next = await start(model => reply(model, "suite"), { resume: base });
  assert.equal(await next.session.runTurn("continuer"), "suite");
});

test("les compteurs locaux de deux clients restent indépendants", limit, async t => {
  const { start } = setup(t);
  let calls = 0;
  const old = await start(model => reply(model, String(++calls)));
  const hub = new EngineHub(old.session, old.log);
  for (const text of ["premier", "second"]) {
    const peer = { send() {}, close() {}, buffered: () => 0 };
    hub.attach(peer);
    hub.handle(peer, JSON.stringify({ type: "send", id: "c1", text }));
    await hub.waitForTurn();
  }
  hub.close("fin");
  assert.equal(calls, 2);
});

test("un échec de synchronisation après renommage ne confirme pas une admission refusée", limit, async t => {
  const { start } = setup(t);
  const old = await start(model => reply(model, "fin"));
  const sync = syncFs.fsyncSync;
  let count = 0;
  t.mock.method(syncFs, "fsyncSync", (fd: number) => {
    if (syncFs.fstatSync(fd).isDirectory() && ++count === 3) throw new Error("synchronisation refusée");
    sync(fd);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => old.session.admit("refus", "calcul"));
    assert.equal(old.session.admit("refus", "calcul")?.duplicate, false);
    assert.equal(old.session.admit("refus", "calcul")?.duplicate, true);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("la reprise projette le profil courant sans réécrire le système sauvegardé", limit, async t => {
  const { start, load } = setup(t);
  let first = true;
  const old = await start(model => {
    if (!first) return reply(model, "prêt");
    first = false;
    return cell(model, "dialogue, affichage, rappels, image, mission = user, ui, reminder, repl, task");
  }, { widgets: true });
  old.session.widgets!.connect(() => {}, () => {});
  old.session.user.connect(() => {}, true);
  await old.session.runTurn("avant");
  await old.close();
  const resume = await load(old.id);
  const base = structuredClone(resume.transcript.messages[0]);
  assert.match(JSON.stringify(base), /Widgets are enabled/);
  const systems: string[] = [];
  const next = await start((model, context) => {
    systems.push(JSON.stringify(context.messages[0]));
    return reply(model, "ok");
  }, { resume, reminders: false, childKernel: { async start() { throw Error(); } } });
  next.session.user.connect(() => {}, false);
  await next.session.runTurn("après");
  assert.match(systems[0]!, /user.notify/);
  assert.doesNotMatch(systems[0]!, /ui.show|user.ask|reminder.after|authorize=function/);
  assert.match(systems[0]!, /await repl.image/);
  const initial = await next.session.runtime.execute("print(user, repl)");
  assert.match(initial.stdout, /await user.notify.*await repl.image/);
  assert.doesNotMatch(initial.stdout, /await user.ask/);
  next.session.configure({ model: "opencode-go/deepseek-v4-pro" });
  next.session.user.connect(() => {}, true);
  await next.session.runTurn("suite");
  assert.match(systems[1]!, /user.ask/);
  assert.doesNotMatch(systems[1]!, /await repl.image|ui.show|reminder.after/);
  assert.deepEqual(next.session.agent.state.messages[0], base);
  const state = await next.session.runtime.execute(`assert 'ui' not in globals() and 'reminder' not in globals()
assert mission is task
assert all('unavailable' in repr(f) for f in (repl, image, affichage, rappels))
assert 'await user.ask' in repr(user) and 'await user.ask' in repr(dialogue)`);
  assert.equal(state.status, "ok", state.error?.evalue);
  await next.close();
  const again = await start((model, context) => {
    systems.push(JSON.stringify(context.messages[0]));
    return reply(model, "ok");
  }, { resume: await load(next.id), widgets: true });
  again.session.widgets!.connect(() => {});
  await again.session.runTurn("encore");
  assert.match(systems[2]!, /reminder.after.*ui.show/);
  assert.doesNotMatch(systems[2]!, /user.notify|user.ask/);
});

test("un réveil BTW préserve le dernier vrai message utilisateur à la reprise", limit, async t => {
  const { start, load } = setup(t);
  const first = await start(model => reply(model, "réponse"));
  const hub = new EngineHub(first.session, first.log);
  await first.session.runTurn("dernier message humain");
  first.session.btwInbox.send("chat", "demande-éphémère", { reply: true });
  await hub.waitForTurn();
  hub.close("fin");
  await first.close();
  const resume = await load(first.id);
  assert.doesNotMatch(JSON.stringify(resume.transcript.messages), /demande-éphémère/);
  const second = await start(model => reply(model, "suite"), { resume });
  const resumed = second.events().find(event => event.type === "session_resumed");
  assert.equal((resumed?.data.lastUser as { text: string })?.text, "dernier message humain");
});

test("la fin du tour ne réveille pas Pi et une reprise ne rejoue pas les effets d’une cellule en cours", limit, async t => {
  const { start, load, root } = setup(t);
  const path = join(root, "effect");
  let calls = 0;
  const first = await start(model => {
    if (++calls !== 1) return reply(model, "terminé");
    const code = "import asyncio\nwith open(" + JSON.stringify(path) + ", 'a') as f: f.write('once')\nawait asyncio.sleep(60)";
    return response(model, [{ type: "toolCall", id: "slow", name: "python_repl", arguments: { code, yield_time_ms: 120 } }], "toolUse");
  });
  await first.session.runTurn("démarrer");
  assert.equal(calls, 2);
  assert.equal(first.session.runtime.hasBackground, true);
  assert.equal(readFileSync(path, "utf8"), "once");
  await first.close();
  const resume = await load(first.id);
  const next = await start(model => reply(model, "repris"), { resume });
  await next.session.runTurn("continuer");
  assert.equal(readFileSync(path, "utf8"), "once");
  assert.equal(next.session.runtime.hasBackground, false);
  assert.equal(calls, 2);
});

test("une reprise garde la fenêtre choisie sans réactiver la compaction", limit, async t => {
  const { start, load } = setup(t);
  const first = await start(model => reply(model, "OK"), { budget: { windowChoice: 70_000 } });
  await first.session.runTurn("Premier tour");
  first.session.configure({ windowChoice: 80_000 });
  await first.session.waitForResumeSave();
  await first.close();
  const resume = await load(first.id);
  assert.deepEqual(resume.transcript.budget, { windowChoice: 80_000 });
  const next = await start(model => reply(model, String(model.contextWindow)), { resume, budget: { windowChoice: 100_000 } });
  assert.equal(next.session.context().window, 80_000);
  assert.throws(() => next.session.configure({ compactTarget: "90%" }), /disabled/);
  assert.equal(await next.session.runTurn("Encore"), "80000");
  const last = next.events().filter(event => event.type === "context_gauge").at(-1);
  assert.equal(last?.data.tokens, next.session.context().tokens);
  assert.equal(last?.data.window, 80_000);
});
