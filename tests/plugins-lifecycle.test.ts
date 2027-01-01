import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BotReply, BotRequest } from "../gui/bot-contract.ts";
import { askBots } from "../gui/server/service-client.ts";
import { PluginArchive } from "../src/plugins/archive.ts";
import type { Plugin } from "../src/plugins/types.ts";
import { PluginRegistry } from "../src/plugins/registry.ts";
import { BotStore } from "../src/bot/store.ts";
import { fixtures } from "../tools/plugins/fixtures.ts";
import { offlineProfile } from "../tools/plugins/profile.ts";
import { TestVault } from "../tools/plugins/test-vault.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";

const phrase = "fictional demo phrase";
const http = "city_http", local = "city_local";
async function setup(t: test.TestContext) {
  const profile = await offlineProfile(), demo = await fixtures();
  t.after(async () => { await profile.close(); demo.close(); });
  const { bot, directory, restart, vault, store } = profile;
  const file = join(directory, "plugins.enc");
  const gui = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => await profile.local.request(request) as BotReply<A>;
  const library = () => gui({ action: "plugins", bot });
  const active = async () => (await askBots(profile.info, { action: "plugins", bot })).plugins.map(p => p.id);
  const review = async (plugin: string) => (await library()).plugins.find(p => p.id === plugin)!.mcp!;
  const current = async (plugin: string) => ({ bot, plugin, revision: (await review(plugin)).revision });
  const add = (json = demo.json) => gui({ action: "plugin-import", bot, json, phrase });
  const inspect = async (plugin: string, bindings: Record<string, string>) => gui({ action: "plugin-inspect", ...await current(plugin), consent: true, bindings });
  const enable = async (plugin: string, bindings: Record<string, string>) => {
    await inspect(plugin, bindings);
    const { tools } = await review(plugin);
    await gui({ action: "plugin-toggle", ...await current(plugin), enabled: true, tools: [tools![0]!.name] });
  };
  const remove = async (plugin: string) => gui({ action: "plugin-remove", ...await current(plugin), confirmed: true });
  return { profile, bot, demo, file, restart, vault, store, gui, library, active, review, current, add, inspect, enable, remove };
}

test("Plugin settings survive service replacement; disabling keeps selection, deletion does not", async t => {
  const { demo, bot, file, restart, vault, store, gui, active, review, current, library, add, inspect, enable, remove } = await setup(t);
  await add();
  await restart();
  assert.deepEqual((await review(local)).args, demo.servers["city-local"].args);
  assert.equal((await review(local)).timeoutMs, 8000);
  assert.deepEqual((await review(local)).allowedTools, ["find-city"]);
  assert.equal((await review(http)).url, demo.origin + "/mcp");
  assert.equal(demo.state.requests, 0);
  await inspect(http, { "input:code": "demo-local" });
  const before = demo.state.requests;
  await restart();
  assert.deepEqual(await active(), []);
  assert.equal(demo.state.requests, before, "inspecting did not grant permission to restart");
  await enable(http, {});
  await enable(local, { "env:NOTES_CODE": "demo-local" });
  const off = await current(http);
  await gui({ action: "plugin-toggle", ...off, enabled: false });
  const count = demo.state.requests;
  await restart();
  assert.deepEqual(await active(), [local]);
  assert.equal(demo.state.requests, count);
  assert.deepEqual((await review(http)).selected, ["look_up"]);
  assert.deepEqual((await review(http)).missing, []);
  await enable(http, {});
  // Revoir un serveur allumé l'éteint jusqu'au nouveau choix, et il ne repart pas seul.
  await inspect(http, {}); assert.deepEqual(await active(), [local]);
  await restart(); assert.deepEqual(await active(), [local]);
  await enable(http, {});
  await assert.rejects(gui({ action: "plugin-tools", ...off }));
  assert.equal(vault.size, 1);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const encrypted = readFileSync(file);
  for (const value of [phrase, "demo-local", "cities", "Authorization", "City notes", "NOTES_CODE", demo.origin, "city-local", "servers"])
    assert.equal(encrypted.includes(value), false);
  assert.doesNotMatch(JSON.stringify(await library()), /demo-local|fictional demo phrase|Bearer|cities/);
  const gmail = (await library()).plugins.find(p => p.id === "gmail")!;
  await gui({ action: "plugin-toggle", bot, plugin: "gmail", enabled: true, revision: gmail.revision });
  await assert.rejects(gui({ action: "plugin-remove", confirmed: true, bot, plugin: "gmail", revision: "x" }));
  await assert.rejects(gui({ action: "plugin-remove", ...await current(http), confirmed: false as true }));
  await remove(http);
  await restart();
  assert.deepEqual(await active(), ["gmail", local]);
  assert.ok(!(await library()).plugins.some(p => p.id === http));
  await remove(local);
  assert.equal(vault.size, 0); assert.ok(!existsSync(file));
  await restart();
  assert.deepEqual((await library()).plugins.map(p => p.id), ["notes", "gmail"]);
  assert.deepEqual(await active(), ["gmail"]);
  store.setMeta("gmailEpoch", "changed");
  await restart(); assert.deepEqual(await active(), []);
  assert.ok(store.get("SELECT 1 FROM integrations WHERE type='gmail'"));
});

