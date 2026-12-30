import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { include, readProject } from "../src/move/project.ts";
import { checkDestination, reconcile, snapshot } from "../src/move/reconcile.ts";

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "octave-private-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = (name: string) => { const path = join(dir, name); mkdirSync(path); return path; };
  const root = folder("project"), staged = folder("incoming"), base = folder("base"), temp = folder("inventory");
  function write(parent: string, path: string) {
    mkdirSync(dirname(join(parent, path)), { recursive: true });
    writeFileSync(join(parent, path), "fixture");
  }
  return { dir, root, staged, base, temp, write };
}

test("le fichier de clés effectif ne part ni par défaut ni par inclusion, même derrière un alias", async t => {
  const { dir, root, temp, write } = fixture(t);
  write(root, "config/provider.env"); write(root, "config/example.env");
  symlinkSync(root, join(dir, "alias"));
  const environment = { OCTAVE_ENV_FILE: join(dir, "alias/config/provider.env") };
  const project = await readProject(root, temp, { environment });
  assert.deepEqual(project.files, ["config/", "config/example.env"]);
  assert.deepEqual(project.left, []);
  assert.deepEqual(include(project, root, "config").files, project.files);
  assert.throws(() => include(project, root, "config/provider.env"), /cannot be added/);
});

test("le retour conserve les exclusions locales du départ même si le profil change et que les fichiers n’existaient pas", async t => {
  const { dir, root, staged, base, temp, write } = fixture(t);
  symlinkSync(root, join(dir, "alias"));
  const environment = { HARNESS_AUTH_DIR: join(dir, "alias/profil"), HARNESS_SESSION_LOG_DIR: "historique", OCTAVE_ENV_FILE: join(root, "provider.env") };
  await snapshot(root, base, await readProject(root, temp, { environment, service: join(root, "daemon") }));
  const paths = ["profil/auth.json", "historique/events.jsonl", "daemon/service.json", "provider.env", ".codex/auth.json", ".config/gh/hosts.yml"];
  for (const path of [...paths, "public"]) write(staged, path);
  const review = await reconcile(root, base, staged);
  assert.deepEqual(review.changes, ["public"]);
  assert.deepEqual(review.conflicts, []);
  await review.apply(false, true);
  for (const path of paths) assert.ok(!existsSync(join(root, path)), path);
  assert.equal(readFileSync(join(root, "public"), "utf8"), "fixture");
});

test("les nouveaux réglages locaux ne sont ni supprimés ni remplacés au retour, même sans exclusion dans la base", async t => {
  const { root, staged, base, temp, write } = fixture(t);
  write(root, "config/provider.env");
  await snapshot(root, base, await readProject(root, temp));
  write(staged, "PROFIL/auth.json"); write(staged, "daemon/service.json"); write(staged, "logs/entry");
  const environment = { HARNESS_AUTH_DIR: join(root, "profil"), HARNESS_SESSION_LOG_DIR: "logs", OCTAVE_ENV_FILE: join(root, "config/provider.env") };
  const review = await reconcile(root, base, staged, [], { environment, service: join(root, "daemon") });
  assert.deepEqual(review.changes, []);
  await review.apply(false, true);
  assert.equal(readFileSync(join(root, "config/provider.env"), "utf8"), "fixture");
  for (const path of ["PROFIL", "daemon", "logs"]) assert.ok(!existsSync(join(root, path)));
});

test("un lien importé ne peut pas désigner un réglage privé local", async t => {
  const { root, staged, base, temp } = fixture(t);
  const environment = { HARNESS_AUTH_DIR: join(root, "profil") };
  await snapshot(root, base, await readProject(root, temp, { environment }));
  symlinkSync("profil/auth.json", join(staged, "link"));
  const review = await reconcile(root, base, staged);
  await assert.rejects(review.apply(false), /Unsafe symbolic link/);
});

test("une nouvelle destination ne peut recouvrir un profil ni installer une arborescence de comptes", t => {
  const { root, staged, write } = fixture(t), target = join(root, "new"), environment = { HARNESS_AUTH_DIR: join(root, "profil") };
  assert.throws(() => checkDestination(join(root, "profil/new"), "", { environment }), /private/);
  assert.throws(() => checkDestination(target, "", { environment: { OCTAVE_ENV_FILE: join(target, "provider.env") } }), /private/);
  write(staged, "src/config");
  checkDestination(target, "", { environment }, staged);
  write(staged, "src/.codex/auth.json");
  assert.throws(() => checkDestination(target, "", { environment }, staged), /private/);
});

test("une modification des chemins privés après la revue invalide l’installation", async t => {
  const { root, staged, base, temp, write } = fixture(t);
  await snapshot(root, base, await readProject(root, temp));
  write(staged, "config");
  const environment = { OCTAVE_ENV_FILE: join(root, "initial") };
  const review = await reconcile(root, base, staged, [], { environment });
  environment.OCTAVE_ENV_FILE = join(root, "config");
  await assert.rejects(review.apply(false), /review/i);
  assert.ok(!existsSync(join(root, "config")));
});

test("la GUI fournit le fichier résolu de chaque fenêtre au contrôle des déplacements", async t => {
  const { Engines } = await import("../gui/server/launch.ts");
  const { root } = fixture(t), settings = join(root, "profil"), envFile = join(root, "provider.env");
  const engines = new Engines({ origins: [], settings, envFile, environment: {} });
  const environment = { OCTAVE_ENV_FILE: "relative.env", HARNESS_SESSION_LOG_DIR: "journaux" };
  engines.addWindow("other", { flags: [], environment, envFile: join(root, "relative.env") });
  assert.equal(engines.environment().OCTAVE_ENV_FILE, envFile);
  assert.equal(engines.environment().HARNESS_AUTH_DIR, settings);
  assert.equal(engines.environment("other").OCTAVE_ENV_FILE, join(root, "relative.env"));
  assert.equal(engines.environment("other").HARNESS_SESSION_LOG_DIR, "journaux");
  assert.equal(environment.OCTAVE_ENV_FILE, "relative.env");
});
