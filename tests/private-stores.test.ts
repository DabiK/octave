import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { privateServiceDirectory, publishService, readService, readOpenSessions, writeOpenSessions } from "../gui/server/service-client.ts";
import { BotStore } from "../src/bot/store.ts";
import { findEngine, publishEngine } from "../src/engine/discovery.ts";
import { depositEvent, EventInbox } from "../src/event-inbox.ts";
import { ExecutionStore } from "../src/execution-store.ts";
import { createModelAuth } from "../src/model-auth.ts";
import { ensurePrivateDirectory, privateEntry, UnsafeEntry } from "../src/private-entry.ts";
import { closePrivateHelper } from "../src/windows-private.ts";
import { SessionLog, sameProcess } from "../src/session-log.ts";
import { loadResume, SessionOpen, writeResume } from "../src/session-resume.ts";

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "octave privé "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "état de test");
}

function grantRead(path: string) {
  if (process.platform === "win32") {
    execFileSync(join(process.env.SystemRoot!, "System32", "icacls.exe"), [path, "/grant", "*S-1-1-0:R"], { windowsHide: true });
  } else chmodSync(path, 0o744);
}

test("un journal vivant reste protégé ; deux générations se publient et une ACL ouverte interdit la reprise", async t => {
  const root = folder(t), model = "openai/gpt-4.1-mini";
  const log = new SessionLog({ root, mode: "chat", model });
  t.after(() => log.finish("finished"));
  const { sessionId, processStarted, processStartedUtc } = log.identity;
  if (process.platform === "win32") {
    assert.match(processStartedUtc!, /^win32:\d+$/);
    assert.equal(sameProcess(process.pid, processStarted, processStartedUtc), true);
    assert.equal(sameProcess(process.pid, processStarted, "win32:1"), false);
    assert.equal(sameProcess(process.pid, null), null);
  }
  const store = await ExecutionStore.open(log.directory);
  await assert.rejects(ExecutionStore.open(log.directory), /already in use/);
  await store.close();
  const save = (turns: number) => writeResume(log.directory, {
    sessionId, schemaVersion: 1, providerSessionId: sessionId, turns, messages: [], model, effort: "low", subagents: "enabled", maxDepth: 2,
  }, { history: { sequence: turns, outputs: [] }, requireSnapshot: true, async snapshot(path) {
    writeFileSync(join(path, "state.bin"), "offline", { mode: 0o600 });
    writeFileSync(join(path, "manifest.json"), JSON.stringify({ version: 1, savedNames: [], skipped: [] }), { mode: 0o600 });
  } });
  await save(1);
  const current = await save(2);
  const restore = () => loadResume(root, process.cwd(), sessionId);
  await assert.rejects(restore(), SessionOpen);
  log.finish("finished");
  assert.equal((await restore()).history.sequence, 2);
  grantRead(join(current.snapshot!, "state.bin"));
  await assert.rejects(restore(), UnsafeEntry);
});

test("boîte, bot, moteur et service publient des fichiers privés sans écraser un concurrent", t => {
  const directory = folder(t);
  ensurePrivateDirectory(directory);
  const event = { schemaVersion: 1, id: "event", source: "test", text: "offline", at: new Date().toISOString(), ifActive: "hold", ifIdle: "hold" } as const;
  assert.equal(depositEvent(directory, event), true);
  assert.equal(depositEvent(directory, event), false);
  const inbox = new EventInbox(directory, () => {});
  assert.deepEqual(inbox.pending(), [event]);
  inbox.settle(event.id);
  assert.deepEqual(inbox.pending(), []);
  const bot = join(directory, "bot");
  new BotStore(bot, { create: true }).close();
  new BotStore(bot).close();
  closePrivateHelper();
  assert.ok(privateEntry(join(bot, "bot.db"), false), "le contrôle repart après la libération du venv");
  const token = "a".repeat(64), startedAt = event.at, pid = process.pid;
  const engine = { token, startedAt, pid, url: "ws://127.0.0.1:9001/", sessionId: "offline" };
  publishEngine(directory, engine);
  assert.deepEqual(findEngine(directory, directory), engine);
  const service = privateServiceDirectory(join(directory, "service"));
  const info = { version: 1, token, startedAt, pid, url: "http://127.0.0.1:9002/", instance: "offline", release: { home: directory, fingerprint: "offline" } } as const;
  publishService(service, info);
  assert.throws(() => publishService(service, { ...info, instance: "another" }), { code: "EEXIST" });
  assert.deepEqual(readService(service), info);
  const sessions = [{ id: "e733bb82-a9c2-400d-9935-870732ab425d", folder: directory, root: directory, environment: {}, envFile: join(directory, ".env") }];
  writeOpenSessions(service, sessions);
  assert.deepEqual(readOpenSessions(service), sessions);
  if (process.platform === "win32") {
    grantRead(join(directory, "engine.json"));
    assert.throws(() => findEngine(directory, directory), UnsafeEntry);
    grantRead(join(service, "service.json"));
    assert.throws(() => readService(service), UnsafeEntry);
  }
});

test("les droits des identifiants sont revérifiés à chaque lecture, même après ouverture", async t => {
  const directory = folder(t);
  const auth = await createModelAuth(directory);
  assert.deepEqual(await auth.credentials.list(), []);
  grantRead(join(directory, "auth.json"));
  await assert.rejects(auth.credentials.list(), /credential storage unavailable/);
  await assert.rejects(createModelAuth(directory), /credential storage unavailable/);
});

test("un dossier privé n'accepte ni liens ni droits de lecture étrangers", t => {
  const directory = folder(t), link = directory + "-link";
  ensurePrivateDirectory(directory);
  symlinkSync(directory, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => ensurePrivateDirectory(link), UnsafeEntry);
  if (process.platform === "win32") {
    assert.throws(() => ensurePrivateDirectory(join(link, "nested")), UnsafeEntry);
    const file = join(directory, "private");
    writeFileSync(file, "test");
    linkSync(file, file + "-link");
    assert.throws(() => privateEntry(file, false), UnsafeEntry);
  }
  grantRead(directory);
  assert.throws(() => ensurePrivateDirectory(directory), UnsafeEntry);
});
