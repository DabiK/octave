import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import test from "node:test";
import * as project from "../src/move/project.ts";
import * as ssh from "../src/move/ssh.ts";

test("Windows : le suffixe privé d’un autre dossier ne contient jamais de lettre de lecteur", t => {
  assert.equal(project.logSuffix("other\\logs", win32), "\\other\\logs");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-private-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "a"));
  const { privatePath } = project.exclusions(root, join(root, "a"), { environment: { HARNESS_SESSION_LOG_DIR: "logs" } });
  assert.ok(privatePath("b/logs/thread/resume/state.bin"));
  assert.ok(!privatePath("b/catalogs/thread/resume/state.bin"));
});

test("Windows : connexion sans socket Unix, sans PATH du projet et sans transfert des variables", () => {
  const env = ssh.sshEnvironment({ USERPROFILE: "C:\\Users\\Octave", PATH: "C:\\project", SECRET: "not-for-ssh" }, "win32");
  assert.equal(env.USERPROFILE, "C:\\Users\\Octave");
  assert.equal(env.SECRET, undefined);
  assert.ok(!env.PATH?.includes("project"));
  assert.ok(ssh.sshProgram("win32").endsWith("\\System32\\OpenSSH\\ssh.exe"));
  assert.deepEqual(ssh.controlOptions("temp", "win32"), []);
  assert.deepEqual(ssh.controlOptions("temp", "darwin"), ["-S", join("temp", "s")]);
  assert.match(ssh.moveRestriction("win32")!, /Windows/);
  assert.equal(ssh.moveRestriction("linux"), undefined);
  assert.equal(ssh.moveRestriction("darwin"), undefined);
});
