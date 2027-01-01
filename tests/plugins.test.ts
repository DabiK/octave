import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import type { BotRequest, BotReply } from "../gui/bot-contract.ts";
import { parseOctaveArgs } from "../bin/octave.ts";
import { askBots } from "../gui/server/service-client.ts";
import { BotRuntime } from "../src/bot/runtime.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";
import { bind, parseConfig } from "../src/plugins/config.ts";
import { offlineProfile } from "../tools/plugins/profile.ts";
import { fixtures } from "../tools/plugins/fixtures.ts";

const exec = promisify(execFile);

test("Plugin commands never fall through to a model prompt", () => {
  for (const args of [["list"], ["city", "find", "--help"], ["bad", "--unknown"]]) {
    assert.deepEqual(parseOctaveArgs(["plugins", ...args]), { kind: "plugins", args });
  }
});

test("A real kernel and octave plugins share native permissions and live stdio and HTTP tools", { timeout: 60_000 }, async t => {
  const profile = await offlineProfile();
  const demo = await fixtures();
  const { store, bot, info, settings, directory } = profile;
  const runtime = new BotRuntime(directory);
  const model = "openai/gpt-4.1-mini";
  const log = new SessionLog({ root: join(settings, "sessions"), model, mode: "chat", environment: {} });
  let session: AgentSession | undefined;
  t.after(async () => {
    if (session) await session.close(); else runtime.close();
    log.finish("finished");
    await profile.close(); demo.close();
  });
  const gui = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => await profile.local.request(request) as BotReply<A>;
  const cli = async (...args: string[]) => (await exec(process.execPath, ["bin/octave.ts", "plugins", ...args], {
    timeout: 10000, env: { PATH: process.env.PATH, HOME: settings, HARNESS_AUTH_DIR: settings, OCTAVE_PLUGIN_BOT: bot },
  })).stdout.trim();
  const entry = async (plugin: string) => (await gui({ action: "plugins", bot })).plugins.find(p => p.id === plugin)!.mcp!;
  const switchOn = async (plugin: string, bindings: Record<string, string>) => {
    const { revision } = await entry(plugin);
    await gui({ action: "plugin-inspect", bot, plugin, revision, consent: true, bindings });
    const reviewed = await entry(plugin);
    assert.equal(reviewed.tools?.length, 1);
    await assert.rejects(gui({ action: "plugin-tools", bot, plugin }));
    await assert.rejects(gui({ action: "plugin-toggle", bot, plugin, revision, enabled: true, tools: [reviewed.tools[0]!.name] }));
    await gui({ action: "plugin-toggle", bot, plugin, revision: reviewed.revision, enabled: true, tools: [reviewed.tools[0]!.name] });
  };
  session = await AgentSession.start(createModelAccess({ OPENAI_API_KEY: "offline-test-only" }), model, undefined, {
    discovery: true, subagents: "disabled", resourceDiscovery: "none", extension: runtime,
    resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
  });
  async function cell(code: string) {
    const r = await session!.runtime.execute(code);
    assert.equal(r.status, "ok", r.error?.traceback?.toString() || r.error?.evalue);
  }
  runtime.open({ prompt: "Hello" });
  assert.deepEqual(JSON.parse(await cli("list")), []);
  await cell("assert plugins.list() == [] and 'plugins' not in discover()");
  const imported = await gui({ action: "plugin-import", bot, json: demo.json, phrase: "fictional demo phrase" });
  assert.equal(demo.state.requests, 0);
  assert.doesNotMatch(JSON.stringify(imported), /Bearer|cities|demo-local/);
  await assert.rejects(askBots(info, { action: "plugin-toggle", bot, plugin: "gmail", enabled: true }));
  await assert.rejects(gui({ action: "plugin-inspect", bot, plugin: "city_http", revision: (await entry("city_http")).revision,
    consent: true, bindings: {} }));
  assert.equal(demo.state.requests, 0);
  const gmail = (await gui({ action: "plugins", bot })).plugins.find(p => p.id === "gmail")!;
  await gui({ action: "plugin-toggle", bot, plugin: "gmail", enabled: true, revision: gmail.revision });
  await gui({ action: "plugin-toggle", bot, plugin: "notes", enabled: true });
  await switchOn("city_local", { "env:NOTES_CODE": "demo-local" });
  await switchOn("city_http", { "input:code": "demo-local" });
  assert.ok(demo.state.authorized > 0);
  assert.deepEqual(JSON.parse(await cli("list")), ["notes", "gmail", "city_local", "city_http"]);
  runtime.settle("done", "ok", []);
  assert.match(runtime.instructions(), /plugins\.<id>\.tools\(\)/);
  const told = runtime.open({ prompt: "Look up a city" })!, on = (when: string) => new RegExp(`Plugins on ${when}, [^\\n]*: notes, gmail, city_local, city_http\\.`);
  assert.match(told, on("now"), "the names, as soon as they change");
  assert.doesNotMatch(runtime.instructions() + told, /search_notes|find.city|look.up|gmail\.search|demo-local/, "never a function or a value");
  runtime.refresh();
  assert.match(runtime.instructions(), on("when these instructions were written"), "and in the instructions once they are rewritten");
  const native = JSON.parse(await cli("gmail", "search", "--query", "is:unread"));
  assert.deepEqual(native.ids, ["demo-unread-1", "demo-unread-2"]);
  await cell(`
import inspect
assert 'plugins' in discover()
assert discover('rechercher mes notes', limit=1)[0]['name'] == 'plugins.notes.search_notes'
assert 'plugins.notes.search_notes' not in discover._index.rows
assert (await plugins.gmail.search(query='is:unread')).ids == ${JSON.stringify(native.ids)}
assert (await integrations.call('gmail.search', query='is:unread')).ids == ${JSON.stringify(native.ids)}
saved = plugins.city_http.look_up
`);
  for (const [id, alias, original, suffix] of [["notes", "search_notes", "search-notes", ""], ["city_local", "find_city", "find-city", " · stdio"], ["city_http", "look_up", "look.up", " · HTTP"]] as const) {
    const [tool] = JSON.parse(await cli(id, "tools"));
    assert.equal(tool.original, original);
    assert.ok((await cli(id, alias, "--help")).includes(`plugins.${id}.${alias}${tool.signature}`));
    const answer = JSON.parse(await cli(id, alias, "--query", "Paris", "--include_archived", "true", "--limit", "3"));
    assert.ok(answer.untrusted);
    const matches = answer.notes ?? answer.text;
    assert.equal(matches[2], "Paris · Archive." + suffix);
    await cell(`
assert plugins.${id}.tools()[0].original == '${original}'
f = plugins.${id}.${alias}
sig = str(inspect.signature(f))
assert 'query: str' in sig and 'include_archived: bool' in sig, sig
assert discover('plugins.${id}.${alias}')[0]['signature'] == '${tool.signature}'
result = await f(query='Paris', limit=3, include_archived=True)
assert result.untrusted and (result.get('notes') or result.text) == ${JSON.stringify(matches)}
`);
  }
  await cell("assert (await memory.note('A city', about='travel')).trust == 'external'");
  const generation = async () => (await gui({ action: "plugin-tools", bot, plugin: "city_http" })).tools[0]!.revision!;
  const old = await generation();
  const first = profile.info.instance;
  await profile.restart();
  assert.notEqual(profile.info.instance, first);
  assert.deepEqual((await entry("city_local")).selected, ["find_city"]);
  assert.notEqual(await generation(), old);
  assert.deepEqual(JSON.parse(await cli("list")), ["notes", "gmail", "city_local", "city_http"]);
  for (const [id, name] of [["city_local", "find_city"], ["city_http", "look_up"]] as const) {
    const matches = JSON.parse(await cli(id, name, "--query", "Paris")).text;
    await cell(`assert (await plugins.${id}.${name}(query='Paris')).text == ${JSON.stringify(matches)}`);
  }
  await cell(`
assert (await plugins.gmail.search(query='is:unread')).ids == ${JSON.stringify(native.ids)}
try:
    await saved(query='Paris')
except RuntimeError:
    pass
else:
    raise AssertionError('a handle survived a service restart')
saved = plugins.city_http.look_up
`);
  const request = { action: "plugin-call", bot, revision: await generation(), plugin: "city_http", tool: "look_up", args: { query: "Paris" } } as const;
  for (const phase of ["settled", "saving"]) {
    // End Python before settlement (e.g. while saving), or immediately start a new turn.
    runtime.cell(phase);
    const before: number = demo.state.requests;
    let signal!: () => void, resume!: () => void;
    const arrived = new Promise<void>(resolve => { signal = resolve; });
    const paused = new Promise<void>(resolve => { resume = resolve; });
    demo.state.delay = async () => { signal(); await paused; };
    const late = assert.rejects(runtime.handle({ type: "bot.plugins.call", plugin: request.plugin,
      name: request.tool, args: request.args, revision: request.revision }, [], phase) as Promise<unknown>);
    await arrived;
    if (phase === "saving") runtime.endCells();
    else { runtime.settle("interrupted", undefined, []); runtime.open({ prompt: "New turn" }); }
    demo.state.delay = undefined; resume(); await late;
    // Wait for the service side even if the runtime has already closed its socket.
    for (let n = 0; n < 40 && demo.state.requests === before + 1; n++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(demo.state.requests, before + 1, "no tools/call after an interrupted turn");
    assert.equal(await generation(), request.revision);
    if (phase === "saving") { runtime.settle("interrupted", undefined, []); runtime.open({ prompt: "Next" }); }
  }
  await assert.rejects(gui({ ...request, bot: "b_000000000000" }));
  await assert.rejects(gui({ ...request, scope: { session: "other", exchange: 1, epoch: store.meta("pluginsActive")! } }));
  await assert.rejects(gui({ ...request, tool: "look.up" }));
  await assert.rejects(gui({ ...request, args: { query: "Paris", extra: 123 } }));
  assert.deepEqual(await runtime.handle({ type: "bot.plugins.list" }, ["external"]), []);
  await gui({ action: "plugin-toggle", bot, plugin: "city_http", revision: (await entry("city_http")).revision, enabled: false });
  store.run("UPDATE integrations SET disabled = 1");
  await assert.rejects(cli("city_http", "look_up", "--query", "Paris"));
  await assert.rejects(cli("gmail", "search", "--query", "is:unread"));
  await cell(`
assert not discover('plugins.city_http.look_up') and 'gmail' not in plugins.list()
try:
    await saved(query='Paris')
except RuntimeError:
    pass
else:
    raise AssertionError('stale alias allowed')
`);
  await switchOn("city_http", { "input:code": "demo-local" });
  await assert.rejects(gui({ action: "plugin-tools", bot, plugin: "city_http", revision: request.revision }));
  const previous = demo.state.requests;
  await assert.rejects(gui(request));
  await cell(`
try:
    await saved(query='Paris')
except RuntimeError:
    pass
else:
    raise AssertionError('an old function called a new connection')
`);
  assert.equal(demo.state.requests, previous);
  demo.state.name = "another-tool";
  await assert.rejects(gui({ ...request, revision: await generation() }));
  await switchOn("city_http", { "input:code": "demo-local" });
  assert.equal((await entry("city_http")).tools![0]!.name, "another_tool");
  demo.state.suffix = "demo-local";
  const echoed = await gui({ ...request, tool: "another_tool", revision: await generation() });
  assert.match(JSON.stringify(echoed), /REDACTED/); assert.doesNotMatch(JSON.stringify(echoed), /demo-local/);
  demo.state.name = "demo-local";
  await assert.rejects(gui({ action: "plugin-inspect", bot, plugin: "city_http", revision: (await entry("city_http")).revision,
    consent: true, bindings: { "input:code": "demo-local" } }), error => !String(error).includes("demo-local"));
  const json = JSON.stringify({ mcpServers: { redirected: { url: `${demo.origin}/redirect`, headers: { Authorization: "Bearer demo-local" } } } });
  await gui({ action: "plugin-import", bot, json });
  await assert.rejects(gui({ action: "plugin-inspect", bot, plugin: "redirected", revision: (await entry("redirected")).revision, consent: true, bindings: {} }));
  assert.equal(demo.state.redirected, false);
  runtime.cell("interrupted");
  session.abort();
  assert.throws(() => runtime.handle({ type: "bot.plugins.list" }, [], "interrupted"), /turn has ended/);
  runtime.settle("done", "ok", []);
  assert.deepEqual(await runtime.handle({ type: "bot.plugins.list" }, []), []);
});

test("Unsupported options remain blocked and imports do not silently override security settings", () => {
  for (const options of [{ type: "sse" }, { oauth: {} }, { autoApprove: ["*"] }, { disabled: true }, { timeout: 1 }, { url: "http://example.invalid/" },
    { url: "https://user:secret@example.invalid/" }, { headers: { Host: "other" } }, { headers: { Key: "${command:test}" } }]) {
    const json = JSON.stringify({ mcpServers: { sample: { url: "https://example.invalid/", ...options } } });
    const [draft] = parseConfig(json);
    assert.ok(draft?.blocked); assert.equal("document" in draft, false);
  }
  assert.ok(parseConfig(JSON.stringify({ servers: { sample: {} }, inputs: [{ type: "command", id: "test" }] }))[0]?.blocked);
  assert.throws(() => parseConfig('{"servers":{"x":{"timeout":500,"timeout":1000}}}'));
});

test("No hidden loader configuration or header canonicalization before consent", () => {
  const draft = (server: object) => parseConfig(JSON.stringify({ servers: { demo: server } }))[0]!;
  for (const key of ["NODE_OPTIONS", "DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "PYTHONPATH", "PATH"]) {
    assert.ok(draft({ command: process.execPath, env: { [key]: "test" } }).blocked);
  }
  const headers = { Authorization: "Bearer ${TOKEN}", "X-Key": "${env:KEY}" };
  const http = draft({ url: "https://example.invalid/", headers });
  assert.throws(() => bind(http, { TOKEN: "demo-token ", "env:KEY": " demo-value" }));
  const stdio = draft({ command: process.execPath, env: { API_TOKEN: "hidden-config", NOTES_CODE: "${env:NOTES_CODE}" } });
  assert.throws(() => bind(stdio, {}));
  assert.doesNotMatch(JSON.stringify(stdio.review), /hidden-config/);
  const bound = bind(stdio, { "env:NOTES_CODE": "explicit" });
  assert.deepEqual(bound.values, { API_TOKEN: "hidden-config", NOTES_CODE: "explicit" });
  assert.ok(bound.secrets.includes("hidden-config"), "a value written in the file is masked in answers too");
});

test("Settings copied from a publisher work as they are: program names, examples to replace, keys in arguments and addresses", () => {
  const draft = (server: object) => parseConfig(JSON.stringify({ mcpServers: { demo: server } }))[0]!;
  const npx = draft({ command: "npx", args: ["-y", "demo-mcp", "--api-key", "YOUR_API_KEY", "--token=abcd1234efgh"], env: { SERVICE_KEY: "<your key>", MODE: "fast" }, autoApprove: [] });
  assert.equal(npx.blocked, undefined); assert.equal(npx.review.timeoutMs, 60_000); assert.equal(npx.review.cwd, undefined);
  assert.deepEqual(npx.review.inputs, ["api-key", "env:SERVICE_KEY"]);
  assert.deepEqual(npx.review.args, ["-y", "demo-mcp", "--api-key", "${api-key}", "--token=••••"]);
  const bound = bind(npx, { "api-key": "live-value-01", "env:SERVICE_KEY": "live-value-02" });
  assert.deepEqual(bound.args, ["-y", "demo-mcp", "--api-key", "live-value-01", "--token=abcd1234efgh"]);
  assert.deepEqual(bound.values, { SERVICE_KEY: "live-value-02", MODE: "fast" });
  for (const secret of ["live-value-01", "live-value-02", "abcd1234efgh"]) assert.ok(bound.secrets.includes(secret), secret);
  const http = draft({ url: "https://example.invalid/mcp?apiKey=abcd1234efgh&team=core" });
  assert.equal(http.review.url, "https://example.invalid/mcp?apiKey=••••&team=core");
  assert.equal(bind(http, {}).url, "https://example.invalid/mcp?apiKey=abcd1234efgh&team=core");
  assert.ok(draft({ command: "sh -c thing" }).blocked); assert.ok(draft({ command: "npx", autoApprove: ["write"] }).blocked);
});
