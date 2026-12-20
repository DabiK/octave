import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentRunError } from "../src/agent-run.ts";
import { discoveryEnabled } from "../src/discovery-config.ts";
import type { EngineControl } from "../src/engine/control.ts";
import { updateDiscovery } from "../src/engine/discovery-setup.ts";
import { EngineHub } from "../src/engine/hub.ts";
import { parseCommand, type EngineMessage } from "../src/engine/protocol.ts";
import { SessionLog } from "../src/session-log.ts";

test("Discover commands accept only an explicit boolean and no client-provided installation parameters", () => {
  const command = { type: "set_discovery", id: "opt", enabled: true };
  assert.deepEqual(parseCommand(JSON.stringify(command)), command);
  for (const enabled of [undefined, null, "true", 1, {}]) {
    assert.deepEqual(parseCommand(JSON.stringify({ ...command, enabled })),
      { type: "ack", id: "opt", ok: false, reason: "Unknown or invalid command." });
  }
  assert.deepEqual(parseCommand(JSON.stringify({ ...command, script: "other.py", args: ["--build"] })),
    { type: "ack", id: "opt", ok: false, reason: "Unknown or invalid command." });
});

test("Discover setup runs only the installation's Python and cannot leak credentials or subprocess errors", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave-discovery-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".venv", "bin"), { recursive: true });
  const python = join(root, ".venv", "bin", "python");
  // A stub instead of Python and Ollama. No model, local service or network is involved.
  writeFileSync(python, `#!/bin/sh
set -eu
test -z "\${DISCOVERY_SECRET_TEST:-}" && test -z "\${PYTHONPATH:-}" || exit 1
test "$1" = -B && test "$2" = "$PWD/tools/discovery/setup.py" || exit 2
mkdir -p .harness-state/discovery
if [ "$#" = 2 ]; then
  echo '{"version":1,"enabled":true}' > .harness-state/discovery/enabled.json
elif [ "$#" = 3 ] && [ "$3" = --disable ]; then
  rm .harness-state/discovery/enabled.json
else
  exit 3
fi
`, { mode: 0o700 });
  const previous = process.env.DISCOVERY_SECRET_TEST;
  process.env.DISCOVERY_SECRET_TEST = "sensitive";
  t.after(() => { if (previous === undefined) delete process.env.DISCOVERY_SECRET_TEST; else process.env.DISCOVERY_SECRET_TEST = previous; });
  const signal = new AbortController().signal;
  assert.equal(discoveryEnabled(root), false);
  await updateDiscovery(true, signal, root);
  assert.equal(discoveryEnabled(root), true);
  await updateDiscovery(false, signal, root);
  assert.equal(discoveryEnabled(root), false);
  writeFileSync(python, "#!/bin/sh\necho sensitive >&2\nexit 1\n");
  await assert.rejects(updateDiscovery(true, signal, root), error =>
    error instanceof AgentRunError && error.message.includes("Ollama") && !error.message.includes("sensitive"));
  assert.equal(discoveryEnabled(root), false);
});

test("Discover settings are explicit, serialized and published to all attached clients", { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-discovery-engine-"));
  const log = new SessionLog({ root, mode: "chat", model: "openai/test", environment: {} });
  const hub = new EngineHub({ closed: false, interrupt() {}, async runTurn() { return ""; } }, log);
  t.after(() => { hub.close("test"); log.finish("finished"); rmSync(root, { recursive: true, force: true }); });
  let enabled = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: boolean[] = [];
  const control: EngineControl = {
    async settings() {
      return { model: "openai/test", effort: "low", effectiveEffort: "low", efforts: ["low"],
        available: true, providers: [], models: [], defaults: {}, storage: "~", discovery: { enabled } };
    },
    async setDiscovery(value) { calls.push(value); await gate; enabled = value; },
    async configure() {}, async setDefault() {}, async setKey() {}, async login() {}, async logout() {},
  };
  hub.bindControl(control);
  const attach = () => {
    const frames: EngineMessage[] = [];
    const peer = { send(json: string) { frames.push(JSON.parse(json)); }, close() {}, buffered() { return 0; } };
    hub.attach(peer);
    return { frames, change(id: string, value: boolean) {
      hub.handle(peer, JSON.stringify({ type: "set_discovery", id, enabled: value }));
    } };
  };
  const first = attach(), second = attach();
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  await tick();
  assert.deepEqual(calls, []);
  first.change("enable", true);
  second.change("conflict", false);
  assert.ok(second.frames.some(frame => frame.type === "ack" && frame.id === "conflict" && !frame.ok));
  release();
  await tick();
  assert.deepEqual(calls, [true]);
  for (const { frames } of [first, second]) {
    assert.ok(frames.some(frame => frame.type === "settings" && frame.settings.discovery?.enabled));
  }
  assert.ok(first.frames.some(frame => frame.type === "ack" && frame.id === "enable" && frame.ok));
  second.change("disable", false);
  await tick();
  assert.deepEqual(calls, [true, false]);
  assert.equal(first.frames.filter(frame => frame.type === "settings").at(-1)?.settings.discovery?.enabled, false);
});
