import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { git } from "../src/move/git.ts";
import { include, readProject } from "../src/move/project.ts";
import { reconcile, snapshot } from "../src/move/reconcile.ts";
import { freezeMove, reviewKey } from "../src/move/review.ts";

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "octave-depart-"))), root = join(dir, "projet");
  mkdirSync(root);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, text = "test") => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const temporary = () => mkdtempSync(join(dir, "inventory-"));
  return { dir, root, write, temporary };
}

test("les comptes, services et authentifications personnalisées ne sont ni envoyés ni proposés, même sous un dossier ajouté", async t => {
  const { root, write, temporary } = fixture(t);
  const privateFiles = [".harness/auth.json", ".aws/credentials", ".ssh/config", ".pi/agent/auth.json", ".codex/auth.json", ".gnupg/keyring", ".config/gh/hosts.yml", "profil/auth.json", "service-prive/connection.json", "journal/session.json"];
  for (const path of privateFiles) write(`notes/${path}`);
  write("notes/public.txt");
  const environment = { HARNESS_AUTH_DIR: join(root, "notes/profil"), HARNESS_SESSION_LOG_DIR: "notes/journal" };
  const project = await readProject(root, temporary(), { environment, service: join(root, "notes/service-prive") });
  assert.deepEqual(project.files, ["notes/", "notes/public.txt"]);
  assert.deepEqual(project.left, []);
  assert.deepEqual(include(project, root, "notes/").files, project.files);
  for (const path of privateFiles) assert.throws(() => include(project, root, `notes/${path}`), /cannot be added/);
  await assert.rejects(readProject(join(root, "notes/.aws"), temporary()), /private/);
});

test("l’inclusion d’un dépôt imbriqué ne parcourt ni ses métadonnées Git ni les dépôts nus", async t => {
  const { root, write, temporary } = fixture(t);
  for (const path of ["outil/.git/config", "outil/enfant/.GIT", "outil/fichier", "outil/miroir/HEAD", "outil/miroir/config", "outil/miroir/objects/x", "outil/miroir/refs/y"]) write(path);
  const project = await readProject(root, temporary());
  assert.deepEqual(project.left, ["outil/"]);
  assert.deepEqual(include(project, root, "outil/").files, ["outil/", "outil/enfant/", "outil/fichier"]);
  for (const path of ["outil/.git/config", "outil/enfant/.GIT", "outil/miroir/config"]) assert.throws(() => include(project, root, path), /cannot be added/);
});

test("un dépôt nu reste privé même si Git masque HEAD mais pas config", async t => {
  const { root, write, temporary } = fixture(t);
  await git(root, ["init", "-q"]);
  await git(root, ["init", "-q", "--bare", "miroir"]);
  write(".gitignore", "HEAD\n");
  const project = await readProject(root, temporary());
  assert.deepEqual(project.files, [".gitignore"]);
  assert.throws(() => include(project, root, "miroir/config"), /cannot be added/);
});

test("Git ne peut pas transporter un compte via son index, y compris après suppression de l’index seul", async t => {
  const { root, write, temporary } = fixture(t);
  await git(root, ["init", "-q"]);
  write(".aws/credentials");
  assert.deepEqual((await readProject(root, temporary())).files, []);
  await git(root, ["add", ".aws/credentials"]);
  await assert.rejects(readProject(root, temporary()), /private/);
  await git(root, ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "test"]);
  await git(root, ["rm", "--cached", ".aws/credentials"]);
  await assert.rejects(readProject(root, temporary()), /private/);
});

test("la copie de départ, la sauvegarde et la base du retour restent figées pendant l’envoi", async t => {
  const { root, write, temporary } = fixture(t);
  write("src/a", "A");
  symlinkSync("src/a", join(root, "lien"));
  const saved = { root: temporary(), files: ["session"], id: "id", lineage: ["id"] };
  writeFileSync(join(saved.root, "session"), "v1");
  const project = await readProject(root, temporary()), key = reviewKey(project, saved);
  const frozen = await freezeMove(project, saved, temporary(), true);
  assert.equal(frozen.key, key);
  assert.equal(reviewKey(await readProject(root, temporary()), saved), key);
  write("src/a", "B");
  assert.notEqual(reviewKey(project, saved), key);
  writeFileSync(join(saved.root, "session"), "v2");
  assert.equal(readFileSync(join(frozen.sessions, "session"), "utf8"), "v1");
  assert.equal(readFileSync(join(frozen.root, "src/a"), "utf8"), "A");
  assert.equal(readlinkSync(join(frozen.root, "lien")), "src/a");
  const base = temporary();
  await snapshot(root, base, { ...project, frozen });
  const review = await reconcile(root, base, frozen.root);
  assert.deepEqual(review.changes, []);
  assert.deepEqual(review.conflicts, []);
});

test("un fichier propre transmis par Git reste dans la base figée, même si le dossier change avant son enregistrement", async t => {
  const { root, write, temporary } = fixture(t);
  write("suivi", "A");
  await git(root, ["init", "-q"]);
  await git(root, ["add", "suivi"]);
  const project = await readProject(root, temporary()), saved = { root: temporary(), files: [], id: "id", lineage: ["id"] };
  assert.deepEqual(project.files, []);
  const key = reviewKey(project, saved), frozen = await freezeMove(project, saved, temporary(), true);
  assert.equal(frozen.key, key);
  assert.equal(reviewKey(await readProject(root, temporary()), saved), key);
  write("suivi", "B");
  assert.notEqual(reviewKey(project, saved), key);
  const base = temporary();
  await snapshot(root, base, { ...project, frozen });
  assert.deepEqual((await reconcile(root, base, frozen.root)).changes, []);
  const remote = temporary();
  writeFileSync(join(remote, "suivi"), "C");
  assert.deepEqual((await reconcile(root, base, remote)).conflicts, ["suivi"]);
});
