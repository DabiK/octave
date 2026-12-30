import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "octave découverte-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // A real venv launcher (a junction on Windows), but no model, local service or network.
  symlinkSync(resolve(".venv"), join(root, ".venv"), process.platform === "win32" ? "junction" : "dir");
  mkdirSync(join(root, "tools", "discovery"), { recursive: true });
  const setup = join(root, "tools", "discovery", "setup.py");
  writeFileSync(setup, `import os, sys
from pathlib import Path
assert not os.getenv("DISCOVERY_SECRET_TEST") and not os.getenv("PYTHONPATH")
assert sys.flags.dont_write_bytecode and sys.flags.utf8_mode
assert Path(__file__) == Path.cwd() / "tools" / "discovery" / "setup.py"
marker = Path(".harness-state/discovery/enabled.json")
marker.parent.mkdir(parents=True, exist_ok=True)
if sys.argv[1:] == []:
    marker.write_text('{"version":1,"enabled":true}')
elif sys.argv[1:] == ["--disable"]:
    marker.unlink()
else:
    sys.exit(3)
`);
  const previous = process.env.DISCOVERY_SECRET_TEST;
  process.env.DISCOVERY_SECRET_TEST = "sensitive";
  t.after(() => { if (previous === undefined) delete process.env.DISCOVERY_SECRET_TEST; else process.env.DISCOVERY_SECRET_TEST = previous; });
  const signal = new AbortController().signal;
  assert.equal(discoveryEnabled(root), false);
  await updateDiscovery(true, signal, root);
  assert.equal(discoveryEnabled(root), true);
  await updateDiscovery(false, signal, root);
  assert.equal(discoveryEnabled(root), false);
  writeFileSync(setup, "raise SystemExit('sensitive')\n");
  await assert.rejects(updateDiscovery(true, signal, root), error =>
    error instanceof AgentRunError && error.message.includes("Ollama") && !error.message.includes("sensitive"));
  assert.equal(discoveryEnabled(root), false);
});

test("Discover settings are explicit, serialized and published to all attached clients", { timeout: 5000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "octave-discovery-engine-"));
  const log = new SessionLog({ root: join(root, "sessions"), mode: "chat", model: "openai/test", environment: {} });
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