test("A working vault is required before saving an import or resuming with a phrase", async t => {
  const { profile, bot, demo, vault, gui, library, file, add, restart, active, enable, remove } = await setup(t);
  vault.available = false;
  await assert.rejects(add(), /vault/);
  assert.equal(existsSync(file), false);
  assert.equal((await library()).storage, "new");
  vault.available = true;
  await add(); await enable(http, { "input:code": "demo-local" });
  vault.available = false;
  const count = demo.state.requests;
  await restart();
  assert.equal((await library()).storage, "locked"); assert.deepEqual(await active(), []);
  await assert.rejects(askBots(profile.info, { action: "plugin-unlock", bot, phrase }));
  await assert.rejects(gui({ action: "plugin-unlock", bot, phrase }));
  assert.equal((await library()).storage, "locked");
  assert.equal(demo.state.requests, count);
  vault.available = true;
  await assert.rejects(gui({ action: "plugin-unlock", bot, phrase: phrase + "wrong" }));
  assert.equal(demo.state.requests, count);
  await gui({ action: "plugin-unlock", bot, phrase });
  assert.deepEqual(await active(), [http]);
  vault.available = false;
  await remove(local); await remove(http);
  assert.equal((await library()).cleanup, true);
  vault.available = true; await restart();
  assert.equal((await library()).cleanup, false); assert.deepEqual(await active(), []);
});

test("Removing a bot forgets its plugin key even when the archive was locked on startup", async t => {
  const { add, bot, vault, gui, restart } = await setup(t);
  await add(); assert.equal(vault.size, 1);
  vault.available = false; await restart(); vault.available = true;
  await gui({ action: "remove", bot });
  assert.equal(vault.size, 0);
});

test("A changed schema or replacement cannot inherit permission to run", async t => {
  const { bot, demo, gui, active, current, add, restart, enable, review } = await setup(t);
  await add(); await enable(http, { "input:code": "demo-local" });
  demo.state.name = "different";
  await restart(); assert.deepEqual(await active(), []);
  assert.equal((await review(http)).reviewRequired, true);
  assert.equal((await review(http)).selected, undefined);
  await enable(http, {});
  const json = JSON.stringify({ mcpServers: { "city-http": { url: demo.origin + "/new-target" } } });
  await gui({ action: "plugin-import", bot, replace: http, revision: (await current(http)).revision, json });
  const count = demo.state.requests;
  await restart(); assert.deepEqual(await active(), []);
  assert.equal((await review(http)).url, demo.origin + "/new-target");
  assert.equal(demo.state.requests, count);
});

