import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Servers } from "../gui/server/servers.ts";
import { PROTOCOL } from "../src/move/receive.ts";
import { createServersClient } from "../gui/src/protocol/servers.ts";

test("les serveurs enregistrés ne se connectent pas seuls ; une opération exige le contrôle et l’accord", async t => {
  const home = mkdtempSync(join(tmpdir(), "octave-reglages-")), host = "vps";
  const command = (name: string, script: string) => writeFileSync(join(home, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  command("ssh", `test -z "$TEST_PRIVATE_VALUE" || exit 80
case " $* " in *" -O exit "*) ;; *) for required in ClearAllForwardings=yes ForwardAgent=no ForwardX11=no StrictHostKeyChecking=yes; do case " $* " in *" $required "*) ;; *) exit 81;; esac; done;; esac
touch "$HOME/contact"
while [ "$#" -gt 0 ]; do case "$1" in -M|-O) exit 0;; -S|-o) shift 2;; -T) shift;; vps) exec sh -c "$2";; *) exit 1;; esac; done`);
  command("id", `case "$1" in -u) echo 1001;; *) echo octave;; esac`);
  command("uname", "echo Linux");
  command("octave", `case "$*" in
    --help) printf 'octave service\\noctave move\\noctave update\\n';;
    service) echo 'Octave is not running in the background.';;
    'service restart') touch "$HOME/restarted";;
    'move --receive hello') cat >/dev/null; echo 'octave-move:{"ok":{"protocol":${PROTOCOL},"model":false}}';;
    *) exit 1;; esac`);
  writeFileSync(join(home, "serveurs.json"), JSON.stringify([{ host, ready: true, checkedAt: new Date().toISOString() }]));
  const servers = new Servers({ settings: home, service: home, home, open: () => false, locate: async () => { throw new Error(); },
    model: () => "test/model", environment: () => ({ HOME: home, TEST_PRIVATE_VALUE: "dummy", PATH: `${home}:/usr/bin:/bin` }) });
  t.after(async () => { await servers.close(); rmSync(home, { recursive: true, force: true }); });
  const client = createServersClient(async (_path, request) => servers.request(request as Parameters<Servers["request"]>[0]));
  const enable = { action: "autoconnect", host, enabled: true, confirmed: true } as const;
  const restart = { action: "setup", host, operation: "restart", confirmed: true } as const;
  assert.equal((await client({ action: "state" })).servers[0]!.enabled, undefined);
  await assert.rejects(client(enable), /Check/);
  await assert.rejects(client(restart), /Check/);
  assert.equal(existsSync(join(home, "contact")), false);
  assert.equal((await client({ action: "check", host })).check.ready, true);
  await assert.rejects(client({ ...enable, confirmed: undefined }), /confirm/);
  await assert.rejects(client({ ...restart, confirmed: false } as never), /Confirm/);
  await assert.rejects(client({ ...restart, operation: "install" }), /available operation/);
  assert.equal(existsSync(join(home, "restarted")), false);
  assert.equal((await client(enable)).servers[0]!.enabled, true);
  assert.equal((await client(restart)).check.ready, true);
  assert.equal(existsSync(join(home, "restarted")), true);
  await client({ action: "check", host });
  assert.equal((await client({ action: "state" })).servers[0]!.enabled, true);
  assert.equal((await client({ ...enable, enabled: false })).servers[0]!.enabled, false);
  assert.deepEqual((await client({ action: "forget", host })).servers, []);
  await assert.rejects(client(enable), /Check/);
});
