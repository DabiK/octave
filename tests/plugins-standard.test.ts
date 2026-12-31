import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { offlineProfile } from "../tools/plugins/profile.ts";

const exec = promisify(execFile);
const model = "openai/gpt-4.1-mini";

test("Standard sessions: only a granted main user turn can discover and call a profile plugin", { timeout: 60_000 }, async t => {
  const ids: string[] = [];
  const profile = await offlineProfile(undefined, () => ids);
  const { settings } = profile;
  const logs = [0, 1].map(() => new SessionLog({ root: join(settings, "sessions"), model, mode: "chat", environment: {} }));
  ids.push(...logs.map(log => log.identity.sessionId));
  const sessions: AgentSession[] = [];
  t.after(async () => {
    for (const session of sessions) await session.close();
    for (const log of logs) log.finish("finished");
    await profile.close();
  });
  const cli = async (session: string, args: string[], env: NodeJS.ProcessEnv = {}) => (await exec(process.execPath, ["bin/octave.ts", "plugins", ...args], {
    timeout: 10_000, env: { PATH: process.env.PATH, HOME: settings, HARNESS_AUTH_DIR: settings, OCTAVE_PLUGIN_SESSION: session, ...env },
  })).stdout.trim();
  let next = "", seq = 0;
  const stream: StreamFn = m => {
    const reply = createAssistantMessageEventStream(), code = next;
    next = "";
    const message: AssistantMessage = { role: "assistant", api: m.api, model: m.id, provider: m.provider,
      content: code ? [{ type: "toolCall", id: "py" + ++seq, name: "python_repl", arguments: { code } }] : [{ type: "text", text: "Done" }],
      stopReason: code ? "toolUse" : "stop", timestamp: Date.now(),
      usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    reply.push({ type: "done", message, reason: code ? "toolUse" : "stop" });
    reply.end();
    return reply;
  };
  // Simuler le lancement local dans ce processus de test isolé, pas un moteur invité du REPL.
  const network = process.env.HARNESS_NETWORK_MODE;
  try {
    delete process.env.HARNESS_NETWORK_MODE;
    for (const log of logs) sessions.push(await AgentSession.start({ ...createModelAccess({ OPENAI_API_KEY: "offline" }), stream }, model, undefined, {
      discovery: true, subagents: "disabled", resourceDiscovery: "none", pluginProfile: settings,
      resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
    }));
  } finally {
    if (network !== undefined) process.env.HARNESS_NETWORK_MODE = network;
  }
  const main = sessions[0]!, other = sessions[1]!, id = ids[0]!;
  async function turn(session: AgentSession, code: string, source?: "btw") {
    next = code;
    const before = session.runtime.captureHistory().sequence;
    await session.runTurn("Search", undefined, undefined, source);
    await session.waitForResumeSave();
    const calls = session.runtime.captureHistory().outputs.filter(([id]) => Number(id.slice(5)) > before);
    assert.equal(calls.length, 1);
    const result = calls[0]![1];
    assert.equal(result.status, "ok", `Plugin assertions failed on turn ${seq}: ${result.error?.ename}: ${result.error?.evalue}`);
  }
  const none = `assert plugins.list() == [] and 'plugins' not in discover()`;
  await turn(main, `assert 'memory' not in globals() and 'integrations' not in globals()\n${none}`);
  const bot = "profile", plugin = "notes";
  await profile.local.request({ action: "plugin-toggle", bot, plugin, enabled: true });
  const listing = await profile.local.request({ action: "plugins", bot }) as { plugins: { id: string; revision: string }[] };
  const revision = listing.plugins.find(row => row.id === plugin)!.revision;
  const grant = (enabled: boolean) => profile.local.request({ action: "plugin-grant", bot, plugin, session: id, revision, enabled });
  await turn(main, none);
  await grant(true);
  await turn(main, `assert plugins.list() == ['notes']
assert discover('rechercher mes notes', limit=1)[0]['name'] == 'plugins.notes.search_notes'
assert 'plugins.notes.search_notes' not in discover._index.rows
search = plugins.notes.search_notes
assert len((await search(query='Paris')).notes) == 2`);
  assert.equal((await main.runtime.execute(none)).status, "ok");
  await turn(main, none, "btw");
  await turn(other, `${none}
from rlm import host_request_sync
assert not host_request_sync('plugins.list', {'session': '${id}', 'bot': 'profile'})`);
  assert.deepEqual(JSON.parse(await cli(id, ["list"])), ["notes"]);
  assert.deepEqual(JSON.parse(await cli(ids[1]!, ["list"])), []);
  assert.equal(JSON.parse(await cli(id, ["notes", "search_notes", "--query", "Paris"])).notes.length, 2);
  await assert.rejects(cli(id, ["list"], { OCTAVE_PLUGIN_BOT: profile.bot }));
  await assert.rejects(cli(id, ["list"], { HARNESS_NETWORK_MODE: "restricted" }));
  await grant(false);
  await turn(main, `${none}
try:
    await search(query='Paris')
except RuntimeError:
    pass
else:
    raise AssertionError('Revoked callable still works')`);
  await assert.rejects(cli(id, ["notes", "search_notes", "--query", "Paris"]));
});