test("Plugin state is private to the bot and profile; damaged or non-private files never authorize startup", async t => {
  const { profile, demo, bot, file, restart, vault, library, active, add, enable } = await setup(t);
  await add(); await enable(http, { "input:code": "demo-local" });
  const second = await offlineProfile(vault); t.after(() => second.close());
  const other = "b_000000000185";
  const sibling = new BotStore(join(profile.settings, "bots", other), { create: true });
  sibling.setMeta("wanted", "stopped"); sibling.close();
  copyFileSync(file, join(second.directory, "plugins.enc"));
  second.store.setMeta("pluginsChecksum", profile.store.meta("pluginsChecksum"));
  await second.restart();
  assert.deepEqual((await askBots(second.info, { action: "plugins", bot })).plugins, []);
  await assert.rejects(second.local.request({ action: "plugin-unlock", bot, phrase }));
  const count = demo.state.requests;
  const encrypted = readFileSync(file);
  writeFileSync(file, encrypted.subarray(0, 72));
  await restart();
  assert.deepEqual((await askBots(profile.info, { action: "plugins", bot: other })).plugins, []);
  assert.equal((await library()).storage, "damaged"); assert.deepEqual(await active(), []);
  await assert.rejects(add()); assert.equal(statSync(file).size, 72);
  if (process.platform !== "win32") {
    writeFileSync(file, encrypted); chmodSync(file, 0o644);
    await restart(); assert.equal((await library()).storage, "damaged");
  }
  assert.equal(demo.state.requests, count);
});

