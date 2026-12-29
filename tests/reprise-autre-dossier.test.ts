import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { manageSessions, readHome, readJournal, rememberFolder, saveSessionName } from "../gui/server/home.ts";
import { parseGuiArgs, withoutResume } from "../gui/server/launch.ts";
import { loadLineage } from "../gui/src/store/lineage.ts";
import { interactiveCompaction, parseSubagentsArgs } from "../src/cli-options.ts";
import { lineageRoot } from "../src/execution-store.ts";
import { DEFAULT_MODEL_RETRY } from "../src/model-retry.ts";
import { createModelAccess } from "../src/models.ts";
import { resumeNotice } from "../src/resume-notice.ts";
import { AgentSession } from "../src/session.ts";
import type { SessionOptions } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { loadResume, readPreviousArchives } from "../src/session-resume.ts";
import type { ResumeBase } from "../src/session-resume.ts";

const catalog = createModelAccess({ OPENAI_API_KEY: "test-seulement" });
const selector = "openai/gpt-4.1-mini";
const limit = { timeout: 20_000 };

function response(model: Parameters<StreamFn>[0], content: AssistantMessage["content"], reason: "stop" | "toolUse") {
  const message: AssistantMessage = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason: reason, timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: "done", reason, message });
  stream.end();
  return stream;
}
const reply = (model: Parameters<StreamFn>[0], text: string) => response(model, [{ type: "text", text }], "stop");
const cell = (model: Parameters<StreamFn>[0], code: string, id: string) =>
  response(model, [{ type: "toolCall", name: "python_repl", id, arguments: { code } }], "toolUse");

/** Un projet dont les journaux sont dans son propre dossier, comme par défaut, et que l'on peut déplacer d'un bloc. */
function setup(t: TestContext, shared = false) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "octave-deplacement-")));
  const cleanup: (() => Promise<void>)[] = [];
  t.after(async () => {
    try { for (const close of cleanup) await close(); }
    finally { rmSync(parent, { recursive: true, force: true }); }
  });
  const before = join(parent, "avant"), after = join(parent, "apres"), third = join(parent, "ailleurs");
  mkdirSync(before);
  const rootOf = (cwd: string) => shared ? join(parent, "journaux") : join(cwd, ".harness-state/sessions");
  async function start(cwd: string, stream: StreamFn, resume?: ResumeBase, options: SessionOptions = {}, secrets: string[] = []) {
    const log = new SessionLog({ cwd, root: rootOf(cwd), model: selector, mode: "chat", environment: {}, secrets,
      resumedFrom: resume?.transcript.sessionId, savedIn: resume?.savedIn });
    let session: AgentSession | undefined;
    const close = async () => { try { await session?.close(); } finally { log.finish("finished"); } };
    cleanup.push(close);
    session = await AgentSession.start({ ...catalog, stream }, selector, undefined, { cwd, resourceDiscovery: "none", onAgent: log.onAgent, onTrace: log.onTrace,
      resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
      compaction: interactiveCompaction(true, log.directory, "on", {}), ...(resume ? { resume } : {}), ...options });
    return { session, log, close, id: log.identity.sessionId };
  }
  const load = (cwd: string, id?: string, here = false) => loadResume(rootOf(cwd), cwd, id, undefined, here);
  const cli = (cwd: string, args: string[]) => spawnSync(process.execPath, [resolve("src/cli.ts"), ...args], { cwd, encoding: "utf8", input: "/exit\n", timeout: 8_000,
    env: { ...process.env, HARNESS_SESSION_LOG_DIR: "", HARNESS_AUTH_DIR: join(parent, "auth"), PI_MODEL: "", OPENAI_API_KEY: "", OPENCODE_GO_API_KEY: "", OPENCODE_API_KEY: "" } });
  return { before, after, third, move: (from = before, to = after) => renameSync(from, to), start, load, cli, rootOf };
}

