import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Engines } from "../gui/server/launch.ts";
import { git } from "../src/move/git.ts";
import { exclusions, include, readProject } from "../src/move/project.ts";
import { checkDestination, reconcile, snapshot } from "../src/move/reconcile.ts";

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "octave-windows-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "repo"), alias = join(dir, "alias"), settings = join(dir, "settings");
  mkdirSync(root);
  symlinkSync(root, alias);
  const write = (path: string, parent = root) => {
    mkdirSync(dirname(join(parent, path)), { recursive: true });
    writeFileSync(join(parent, path), parent === root ? "local" : "remote");
  };
  const engines = new Engines({ origins: [], settings, environment: {}, envFile: join(root, "keys/base.env") });
  engines.addWindow("a", { flags: [], envFile: join(root, "keys/a.env"), environment: {} });
  engines.addWindow("b", { flags: [], envFile: join(alias, "keys/b.env"),
    environment: { HARNESS_AUTH_DIR: join(root, "profile"), HARNESS_SESSION_LOG_DIR: "history", OTHER_API_KEY: "not-for-a" } });
  const temp = () => mkdtempSync(join(dir, "tmp-"));
  return { root, settings, engines, write, temp };
}

test("le déplacement protège toutes les fenêtres et les moteurs sans joindre leurs variables à l’environnement", async t => {
  const { root, settings, engines, write, temp } = fixture(t);
  // Un moteur rejoint depuis une autre fenêtre et un moteur dont la fenêtre est déjà fermée.
  const running = new Map(["one", "two"].map(sessionId => [sessionId, {
    sessionId, folder: root, process: { exitCode: null, signalCode: null },
    context: { envFile: join(root, `keys/${sessionId}.env`), environment: {} }, sessionsRoot: join(root, `sessions-${sessionId}`),
  }]));
  Object.defineProperty(engines, "engines", { value: running });
  const paths = ["keys/a.env", "keys/b.env", "keys/base.env", "keys/one.env", "keys/two.env", "profile/auth.json", "sessions-two/state.bin", "neighbor/history/state.bin"];
  for (const path of [...paths, "keys/example.env"]) write(path);
  const { environment } = await engines.locate("one", "a");
  assert.deepEqual(environment, { HARNESS_AUTH_DIR: settings, OCTAVE_ENV_FILE: join(root, "keys/one.env") });
  checkDestination(join(temp(), "other-project"), "", { environment });
  running.clear(); // Le déplacement ferme le moteur avant l’inventaire définitif.
  const project = await readProject(root, temp(), { environment });
  assert.deepEqual(project.files, ["keys/", "keys/example.env", "neighbor/"]);
  assert.deepEqual(project.left, []);
  assert.deepEqual(include(project, root, "keys").files, project.files);
  for (const path of paths) assert.throws(() => include(project, root, path), /cannot be added/);

  const base = temp(), incoming = temp();
  await snapshot(root, base, project);
  engines.removeWindow("b");
  engines.addWindow("new", { flags: [], envFile: join(root, "keys/new.env"), environment: {} });
  for (const path of [...paths, "keys/new.env", "public"]) write(path, incoming);
  write("keys/example.env", incoming);
  const review = await reconcile(root, base, incoming, [], { environment: engines.environment("a") });
  assert.deepEqual(review.changes, ["keys/example.env", "public"]);
  await review.apply(false);
  for (const path of paths) assert.equal(readFileSync(join(root, path), "utf8"), "local");
});

test("une racine de journaux relative protège les autres sous-dossiers du dépôt", async t => {
  const { root, write, temp } = fixture(t), environment = { HARNESS_SESSION_LOG_DIR: "logs" };
  const { privatePath } = exclusions(root, join(root, "a"), { environment });
  assert.ok(privatePath("b/logs/thread/resume/state.bin"));
  assert.ok(!privatePath("b/catalogs/thread/resume/state.bin"));
  write("b/logs/thread/resume/state.bin");
  const project = await readProject(root, temp(), { environment });
  assert.deepEqual(project.files, ["b/"]);
  assert.ok(exclusions(root, root, {}, project.privatePaths).privatePath("b/logs/next"));
});

test("depuis un sous-dossier Git, les journaux voisins restent privés et le paquet refuse les chemins privés suivis", async t => {
  const { root, engines, write, temp } = fixture(t), cwd = join(root, "a");
  await git(root, ["init", "-q"]);
  const logs = "b/logs/thread/resume/state.bin";
  for (const path of ["a/public", "keys/b.env", logs]) write(path);
  const environment = engines.environment("a");
  environment.HARNESS_SESSION_LOG_DIR = "logs";
  const inventory = () => readProject(cwd, temp(), { environment });
  const project = await inventory();
  assert.deepEqual(project.files, ["a/public"]);
  assert.deepEqual(include(project, root, "b").files, ["a/public", "b/"]);
  const base = temp(), incoming = temp();
  await snapshot(root, base, project);
  write(logs, incoming);
  write("a/public", incoming);
  assert.deepEqual((await reconcile(root, base, incoming)).changes, ["a/public"]);
  for (const path of [logs, "keys/b.env"]) {
    await git(root, ["add", "-f", path]);
    await assert.rejects(inventory(), /Git includes a private/);
    await git(root, ["rm", "--cached", "-q", path]);
  }
});

test("la fermeture antérieure de la fenêtre ne rend pas ses clés publiques", async t => {
  const { root, engines, write, temp } = fixture(t);
  write("keys/b.env");
  engines.removeWindow("b");
  const project = await readProject(root, temp(), { environment: engines.environment("a") });
  assert.ok(!project.files.includes("keys/b.env"));
  assert.throws(() => include(project, root, "keys/b.env"), /cannot be added/);
});

test("une racine de journaux relative déclarée pendant la revue annule le retour", async t => {
  const { root, engines, write, temp } = fixture(t);
  const environment = engines.environment("a"), base = temp(), incoming = temp();
  write("b/new-logs/unit");
  await snapshot(root, base, await readProject(root, temp(), { environment }));
  const review = await reconcile(root, base, incoming, [], { environment });
  assert.ok(review.changes.includes("b/new-logs/unit"));
  engines.addWindow("later", { flags: [], envFile: join(root, "keys/a.env"), environment: { HARNESS_SESSION_LOG_DIR: "new-logs" } });
  await assert.rejects(review.apply(false), /changed after review/);
  assert.equal(readFileSync(join(root, "b/new-logs/unit"), "utf8"), "local");
});
