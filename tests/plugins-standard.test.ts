import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { BotRuntime } from "../src/bot/runtime.ts";
import { AgentSession } from "../src/session.ts";
import { withoutResumeNotice } from "../src/resume-notice.ts";
import { SessionLog } from "../src/session-log.ts";
import { desk } from "../tools/plugins/desk.ts";
import { kernel, model } from "../tools/plugins/kernel.ts";
import { offlineProfile } from "../tools/plugins/profile.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";

const exec = promisify(execFile);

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
  const [first, second] = [await kernel(settings, logs[0]!), await kernel(settings, logs[1]!)];
  sessions.push(first.session, second.session);
  const main = first, other = second, id = ids[0]!;
  const none = `assert plugins.list() == [] and 'plugins' not in discover()`;
  await main.turn(`assert 'memory' not in globals() and 'integrations' not in globals()\n${none}`);
  const bot = "profile", plugin = "notes";
  await profile.local.request({ action: "plugin-toggle", bot, plugin, enabled: true });
  const listing = await profile.local.request({ action: "plugins", bot }) as { plugins: { id: string; revision: string }[] };
  const revision = listing.plugins.find(row => row.id === plugin)!.revision;
  const grant = (enabled: boolean) => profile.local.request({ action: "plugin-grant", bot, plugin, session: id, revision, enabled });
  await main.turn(none);
  await grant(true);
  await main.turn(`assert plugins.list() == ['notes']
assert discover('rechercher mes notes', limit=1)[0]['name'] == 'plugins.notes.search_notes'
assert 'plugins.notes.search_notes' not in discover._index.rows
search = plugins.notes.search_notes
assert len((await search(query='Paris')).notes) == 2`);
  assert.equal((await main.session.runtime.execute(none)).status, "ok");
  await main.turn(none, "btw");
  await other.turn(`${none}
from rlm import host_request_sync
assert not host_request_sync('plugins.list', {'session': '${id}', 'bot': 'profile'})`);
  assert.deepEqual(JSON.parse(await cli(id, ["list"])), ["notes"]);
  assert.deepEqual(JSON.parse(await cli(ids[1]!, ["list"])), []);
  assert.equal(JSON.parse(await cli(id, ["notes", "search_notes", "--query", "Paris"])).notes.length, 2);
  await assert.rejects(cli(id, ["list"], { OCTAVE_PLUGIN_BOT: profile.bot }));
  await assert.rejects(cli(id, ["list"], { HARNESS_NETWORK_MODE: "restricted" }));
  await grant(false);
  await main.turn(`${none}
try:
    await search(query='Paris')
except RuntimeError:
    pass
else:
    raise AssertionError('Revoked callable still works')`);
  await assert.rejects(cli(id, ["notes", "search_notes", "--query", "Paris"]));
});

