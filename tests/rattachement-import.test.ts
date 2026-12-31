// Vrais journaux, sauvegardes et publication sur disque. Aucun moteur ni accès réseau.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { rememberFolder, readJournal } from "../gui/server/home.ts";
import { Engines } from "../gui/server/launch.ts";
import { prepareSessions } from "../src/move/incoming.ts";
import { markMoved } from "../src/move/mark.ts";
import { copyPrivate } from "../src/move/parcels.ts";
import { PREFIX, receive } from "../src/move/receive.ts";
import { readSaved } from "../src/move/saved.ts";
import { SessionLog, sessionLogRoot } from "../src/session-log.ts";
import { loadResume, writeResume } from "../src/session-resume.ts";

function workspace(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-attachment-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, settings: join(root, "settings"), local: join(root, "local"), remote: join(root, "remote") };
}

async function session(root: string, cwd: string, text: string, parent?: { id: string; cwd: string }) {
  const model = "openai/test", log = new SessionLog({ cwd, root, model, mode: "chat", environment: {}, resumedFrom: parent?.id, savedIn: parent?.cwd });
  const id = log.identity.sessionId, message = { role: "user" as const, timestamp: Date.now(), content: text };
  log.onAgent({ subscribe(next: (event: unknown) => void) {
    next({ type: "message_start", message });
    return () => {};
  } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
  log.finish("finished");
  await writeResume(log.directory, { schemaVersion: 1, sessionId: id, providerSessionId: id, model, effort: "high", subagents: "enabled", maxDepth: 2, turns: 1, messages: [message] },
    { history: { sequence: 0, outputs: [] }, snapshot: async () => { throw new Error("No Python in this fixture"); } });
  return { id, cwd };
}

async function restart(settings: string, environment: NodeJS.ProcessEnv, folder: string, tip: string, source: string) {
  const engines = new Engines({ settings, environment, origins: [], envFile: join(settings, "empty.env") });
  const { sessions } = await engines.home();
  assert.deepEqual(sessions.map(row => [row.id, row.folder, row.title]), [[tip, folder, "Début"]]);
  assert.equal((await readJournal(settings, tip, environment)).session.folder, folder);
  const logs = sessionLogRoot(folder, environment);
  assert.equal(JSON.parse(readFileSync(join(logs, tip, "session.json"), "utf8")).cwd, source);
  engines.launch = (cwd, flags) => {
    assert.equal(cwd, folder);
    assert.deepEqual(flags, ["--resume", tip, "--here"]);
    throw new Error("launch intercepted");
  };
  await assert.rejects(engines.start({ folder, resume: tip }), /launch intercepted/);
  assert.equal((await loadResume(logs, folder, tip, undefined, true)).savedIn, source);
  return engines;
}

test("après publication sur le serveur sans ouverture, un nouveau lanceur retrouve le fil dans son sous-dossier", async t => {
  const { root, settings, local, remote } = workspace(t), stage = join(root, PREFIX + "test"), logs = join(stage, "sessions");
  for (const [key, value] of Object.entries({ HARNESS_AUTH_DIR: settings, HARNESS_SESSION_LOG_DIR: "" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  mkdirSync(join(stage, "project"), { recursive: true });
  const { id } = await session(logs, local, "Début"), folder = join(remote, "sub");
  writeFileSync(join(stage, "move.json"), JSON.stringify({ managed: true, folder: remote, inside: "sub", session: id, version: "1", python: false, replaced: [] }));
  await receive(["finish", stage], Readable.from([]));
  await restart(settings, {}, folder, id, local);
  const saved = await readSaved(sessionLogRoot(folder, {}), folder, id, true);
  assert.ok(!saved.files.includes(`${id}/attachment.json`), "le rattachement ne repart pas vers une autre machine");
});

test("au retour, seul le dernier tour distant est proposé et relançable dans le dossier local, même avec des journaux communs", async t => {
  const { root, settings, local, remote } = workspace(t), logs = join(root, "logs"), staging = join(root, "download");
  const environment = { HARNESS_SESSION_LOG_DIR: logs };
  for (const folder of [local, remote]) { mkdirSync(folder); rememberFolder(settings, folder); }
  const initial = await session(logs, local, "Début");
  mkdirSync(staging, { mode: 0o700 });
  copyPrivate(join(logs, initial.id), join(staging, initial.id));
  const mark = { host: "server", folder: remote, at: new Date().toISOString(), transfer: "test" };
  markMoved(join(logs, initial.id), mark);
  const last = await session(staging, remote, "Suite", initial);
  const saved = await readSaved(staging, remote, last.id);
  const prepared = await prepareSessions({ saved, project: remote, files: [] }, local, "", environment,
    { ...mark, directory: root, root: local, inside: "", sessions: logs, lineage: [initial.id] });
  try { prepared.publish(); } finally { await prepared.close(); }
  const launcher = await restart(settings, environment, local, last.id, remote);
  assert.equal((await readJournal(settings, initial.id, environment)).session.title, "Début");
  await assert.rejects(launcher.start({ folder: local, resume: initial.id }), /Unknown session/);
  await assert.rejects(launcher.start({ folder: remote, resume: last.id }), /Unknown session/);
});

test("une copie locale rattache aussi les ancêtres au dossier définitif, pas au dossier provisoire", async t => {
  const { root, settings, local, remote } = workspace(t), logs = join(root, "logs"), project = join(root, "stage");
  mkdirSync(project);
  const initial = await session(logs, remote, "Début"), last = await session(logs, remote, "Suite", initial);
  const saved = await readSaved(logs, remote, last.id);
  const prepared = await prepareSessions({ saved, project, files: [] }, project, "sub", {}, undefined, local);
  try { prepared.publish(); } finally { await prepared.close(); }
  const folder = join(local, "sub");
  rememberFolder(settings, folder);
  const launcher = await restart(settings, {}, folder, last.id, remote);
  assert.equal((await readJournal(settings, initial.id, {})).session.folder, folder);
  const next = await session(sessionLogRoot(folder, {}), folder, "Reprise locale", last);
  assert.deepEqual((await launcher.home()).sessions.map(row => [row.id, row.title, row.lineage]), [[next.id, "Début", [last.id, initial.id]]]);
});
