// Même UUID au retour sans nouveau tour : le journal de départ reste sur disque, en lecture seule.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { knownSession, manageSessions, readHome, readJournal, rememberFolder } from "../gui/server/home.ts";
import { attachSessions } from "../src/move/attachment.ts";
import { copyPrivate } from "../src/move/parcels.ts";
import { markMoved, readMoved } from "../src/move/mark.ts";
import { SessionLog, sessionLogRoot } from "../src/session-log.ts";

function chat(cwd: string, text?: string, resumedFrom?: string, savedIn?: string) {
  const log = new SessionLog({ cwd, environment: {}, model: "test", mode: "chat", resumedFrom, savedIn });
  if (text) log.onAgent({ subscribe(next: (event: unknown) => void) {
    next({ type: "message_start", message: { role: "user", content: text } });
    return () => {};
  } } as unknown as Parameters<SessionLog["onAgent"]>[0], "main");
  log.finish("finished");
  return log.identity.sessionId;
}

for (const priorImport of [false, true]) test(`le retour dans un worktree prime sur le dossier rouvert depuis (${priorImport ? "second retour" : "premier retour"})`, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-worktree-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "settings"), original = join(root, "original"), worktree = join(root, "worktree");
  const source = sessionLogRoot(original, {}), target = sessionLogRoot(worktree, {});
  const id = chat(original, "Début");
  if (priorImport) attachSessions(source, [id], id, original);
  rememberFolder(settings, original);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  copyPrivate(join(source, id), join(target, id));
  markMoved(join(source, id), { host: "server", folder: "/remote", at: new Date().toISOString(), transfer: "test" });
  assert.equal((await readJournal(settings, id, {})).moved?.host, "server");
  attachSessions(target, [id], id, worktree);
  assert.equal(readMoved(join(target, id), true), undefined);
  assert.equal(readMoved(join(source, id), true)?.host, "server");
  rememberFolder(settings, worktree, new Date(), id);
  chat(worktree, undefined, id, original); // Reprise refermée sans message.
  chat(original, "Autre fil");
  rememberFolder(settings, original);

  const home = await readHome(settings, {});
  assert.deepEqual(home.sessions.filter(row => row.id === id).map(row => [row.folder, row.title]), [[worktree, "Début"]]);
  assert.equal(home.folders.find(row => row.path === original)?.sessions, 1);
  assert.equal((await knownSession(settings, id, {})).folder, worktree);
  const journal = await readJournal(settings, id, {});
  assert.equal(journal.session.folder, worktree);
  assert.equal(journal.moved, undefined);
  for (let i = 0; i < 24; i++) rememberFolder(settings, join(root, `autre-${i}`));
  rememberFolder(settings, original);
  assert.equal((await knownSession(settings, id, {})).folder, worktree);
  assert.deepEqual((await readHome(settings, {})).sessions.filter(row => row.id === id).map(row => row.folder), [worktree]);
  await manageSessions(settings, "archive", [id], {});
  assert.deepEqual((await readHome(settings, {})).archived?.map(row => row.folder), [worktree]);
  // Même après la sortie du worktree des dossiers récents, son archive reste propriétaire.
  for (let i = 0; i < 24; i++) rememberFolder(settings, join(root, `autre-${i}`));
  rememberFolder(settings, original);
  assert.deepEqual((await readHome(settings, {})).archived?.map(row => row.folder), [worktree]);
  assert.equal((await knownSession(settings, id, {})).folder, worktree);
  await manageSessions(settings, "restore", [id], {});
  const next = chat(worktree, "Suite", id, original);
  const rows = (await readHome(settings, {})).sessions;
  assert.equal(rows.find(row => row.id === next)?.title, "Début");
  assert.ok(!rows.some(row => row.id === id), "le départ ne réapparaît pas après une reprise");
  assert.equal(readMoved(join(source, id))?.host, "server");
});

test("archiver le retour avec un nouveau tour ne fait pas réapparaître le départ hors des récents", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-worktree-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = join(root, "settings"), original = join(root, "original"), worktree = join(root, "worktree");
  const source = sessionLogRoot(original, {}), target = sessionLogRoot(worktree, {});
  const id = chat(original, "Début");
  mkdirSync(target, { recursive: true, mode: 0o700 });
  copyPrivate(join(source, id), join(target, id));
  markMoved(join(source, id), { host: "server", folder: "/remote", at: new Date().toISOString(), transfer: "test" });
  const next = chat(worktree, "Suite", id, original);
  attachSessions(target, [id, next], next, worktree);
  rememberFolder(settings, worktree, new Date(), next);
  await manageSessions(settings, "archive", [next], {});
  for (let i = 0; i < 24; i++) rememberFolder(settings, join(root, `autre-${i}`));
  rememberFolder(settings, original);
  const home = await readHome(settings, {});
  assert.deepEqual(home.archived?.map(row => [row.id, row.title]), [[next, "Début"]]);
  assert.ok(!home.sessions.some(row => row.id === id));
});