test("A vendor's tools are Python functions in every session: lists, pictures, real errors, and no write left on", { timeout: 60_000 }, async t => {
  const demo = await vendor();
  // Le journal se ferme avant que le profil jetable ne disparaisse.
  const closing: (() => unknown)[] = [demo.close];
  t.after(async () => { for (const close of closing) await close(); });
  const page = await desk(t);
  const log = new SessionLog({ root: join(page.profile.settings, "sessions"), model, mode: "chat", environment: {} });
  page.sessions.push(log.identity.sessionId as typeof page.session);
  const { session, turn, sent } = await kernel(page.profile.settings, log);
  closing.unshift(() => session.close(), () => log.finish("finished"));
  await page.add("vendor", { url: demo.url });
  // La consigne ne bouge pas quand la liste change, le cache du fournisseur reste valable : une note jointe à la demande donne la nouvelle.
  const noted = () => {
    const message = session.agent.state.messages.findLast(item => item.role === "user")!, typed = withoutResumeNotice(message.content as string | { type: "text"; text: string }[]);
    assert.equal(typeof typed === "string" ? typed : typed.map(part => part.text).join(""), "Search", "the person never sees the note");
    return typeof message.content === "string" ? "" : message.content.map(part => part.type === "text" ? part.text : "").join("").replace(/Search$/, "");
  };
  await turn("assert plugins.list() == []");
  assert.equal(noted(), "", "no plugin, nothing to read");
  const prompt = sent[0]![0]!;
  assert.equal(prompt.role, "system");
  assert.match(prompt.text, /None was on when these instructions were written\./);
  // Essayé avec un vrai modèle : une consigne figée qui dit « now » l'emporte sur la note qui la corrige.
  assert.doesNotMatch(prompt.text, /on now/i);
  await page.connect("vendor");
  await turn("assert (await plugins.list()) == ['vendor'] and (await plugins.vendor.tools())[0].name == 'search_docs', 'awaiting a list is harmless'");
  assert.match(noted(), /^\[Host note for this turn: plugins were turned on or off\. Plugins on now: vendor\.\]\n\n$/s);
  await turn(`assert plugins.list() == ['vendor']
names = [tool.name for tool in plugins.vendor.tools()]
assert 'search_docs' in names and 'create_issue' not in names
search = plugins.vendor.search_docs
import inspect
types = {name: p.annotation for name, p in inspect.signature(search).parameters.items()}
assert types['query'] is str and types['tags'] is list and types['limit'] is int, types
assert 'query: What to look for' in search.__doc__
found = await search(query='cache', tags=['edge', 'été'], limit=3)
assert '"tags":["edge","été"]' in found.text[0], found.text`);
  await turn(`import base64
picture = await plugins.vendor.screenshot()
assert base64.b64decode(picture.images[0].data).startswith(b'\\x89PNG') and picture.images[0].type == 'image/png'
try:
    await plugins.vendor.explode()
except RuntimeError as error:
    assert 'Project DEMO not found. Call list_projects first.' in str(error), error
else:
    raise AssertionError('The failure was hidden')
assert (await plugins.vendor.search_docs(query='still here')).text
try:
    plugins.vendor.create_issue
except AttributeError:
    pass
else:
    raise AssertionError('A write was left on')`);
  assert.equal(noted(), "", "said once");
  assert.equal(demo.state.calls.includes("create_issue"), false);
  // La personne choisit la fonction qui modifie, puis redémarre Octave : rien à refaire.
  await page.connect("vendor", { tools: ["search_docs", "create_issue"], session: "all" });
  await page.profile.restart();
  await turn("assert 'Broken' in (await plugins.vendor.create_issue(title='Broken link')).text[0]");
  const { revision } = await page.find("vendor");
  await page.gui({ action: "plugin-toggle", bot: page.bot, plugin: "vendor", revision, enabled: false });
  await turn("assert plugins.list() == []");
  assert.match(noted(), /Plugins on now: none\.\]/);
  assert.deepEqual([...new Set(sent.map(([system]) => system!.text))], [prompt.text]);
});

