// Les scripts du service s'exécutent dans un compte fictif, sans ssh, installation réelle ni réseau.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { maintenanceResult, maintenanceScript, monitorProbe, monitoring } from "../src/move/maintenance.ts";
import { createServersClient } from "../gui/src/protocol/servers.ts";

function machine(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "octave-maintenance-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin"), logs = join(home, ".harness/service");
  mkdirSync(bin); mkdirSync(logs, { recursive: true });
  const fake = (name: string, script: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  fake("id", "echo 1001"); fake("uname", "echo Linux");
  fake("curl", "exit 2"); fake("git", "exit 2"); fake("apt-get", "exit 2");
  fake("ps", "echo '/home/test/.venv/bin/python -P -s -m rlm.repl'");
  const service = (running = false) => fake("octave", `case "$*" in
    --help) printf 'octave service\\noctave move\\noctave update\\n';;
    service) printf 'Octave runs in the background (pid 843) since today.\\n  Version   previous. Run octave service restart\\n  Sessions  1${running ? ", 1 running a turn" : ""}\\n    35b46bbc  ${running ? "running" : "idle"}  ~/SECRET\\n';;
    *) touch "$HOME/performed"; echo SECRET;;
  esac`);
  service();
  const run = (script: string) => execFileSync("sh", ["-c", script], { encoding: "utf8", cwd: home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
  return { home, fake, run, service, acted: () => existsSync(join(home, "performed")), log: join(logs, "service.log") };
}

test("la supervision ne fait jamais remonter le texte libre du journal ni les chemins", async t => {
  const box = machine(t);
  writeFileSync(box.log, "2026-06-12T12:04:20.000Z started pid=66 node=v24.15.0\n".repeat(80) +
    "2026-06-12T12:04:21.000Z failed: SECRET\n2026-06-12T12:04:22.000Z session SECRET not reopened: SECRET\n");
  const raw = box.run(monitorProbe);
  assert.doesNotMatch(raw, /SECRET/);
  const health = monitoring(raw + "\noctave-health:event=SECRET\n");
  assert.deepEqual(health.sessions, [{ id: "35b46bbc", state: "idle" }]);
  assert.equal(health.service, "running"); assert.equal(health.version, "previous"); assert.equal(health.kernels, 1);
  assert.ok(health.events.length > 0 && health.events.length <= 20);
  assert.match(health.events.join(" "), /failed/); assert.doesNotMatch(JSON.stringify(health), /SECRET/);
  const client = createServersClient(async () => ({ check: { host: "test", ready: true, steps: [], health, operations: ["restart", "rm"] } }));
  const answer = await client({ action: "check", host: "test" });
  assert.deepEqual(answer.check.health, health); assert.deepEqual(answer.check.operations, ["restart"]);
});

test("aucune commande libre, aucun sudo, aucune opération en root ni pendant un tour", t => {
  const box = machine(t);
  for (const operation of ["tools", "install", "restart", "update", "enableBoot", "disableBoot"] as const) {
    const script = maintenanceScript(operation);
    assert.doesNotMatch(script, /sudo|--force|authorized_keys/);
    execFileSync("sh", ["-n", "-c", script]);
  }
  for (const invalid of ["__proto__", "constructor", "restart; touch /tmp/x"]) assert.throws(() => maintenanceScript(invalid as never));
  const run = (op: "restart" | "update" | "enableBoot") => maintenanceResult(box.run(maintenanceScript(op)));
  box.fake("id", "echo 0"); assert.throws(() => run("enableBoot"), /root/); assert.equal(box.acted(), false);
  box.fake("id", "echo 1001"); box.service(true);
  for (const op of ["restart", "update"] as const) assert.throws(() => run(op), /turn/);
  assert.equal(box.acted(), false);
  box.service(); run("restart"); assert.equal(box.acted(), true);
  assert.throws(() => maintenanceResult("SECRET"), /Check/);
});

test("l’installation n’écrase pas un dossier existant et un échec de téléchargement reste réessayable", t => {
  const box = machine(t), checkout = join(box.home, "octave");
  const install = () => maintenanceResult(box.run(maintenanceScript("install")));
  assert.throws(install, /clone/);
  assert.equal(existsSync(checkout), false);
  mkdirSync(checkout);
  assert.throws(install, /already exists/);
  assert.ok(existsSync(checkout));
  rmSync(checkout, { recursive: true });
  box.fake("git", `
[ "$1" = clone ] && [ "$2" = https://github.com/DabiK/octave.git ] || exit 1
mkdir -p "$3/.git" "$3/scripts"
cat >"$3/scripts/install.sh" <<'END'
#!/bin/sh
[ "$*" = '--skip-desktop --skip-chromium --skip-gondolin' ] || exit 1
touch "$HOME/performed"
END
chmod 700 "$3/scripts/install.sh"`);
  install(); assert.ok(box.acted());
  assert.throws(install, /already exists/);
});