test("une session se poursuit dans le nouveau dossier du projet, variables et conversation comprises", limit, async t => {
  const { before, after, move, start, load } = setup(t);
  writeFileSync(join(before, "outils.py"), "class Outil:\n    nom = 'marteau'\n");
  let calls = 0;
  const old = await start(before, model => ++calls === 1
    ? cell(model, "from pathlib import Path\nfrom outils import Outil\ncompteur = 42\nracine = Path.cwd()\noutil = Outil()\ndef double(): return compteur * 2", "avant")
    : reply(model, "Le code de la porte est turquoise."));
  await old.session.runTurn("Mémorise le code de la porte.");
  await old.close();
  const identity = readFileSync(join(old.log.directory, "session.json"), "utf8");
  move();
  await assert.rejects(load(after, old.id), (error: Error) => error.message.includes(before) && /--here/.test(error.message));

  const resume = await load(after, old.id, true);
  assert.equal(resume.savedIn, before);
  let first = "", result = "";
  const next = await start(after, (model, context) => {
    if (!first) {
      first = JSON.stringify(context.messages);
      return cell(model, "import os\nprint('ICI', double(), outil.nom, os.getcwd(), racine)", "apres");
    }
    result = JSON.stringify(context.messages.at(-1));
    return reply(model, "Retrouvé");
  }, resume);
  await next.session.runTurn("Quel était le code ?");
  assert.match(first, /code de la porte est turquoise/);
  assert.ok(result.includes(`ICI 84 marteau ${after} ${before}`), result);
  assert.ok(first.includes(before) && first.includes(after), "l'avis de reprise nomme l'ancien et le nouveau dossier");
  assert.match(first, /still point to the old folder/);
  await next.close();
  // La session d'origine n'est pas réécrite : la nouvelle note seule d'où elle vient.
  assert.equal(readFileSync(join(resume.versionDirectory, "../../session.json"), "utf8"), identity);
  assert.equal(next.log.identity.relocatedFrom, before);

  // Une fois sur place, la session se reprend normalement et garde sa lignée.
  const again = await load(after);
  assert.equal(again.transcript.sessionId, next.id);
  const third = await start(after, (model, context) => {
    assert.equal(JSON.stringify(context.messages).split("still point to the old folder").length - 1, 1, "l'avis de déplacement ne revient pas");
    return reply(model, "Suite");
  }, again);
  assert.equal(third.log.identity.relocatedFrom, undefined);
  assert.equal(lineageRoot(third.log.directory), join(resume.versionDirectory, "../.."));
  assert.equal(await third.session.runTurn("Continue"), "Suite");
});

test("une lignée déplacée garde ses archives et refuse un ancêtre d'un autre dossier", limit, async t => {
  const { before, after, move, start, load, rootOf } = setup(t);
  const old = await start(before, model => reply(model, "Avant"));
  await old.session.runTurn("Un");
  await old.close();
  move();
  const next = await start(after, model => reply(model, "Après"), await load(after, old.id, true));
  await next.session.runTurn("Deux");
  await next.close();
  const kept = readPreviousArchives(await load(after, next.id));
  assert.deepEqual([kept.archives.length, kept.unavailable], [2, false]);
  const directory = join(rootOf(after), next.id), path = join(directory, "session.json");
  assert.equal(lineageRoot(directory), join(rootOf(after), old.id));
  const row = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...row, relocatedFrom: "/ailleurs" }));
  assert.throws(() => lineageRoot(directory), /Inconsistent session lineage/);
  delete row.relocatedFrom;
  writeFileSync(path, JSON.stringify(row));
  assert.throws(() => lineageRoot(directory), /Inconsistent session lineage/);
  assert.equal(readPreviousArchives(await load(after, next.id)).unavailable, true);
});