test("The model starts with the names of the enabled plugins, never their functions, and hears of a change while it works", { timeout: 60_000 }, async t => {
  const demo = await vendor();
  const closing: (() => unknown)[] = [demo.close];
  t.after(async () => { for (const close of closing) await close(); });
  const page = await desk(t);
  const open = async () => {
    const log = new SessionLog({ root: join(page.profile.settings, "sessions"), model, mode: "chat", environment: {} });
    page.sessions.push(log.identity.sessionId as typeof page.session);
    const started = await kernel(page.profile.settings, log);
    closing.unshift(() => started.session.close(), () => log.finish("finished"));
    return started;
  };
  await page.add("vendor", { url: demo.url });
  await page.connect("vendor", { session: "all" });
  const { turn, sent } = await open();
  await turn("assert plugins.list() == ['vendor']");
  const [system, ...rest] = sent[0]!;
  assert.match(system!.text, /On when these instructions were written: vendor\./);
  assert.match(system!.text, /plugins\.<id>\.tools\(\)/, "how to load the rest when it is needed");
  assert.doesNotMatch(JSON.stringify(sent), /search_docs|What to look for/, "no function and no argument until the model asks");
  assert.deepEqual(rest.map(message => message.text), ["Search"], "the prompt already said it");
  // La personne éteint le plugin pendant que l'agent travaille : l'appel suivant le dit, la consigne reste la même.
  const ready = join(page.profile.settings, "ready"), before = sent.length;
  const working = turn(`import asyncio, os
while not os.path.exists(${JSON.stringify(ready)}):
    await asyncio.sleep(0.02)
assert plugins.list() == []`);
  while (sent.length === before) await new Promise(next => setTimeout(next, 10));
  const { revision } = await page.find("vendor");
  await page.gui({ action: "plugin-toggle", bot: page.bot, plugin: "vendor", revision, enabled: false });
  writeFileSync(ready, "");
  await working;
  assert.match(sent.at(-1)!.at(-1)!.text, /\[Plugins changed · Plugins on now: none\.\]/);
  assert.equal(sent.at(-1)![0]!.text, system!.text);
  // Dite en passant pendant le tour, la nouvelle liste est écrite dans la conversation au suivant.
  await turn("assert plugins.list() == []");
  assert.match(sent.at(-1)!.filter(message => message.role === "user").at(-1)!.text, /Plugins on now: none\.\]/);
  assert.equal(sent.at(-1)!.filter(message => /\[Plugins changed/.test(message.text)).length, 0);
});