test("Replacing a launcher argument file prevents even starting the approved command", async t => {
  const { profile, demo, add, restart, enable, active, review } = await setup(t);
  const program = join(profile.directory, "launcher.mjs"), marker = join(profile.directory, "ran");
  const { args, ...server } = demo.servers["city-local"];
  writeFileSync(program, `import ${JSON.stringify(new URL("../tools/plugins/stdio.ts", import.meta.url).href)};`);
  await add(JSON.stringify({ servers: { "city-local": { ...server, args: [program, ...args.slice(1)] } } }));
  await enable(local, { "env:NOTES_CODE": "demo-local" });
  writeFileSync(program, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'should not run');`);
  await restart();
  assert.deepEqual(await active(), []);
  assert.equal((await review(local)).reviewRequired, true);
  assert.equal(existsSync(marker), false);
});

test("Interrupted publication finishes the authorized version, never rolls back a revocation", async t => {
  const { profile, add, enable, current, gui, library, active, restart, store, file } = await setup(t);
  await add(); await enable(http, { "input:code": "demo-local" });
  const prior = readFileSync(file);
  await gui({ action: "plugin-toggle", ...await current(http), enabled: false });
  // État exact entre validation SQLite et renommage : ancien fichier et nouveau temporaire.
  const stage = join(profile.directory, `.plugins-${store.meta("pluginsChecksum")}`);
  renameSync(file, stage); writeFileSync(file, prior, { mode: 0o600 });
  const stale = join(profile.directory, `.plugins-${createHash("sha256").update(prior).digest("hex")}`);
  writeFileSync(stale, prior, { mode: 0o600 });
  writeFileSync(join(profile.directory, `.plugins-${"b".repeat(64)}`), "", { mode: 0o600 });
  await restart(); assert.deepEqual(await active(), []);
  assert.equal(existsSync(stale), false);
  assert.equal((await library()).storage, "saved"); assert.equal(existsSync(stage), false);
  writeFileSync(file, prior); await restart();
  assert.deepEqual(await active(), []); assert.equal((await library()).storage, "damaged");
});

test("Pending vault cleanup survives a second deletion and a bad normalized URL cannot poison the library", async t => {
  const { add, enable, vault, remove, restart, library, active } = await setup(t);
  await add(); await enable(http, { "input:code": "demo-local" });
  await assert.rejects(add(JSON.stringify({ servers: { long: { url: "https://example.invalid/" + "é".repeat(400) } } })));
  await restart(); assert.deepEqual(await active(), [http]);
  const removeKey = vault.remove.bind(vault);
  vault.remove = async () => false;
  await remove(local); await remove(http);
  assert.equal(vault.size, 1);
  await add(); await remove(local); await remove(http);
  vault.remove = removeKey; await restart();
  assert.equal((await library()).cleanup, false); assert.equal(vault.size, 0);
});

test("A temporary outage preserves earlier choices for a matching reinspection", async t => {
  const { add, demo, review, enable, inspect, restart, active } = await setup(t);
  await add(); await enable(http, { "input:code": "demo-local" });
  demo.state.offline = true;
  await restart(); assert.deepEqual(await active(), []);
  demo.state.offline = false;
  await inspect(http, {});
  assert.deepEqual((await review(http)).selected, ["look_up"]);
});

test("An expired calling scope cannot disable an unrelated server", { timeout: 15000 }, async t => {
  const { add, demo, bot, gui, store, review, enable, active, restart } = await setup(t);
  await add(); await enable(http, { "input:code": "demo-local" });
  await gui({ action: "plugin-toggle", bot, plugin: "notes", enabled: true });
  store.setMeta("session", "fixture");
  store.setMeta("busy", store.iso());
  store.setMeta("pluginExchange", "1");
  store.insert("exchanges", { id: 1, at: store.iso(), origin: "owner", label: "Test", session: "fixture", request: "test", status: "open" });
  const scope = { session: "fixture", exchange: 1, epoch: store.meta("pluginsActive")! };
  const request = { action: "plugin-call", plugin: http, revision: (await review(http)).revision,
    tool: "look_up", args: { query: "Paris" }, bot, scope } as const;
  let signal!: () => void, resume!: () => void;
  const arrived = new Promise<void>(resolve => { signal = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  demo.state.delay = async () => { signal(); await paused; };
  const call = assert.rejects(gui(request));
  await arrived;
  try { await gui({ action: "plugin-toggle", bot, plugin: "notes", enabled: false }); }
  finally { resume(); }
  await call; assert.deepEqual(await active(), [http]);
  await restart(); assert.deepEqual(await active(), [http]);
});

test("Indirect launchers retain preferences but require inspection after restart", async t => {
  const { profile, demo, add, enable, current, gui, restart, inspect, review, active } = await setup(t);
  const marker = join(profile.directory, "startup"), program = join(profile.directory, "relay.mjs");
  const { args, ...server } = demo.servers["city-local"];
  writeFileSync(program, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'started');
    import ${JSON.stringify(new URL("../tools/plugins/stdio.ts", import.meta.url).href)};`);
  await add(JSON.stringify({ servers: { "city-local": { ...server, command: "/usr/bin/env", args: [process.execPath, program, ...args.slice(1)] } } }));
  await enable(local, { "env:NOTES_CODE": "demo-local" });
  await gui({ action: "plugin-toggle", ...await current(local), enabled: false });
  await inspect(local, {}); assert.deepEqual((await review(local)).selected, ["find_city"]);
  await gui({ action: "plugin-toggle", ...await current(local), enabled: true, tools: ["find_city"] });
  const archive = new PluginArchive(profile.store, profile.vault);
  const rows = await archive.open() as { settings: { resume: boolean } }[];
  archive.close();
  assert.equal(rows[0]!.settings.resume, false, "no future restart consent was offered");
  writeFileSync(marker, "stopped");
  await restart(); assert.deepEqual(await active(), []);
  assert.equal(readFileSync(marker, "utf8"), "stopped");
});

test("Turning off a stdio server stops its process group, not only its parent", { skip: process.platform === "win32" }, async t => {
  const { profile, demo, add, enable, current, gui } = await setup(t);
  const marker = join(profile.directory, "pid"), program = join(profile.directory, "group.mjs");
  const { args, ...server } = demo.servers["city-local"];
  writeFileSync(program, `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
    const sub = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'ignore' });
    sub.unref(); writeFileSync(${JSON.stringify(marker)}, String(sub.pid));
    await import(${JSON.stringify(new URL("../tools/plugins/stdio.ts", import.meta.url).href)});`);
  await add(JSON.stringify({ servers: { "city-local": { ...server, args: [program, ...args.slice(1)] } } }));
  await enable(local, { "env:NOTES_CODE": "demo-local" });
  const pid = Number(readFileSync(marker, "utf8"));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    assert.ok(alive());
    await gui({ action: "plugin-toggle", ...await current(local), enabled: false });
    for (let n = 0; n < 50 && alive(); n++) await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(alive(), false);
  } finally { if (alive()) process.kill(pid, "SIGKILL"); }
});