test("une demande coupée juste après le déplacement se retrouve dans le nouveau dossier", limit, async t => {
  const { before, after, move, start, load } = setup(t);
  const old = await start(before, model => reply(model, "Avant"));
  await old.session.runTurn("Demande d'origine");
  await old.close();
  move();
  const next = await start(after, model => reply(model, "jamais"), await load(after, old.id, true));
  next.session.admit("a", "Demande coupée");
  await next.close();
  const base = await load(after, next.id);
  assert.match(JSON.stringify(base.transcript.messages), /Demande d'origine/);
  assert.equal(base.pending?.prompt, "Demande coupée");
});

/** Pannes entre le déplacement et la première réponse : l'agent n'a encore rien su du nouveau dossier. */
const silences: [string, (session: AgentSession) => Promise<unknown>][] = [
  ["une demande coupée avant la première sauvegarde", async session => { session.admit("a", "Demande coupée"); }],
  ["un réglage changé sans aucun tour", async session => { session.configure({ effort: "low" }); await session.waitForResumeSave(); }],
  ["un premier tour en échec", session => assert.rejects(session.runTurn("Demande en échec"))],
];
for (const [title, interrupt] of silences) test(`l'agent apprend le déplacement même après ${title}`, limit, async t => {
  const { before, after, third, move, start, load } = setup(t);
  const old = await start(before, model => reply(model, "Avant"));
  await old.session.runTurn("Demande d'origine");
  await old.close();
  move();
  const cut = await start(after, () => { throw new Error("Fournisseur en panne"); }, await load(after, old.id, true), { modelRetry: { ...DEFAULT_MODEL_RETRY, enabled: false } });
  await interrupt(cut.session);
  await cut.close();
  move(after, third);
  let seen = "";
  const next = await start(third, (model, context) => { seen = JSON.stringify(context.messages); return reply(model, "Compris"); }, await load(third, cut.id, true));
  await next.session.runTurn("On en est où ?");
  assert.ok(seen.includes(`moved from ${JSON.stringify(JSON.stringify(before)).slice(1, -1)} to ${JSON.stringify(JSON.stringify(third)).slice(1, -1)}`), seen);
  await next.close();
  const last = await start(third, (model, context) => { seen = JSON.stringify(context.messages); return reply(model, "Suite"); }, await load(third));
  await last.session.runTurn("Continue");
  assert.equal(seen.split("The session moved from").length - 1, 1, "l'avis ne revient pas une fois lu");
});

test("après deux déplacements puis un retour, chaque trajet est annoncé une fois et la lignée reste entière", limit, async t => {
  const { before, after, third, move, start, load, rootOf } = setup(t);
  const moves: string[][] = [];
  let id: string | undefined;
  const turn = async (cwd: string) => {
    const session = await start(cwd, (model, context) => {
      moves.push([...JSON.stringify(context.messages).matchAll(/moved from \\"[^"]*\/(\w+)\\" to \\"[^"]*\/(\w+)\\"/g)].map(match => `${match[1]} ${match[2]}`));
      return reply(model, "Fait");
    }, id ? await load(cwd, id, true) : undefined);
    await session.session.runTurn("Continue");
    await session.close();
    id = session.id;
  };
  await turn(before);
  const first = id!;
  move(); await turn(after);
  move(after, third); await turn(third);
  move(third, before); await turn(before);
  await turn(before);
  const all = ["avant apres", "apres ailleurs", "ailleurs avant"];
  assert.deepEqual(moves, [[], all.slice(0, 1), all.slice(0, 2), all, all]);
  assert.equal(lineageRoot(join(rootOf(before), id!)), join(rootOf(before), first));
  assert.equal(readPreviousArchives(await load(before, id)).unavailable, false);
});

test("l'avis de reprise signale un autre système, et se tait quand rien n'a changé", () => {
  const notice = (here: { cwd: string; platform: string }, place?: { cwd: string; platform?: string }) =>
    resumeNotice({ snapshot: null, running: [], transcript: { place } } as unknown as ResumeBase, { restored: 0, failed: [] }, false, "", here);
  const mac = { cwd: "/avant", platform: "darwin arm64" };
  assert.match(notice({ cwd: "/apres", platform: "linux x64" }, mac), /"\/avant" \(darwin arm64\) to "\/apres" \(linux x64\)/);
  assert.match(notice({ cwd: "/avant", platform: "linux x64" }, mac), /darwin arm64.*linux x64/);
  assert.doesNotMatch(notice(mac, mac), /old folder|darwin/);
  // Une sauvegarde plus ancienne n'a pas noté son système : on ne l'invente pas.
  assert.doesNotMatch(notice({ cwd: "/avant", platform: "linux x64" }, { cwd: "/avant" }), /linux/);
  assert.match(notice({ cwd: "/apres", platform: "linux x64" }, { cwd: "/avant" }), /"\/avant" to "\/apres"/);
});

test("un chemin masqué dans le journal n'annonce pas un faux déplacement", limit, async t => {
  const { before, start, load } = setup(t);
  const secret = "jeton-tres-secret-0123456789", cwd = join(before, secret);
  mkdirSync(cwd);
  const old = await start(cwd, model => reply(model, "Avant"), undefined, {}, [secret]);
  await old.session.runTurn("Un");
  await old.close();
  assert.doesNotMatch(readFileSync(join(old.log.directory, "session.json"), "utf8"), new RegExp(secret));
  let seen = "";
  const next = await start(cwd, (model, context) => { seen = JSON.stringify(context.messages); return reply(model, "Après"); }, await load(cwd, old.id, true), {}, [secret]);
  await next.session.runTurn("Deux");
  assert.match(seen, /Session resumed/);
  assert.doesNotMatch(seen, /The session moved from/);
  assert.equal(next.log.identity.relocatedFrom, undefined);
});

test("sans --here, un ancêtre d'un autre dossier reste refusé à la récupération d'une demande coupée", limit, async t => {
  const { before, after, move, start, load, rootOf } = setup(t);
  const old = await start(before, model => reply(model, "Avant"));
  await old.session.runTurn("Un");
  await old.close();
  move();
  const next = await start(after, model => reply(model, "jamais"), await load(after, old.id, true));
  next.session.admit("a", "Demande coupée");
  await next.close();
  const path = join(rootOf(after), next.id, "session.json"), row = JSON.parse(readFileSync(path, "utf8"));
  delete row.relocatedFrom;
  writeFileSync(path, JSON.stringify(row));
  await assert.rejects(load(after, next.id), /Inconsistent session lineage|Incompatible resume directory/);
});

test("la page retrouve le fil, le titre et le nom d'une conversation déplacée", limit, async t => {
  const { before, after, third, move, start, load } = setup(t);
  const settings = join(before, "../reglages"), environment = {};
  const old = await start(before, model => reply(model, "Avant"));
  await old.session.runTurn("Le tout premier message");
  await old.close();
  saveSessionName(settings, old.id, "Porte turquoise");
  move();
  // Reprise abandonnée avant tout message : la session d'origine ne se liste pas dans un dossier qui n'est pas le sien.
  const abandoned = await start(after, model => reply(model, "jamais"), await load(after, old.id, true));
  await abandoned.close();
  rememberFolder(settings, after);
  assert.deepEqual((await readHome(settings, environment)).sessions.map(row => row.id), [abandoned.id]);
  const next = await start(after, model => reply(model, "Après"), await load(after, old.id, true));
  await next.session.runTurn("Un message après le déplacement");
  await next.close();
  const rows = (await readHome(settings, environment)).sessions, row = rows.find(item => item.id === next.id);
  assert.deepEqual([row?.title, row?.name, rows.length], ["Le tout premier message", "Porte turquoise", 2]);
  const lineage = await loadLineage(id => readJournal(settings, id, environment) as never, next.id);
  assert.deepEqual([lineage.journals.map(item => item.session.id), lineage.missing], [[old.id, next.id], undefined]);
  // Rangée, la conversation garde son titre même quand son dossier n'est plus dans la liste récente.
  await manageSessions(settings, "archive", [next.id], environment);
  assert.equal((await readHome(settings, environment)).archived?.[0]?.title, "Le tout premier message");
  writeFileSync(join(settings, "dossiers.json"), "[]");
  assert.equal((await readHome(settings, environment)).archived?.[0]?.name, "Porte turquoise");
  // Une session étrangère, sans lien avec le dossier, reste inconnue.
  mkdirSync(third);
  const stranger = new SessionLog({ cwd: third, root: join(after, ".harness-state/sessions"), model: selector, mode: "chat", environment });
  stranger.finish("finished");
  rememberFolder(settings, after);
  await assert.rejects(readJournal(settings, stranger.identity.sessionId, environment), /Unknown session/);
});

test("de retour au dossier d'origine, une reprise abandonnée ne cache pas la première conversation", limit, async t => {
  const { before, after, move, start, load } = setup(t);
  const settings = join(before, "../reglages");
  const first = await start(before, model => reply(model, "Un"));
  await first.session.runTurn("Premier message");
  await first.close();
  move();
  const second = await start(after, model => reply(model, "Deux"), await load(after, first.id, true));
  await second.session.runTurn("Second message");
  await second.close();
  move(after, before);
  rememberFolder(settings, before);
  const ids = async () => (await readHome(settings, {})).sessions.map(row => row.id).sort();
  assert.deepEqual(await ids(), [first.id]);
  const abandoned = await start(before, model => reply(model, "jamais"), await load(before, second.id, true));
  await abandoned.close();
  assert.deepEqual(await ids(), [first.id, abandoned.id].sort());
  const lineage = await loadLineage(id => readJournal(settings, id, {}) as never, abandoned.id);
  assert.deepEqual([lineage.journals.map(item => item.session.id), lineage.missing], [[first.id, second.id, abandoned.id], undefined]);
  const back = await start(before, model => reply(model, "Trois"), await load(before, second.id, true));
  await back.session.runTurn("Troisième message");
  await back.close();
  assert.deepEqual(await ids(), [abandoned.id, back.id].sort(), "la reprise qui a reçu un message continue bien la première");
});

test("avec un dossier de journaux commun, chaque dossier liste ses sessions et le fil passe de l'un à l'autre", limit, async t => {
  const { before, after, third, start, load, rootOf } = setup(t, true);
  const settings = join(before, "../reglages"), environment = { HARNESS_SESSION_LOG_DIR: rootOf(before) };
  for (const folder of [after, third]) mkdirSync(folder);
  const old = await start(before, model => reply(model, "Avant"));
  await old.session.runTurn("Premier message");
  await old.close();
  const next = await start(after, model => reply(model, "Après"), await load(after, old.id, true));
  await next.session.runTurn("Second message");
  await next.close();
  const stranger = await start(third, model => reply(model, "Ailleurs"));
  await stranger.session.runTurn("Sans rapport");
  await stranger.close();
  rememberFolder(settings, after);
  const lineage = await loadLineage(id => readJournal(settings, id, environment) as never, next.id);
  assert.deepEqual(lineage.journals.map(item => item.session.id), [old.id, next.id]);
  await assert.rejects(readJournal(settings, stranger.id, environment), /Unknown session/);
  rememberFolder(settings, before);
  assert.deepEqual((await readHome(settings, environment)).sessions.map(row => `${row.folder} ${row.id}`).sort(), [`${before} ${old.id}`, `${after} ${next.id}`].sort());
});

test("un premier tour réussi mais non sauvegardé laisse l'avis de déplacement à redire", limit, async t => {
  for (const interrupt of [(session: AgentSession) => session.configure({ effort: "low" }), (session: AgentSession) => session.admit("b", "Demande coupée")]) {
    const { before, after, move, start, load } = setup(t);
    const old = await start(before, model => reply(model, "Avant"));
    await old.session.runTurn("Un");
    await old.close();
    move();
    const cut = await start(after, model => reply(model, "Réponse perdue"), await load(after, old.id, true));
    // Le dossier de reprise refuse toute écriture pendant la sauvegarde du tour.
    const blocked = join(cut.log.directory, "resume");
    writeFileSync(blocked, "", { mode: 0o600 });
    await cut.session.runTurn("Deux");
    rmSync(blocked);
    interrupt(cut.session);
    await cut.session.waitForResumeSave();
    await cut.close();
    let seen = "";
    let answers: string[] = [];
    const next = await start(after, (model, context) => {
      seen = JSON.stringify(context.messages);
      answers = context.messages.filter(message => message.role === "assistant").map(message => JSON.stringify(message.content));
      return reply(model, "Compris");
    }, await load(after, cut.id));
    await next.session.runTurn("Trois");
    // Le registre des demandes garde la réponse, la conversation sauvegardée date d'avant.
    assert.deepEqual(answers.map(text => /Avant|Réponse perdue/.exec(text)?.[0]), ["Avant"]);
    assert.match(seen, /The session moved from/);
  }
});

test("--here se lit avec --resume id, et le lanceur ne le garde pas pour les sessions suivantes", () => {
  assert.deepEqual(parseSubagentsArgs(["--serve", "--port", "0", "--resume", "abc", "--here"]).resume, { id: "abc", here: true });
  assert.deepEqual(parseSubagentsArgs(["--here", "--chat", "--resume", "abc"]).resume, { id: "abc", here: true });
  assert.equal(parseSubagentsArgs(["--chat", "--resume", "abc"]).resume?.here, undefined);
  for (const args of [["--chat", "--here"], ["--chat", "--resume", "--here"], ["--chat", "--resume", "abc", "--here", "--here"]]) {
    assert.throws(() => parseSubagentsArgs(args), /--resume id --here/, args.join(" "));
  }
  assert.deepEqual(parseGuiArgs(["--resume", "abc", "--here"]).engine, ["--resume", "abc", "--here"]);
  for (const args of [["--here"], ["--resume", "--here"]]) assert.throws(() => parseGuiArgs(args), /Usage/, args.join(" "));
  assert.deepEqual(withoutResume(["--resume", "abc", "--here", "--compaction", "off"]), ["--compaction", "off"]);
});

test("la commande dit où la session a été enregistrée et la poursuit avec --here", limit, async t => {
  const { before, after, move, start, cli } = setup(t);
  const old = await start(before, model => reply(model, "Le code est turquoise."));
  await old.session.runTurn("Mémorise le code");
  await old.close();
  move();
  const lost = cli(after, ["--chat", "--resume"]);
  assert.equal(lost.status, 1, lost.stdout);
  assert.ok(lost.stderr.includes(before) && lost.stderr.includes(`--resume ${old.id.slice(0, 8)} --here`), lost.stderr);
  const moved = cli(after, ["--chat", "--resume", old.id.slice(0, 8), "--here"]);
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /Session resumed.*turns 1/);
});

test("sans reprise possible, l'indication vaut aussi pour une session coupée avant sa première sauvegarde", limit, async t => {
  const { before, after, move, start, load } = setup(t);
  const old = await start(before, model => reply(model, "jamais"));
  old.session.admit("a", "Demande coupée");
  await old.close();
  move();
  await assert.rejects(load(after), (error: Error) => error.message.includes(before) && error.message.includes(`--resume ${old.id.slice(0, 8)} --here`));
  assert.equal((await load(after, old.id, true)).pending?.prompt, "Demande coupée");
});