test("While the agent works, every call tells the plugins of the moment, not those of the request", { timeout: 60_000 }, async t => {
  const demo = await vendor();
  const closing: (() => unknown)[] = [demo.close];
  t.after(async () => { for (const close of closing) await close(); });
  const page = await desk(t), log = new SessionLog({ root: join(page.profile.settings, "sessions"), model, mode: "chat", environment: {} });
  page.sessions.push(log.identity.sessionId as typeof page.session);
  await page.add("vendor", { url: demo.url });
  const { session, turn, sent } = await kernel(page.profile.settings, log);
  closing.unshift(() => session.close(), () => log.finish("finished"));
  await turn("assert plugins.list() == []"); await page.connect("vendor", { session: "all" });
  const off = join(page.profile.settings, "off"), on = join(page.profile.settings, "on"), before = sent.length;
  const wait = (path: string) => `import asyncio, os\nwhile not os.path.exists(${JSON.stringify(path)}):\n    await asyncio.sleep(0.02)`;
  const working = turn([wait(off), "1", "2", wait(on), "3"]), calls = async (count: number) => { while (sent.length < before + count) await new Promise(next => setTimeout(next, 10)); };
  await calls(1);
  assert.match(sent.at(-1)!.at(-1)!.text, /Plugins on now: vendor\./);
  await page.gui({ action: "plugin-toggle", bot: page.bot, plugin: "vendor", revision: (await page.find("vendor")).revision, enabled: false }); writeFileSync(off, "");
  await calls(4);
  for (const call of sent.slice(before + 1)) assert.match(call.at(-1)!.text, /\[Plugins changed · Plugins on now: none\.\]/, "repeated while the request says otherwise");
  await page.connect("vendor", { session: "all" }); writeFileSync(on, ""); await working;
  for (const call of sent.slice(before + 4)) assert.doesNotMatch(JSON.stringify(call), /\[Plugins changed/, "the request is right again");
});

test("Once a compaction has dropped the note, the instructions themselves give the current plugins", { timeout: 60_000 }, async t => {
  const demo = await vendor();
  const closing: (() => unknown)[] = [demo.close];
  t.after(async () => { for (const close of closing) await close(); });
  const page = await desk(t), log = new SessionLog({ root: join(page.profile.settings, "sessions"), model, mode: "chat", environment: {} });
  page.sessions.push(log.identity.sessionId as typeof page.session);
  await page.add("vendor", { url: demo.url });
  const { session, turn, sent } = await kernel(page.profile.settings, log, true);
  closing.unshift(() => session.close(), () => log.finish("finished"));
  await turn("assert plugins.list() == []");
  await page.connect("vendor", { session: "all" });
  for (let n = 0; n < 3; n++) await turn("assert plugins.list() == ['vendor']");
  const noted = () => sent.at(-1)!.slice(1).filter(message => message.text.includes("plugins were turned on or off")).length, [system] = sent.at(-1)!;
  assert.match(system!.text, /None was on when these instructions were written\./);
  assert.equal(noted(), 1);
  session.compact();
  await turn("assert plugins.list() == ['vendor']");
  assert.match(sent.at(-1)![0]!.text, /On when these instructions were written: vendor\./);
  await turn("assert plugins.list() == ['vendor']");
  assert.ok(noted() <= 1, "never repeated");
});

test("The instructions stay the same when the first turn is not the person's", { timeout: 60_000 }, async t => {
  const demo = await vendor();
  const closing: (() => unknown)[] = [demo.close];
  t.after(async () => { for (const close of closing) await close(); });
  const page = await desk(t), log = new SessionLog({ root: join(page.profile.settings, "sessions"), model, mode: "chat", environment: {} });
  page.sessions.push(log.identity.sessionId as typeof page.session);
  const { session, turn, sent } = await kernel(page.profile.settings, log);
  closing.unshift(() => session.close(), () => log.finish("finished"));
  await page.add("vendor", { url: demo.url }); await page.connect("vendor", { session: "all" });
  await turn("1", "btw"); await turn("assert plugins.list() == ['vendor']");
  // Ce qu'un tour interrompu n'a pas pu dire ne se lit pas au suivant.
  (session as unknown as { pluginNotice?: string }).pluginNotice = "[Plugins changed · Plugins on now: ghost.]";
  await turn("1"); assert.doesNotMatch(JSON.stringify(sent), /ghost/);
  assert.equal(new Set(sent.map(([system]) => system!.text)).size, 1);
  assert.match(sent[2]!.at(-1)!.text, /plugins were turned on or off\. Plugins on now: vendor\./); assert.equal(sent.at(-1)!.filter(message => /plugins were turned on or off/.test(message.text)).length, 1);
});

test("A bot hears of a plugin change while it works", { timeout: 60_000 }, async t => {
  const demo = await vendor();
  const closing: (() => unknown)[] = [demo.close];
  t.after(async () => { for (const close of closing) await close(); });
  const page = await desk(t), { profile } = page, log = new SessionLog({ root: join(profile.settings, "sessions"), model, mode: "chat", environment: {}, subagents: "disabled" });
  await page.add("vendor", { url: demo.url }); await page.connect("vendor", { session: "all" });
  const { session, turn, sent } = await kernel(profile.settings, log, false, new BotRuntime(profile.directory));
  closing.unshift(() => session.close(), () => log.finish("finished"));
  const ready = join(profile.settings, "ready"), working = turn(`import asyncio, os
while not os.path.exists(${JSON.stringify(ready)}):
    await asyncio.sleep(0.02)`);
  while (!sent.length) await new Promise(next => setTimeout(next, 10));
  const [system] = sent[0]!;
  assert.doesNotMatch(JSON.stringify(sent), /Plugins on (?:now|when)/);
  const grant = async (enabled: boolean) => page.gui({ action: "plugin-grant", bot: page.bot, plugin: "vendor", session: profile.bot, enabled, revision: (await page.find("vendor")).revision! });
  await grant(true); writeFileSync(ready, ""); await working;
  assert.match(sent.at(-1)!.at(-1)!.text, /\[Plugins changed · Plugins on now, [^\n]*: vendor\.\]/); assert.equal(sent.at(-1)![0]!.text, system!.text);
  // Au tour suivant, la liste est écrite dans la conversation et n'est plus répétée en passant.
  await turn("1");
  assert.match(sent.at(-2)!.filter(message => message.role === "user").at(-1)!.text, /Plugins on now[^\n]*: vendor\./); assert.equal(sent.at(-1)!.filter(message => /\[Plugins changed/.test(message.text)).length, 0);
});