test("Gmail needs fresh plugin consent after connection replacement without a service restart", async t => {
  const { bot, gui, library, active } = await setup(t);
  const card = async () => (await library()).plugins.find(p => p.id === "gmail")!;
  const toggle = (revision?: string) => gui({ action: "plugin-toggle", plugin: "gmail", bot, enabled: true, revision });
  const replace = async () => {
    await gui({ action: "integration", bot, id: "gmail", do: "disable" });
    await gui({ action: "integration", bot, id: "gmail", do: "enable" });
  };
  const old = await card();
  await replace();
  await assert.rejects(toggle(old.revision));
  await toggle((await card()).revision);
  assert.deepEqual(await active(), ["gmail"]);
  const previous = await card();
  await replace();
  assert.deepEqual(await active(), []);
  const updated = await card();
  assert.equal(updated.blocked, undefined);
  assert.equal(updated.enabled, false);
  await assert.rejects(toggle(previous.revision));
  await toggle(updated.revision);
  assert.deepEqual(await active(), ["gmail"]);
});

test("A plugin turned on before an update stays on, unless its target changed", async t => {
  const demo = await vendor(), directory = join(mkdtempSync(join(tmpdir(), "octave-upgrade-")), "b_000000000184"), vault = new TestVault(), bot = "b_000000000184";
  const store = new BotStore(directory, { create: true });
  // Le registre du profil, qui propose aussi les fonctions capables de modifier : celui d'un bot les cacherait de toute façon.
  const open = () => new PluginRegistry({ store, mail: { epoch: () => undefined, account: () => undefined, available: () => false } as never }, vault);
  let registry = open();
  t.after(async () => { await registry.close(); store.close(); demo.close(); rmSync(join(directory, ".."), { recursive: true, force: true }); });
  const find = async () => ((await registry.request({ action: "plugins", bot })).plugins as Plugin[]).find(plugin => plugin.id === "web")!;
  const revision = async () => (await find()).revision!;
  await registry.request({ action: "plugin-import", bot, json: JSON.stringify({ mcpServers: { web: { url: demo.url } } }) });
  await registry.request({ action: "plugin-inspect", bot, plugin: "web", revision: await revision(), consent: true, bindings: {} });
  await registry.request({ action: "plugin-toggle", bot, plugin: "web", revision: await revision(), enabled: true, tools: ["search_docs"] });
  // Les réglages tels que la version précédente les écrivait.
  const before = async (url: string) => {
    await registry.close();
    const archive = new PluginArchive(store, vault), [row] = await archive.open() as { draft: unknown; settings: Record<string, unknown> }[];
    const target = createHash("sha256").update(JSON.stringify([1, "web", "http", url, undefined, undefined, [], 60_000, undefined, {}, {}, null])).digest("hex");
    archive.save([{ draft: row!.draft, settings: { bindings: {}, selected: ["search_docs", "create_issue"], resume: true, target, schema: "0".repeat(64) } }]); archive.close();
    registry = open();
  };
  await before(demo.url);
  let web = await find();
  assert.equal(web.enabled, true); assert.deepEqual(web.mcp!.selected, ["search_docs"], "only what promises to read comes back alone");
  await registry.close(); registry = open();
  assert.equal((await find()).enabled, true, "and the next restart needs nothing more");
  await before("https://other.example.com/mcp");
  web = await find();
  assert.equal(web.enabled, false); assert.match(web.mcp!.problem!, /Octave was updated/);
});
