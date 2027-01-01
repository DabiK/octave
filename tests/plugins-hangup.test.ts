// La vraie commande dans un vrai pseudo-terminal, puis la fenêtre se ferme.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { desk } from "../tools/plugins/desk.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";

// Répond oui à la question, lit tout ce qui s'affiche, puis ferme le terminal quand on le lui demande.
const window = `import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[1], sys.argv[1:])
seen, answered = b"", False
while True:
    ready = select.select([fd, sys.stdin], [], [])[0]
    if sys.stdin in ready: break
    seen += os.read(fd, 65536)
    if not answered and b"[y/N]" in seen:
        answered = True
        os.write(fd, b"y\\r")
os.close(fd)
print(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), flush=True)`;

test("Closing the terminal window while a plugin is being added leaves nothing behind", { skip: process.platform === "win32", timeout: 30_000 }, async t => {
  const demo = await vendor(), page = await desk(t);
  t.after(demo.close);
  demo.state.silent = true;
  const { HARNESS_NETWORK_MODE: _, ...environment } = process.env;
  const shell = spawn("python3", ["-c", window, process.execPath, "--no-warnings", "bin/octave.ts", "plugins", "add", demo.url], { env: { ...environment, HARNESS_AUTH_DIR: page.profile.settings }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => shell.kill("SIGKILL"));
  for (let n = 0; n < 1000 && !demo.state.requests; n++) await new Promise(next => setTimeout(next, 10));
  assert.equal(demo.state.requests, 1); assert.equal((await page.library()).plugins.filter(plugin => plugin.mcp).length, 1, "being added");
  shell.stdin.write("close\n");
  const [code] = await new Promise<string[]>(done => shell.stdout.once("data", chunk => done([String(chunk).trim()])));
  assert.equal(code, "130");
  assert.deepEqual((await page.library()).plugins.filter(plugin => plugin.mcp).map(plugin => plugin.id), []);
});
