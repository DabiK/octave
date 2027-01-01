import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { documentationFixture } from "../tools/plugins/docs-fixture.ts";
import { previousSetup } from "../src/plugins/previous.ts";
import type { BotRequest, BotReply } from "../gui/bot-contract.ts";
import { startService } from "../gui/server/service.ts";
import { askBots, readService, serviceDirectory } from "../gui/server/service-client.ts";
import { fixtures } from "../tools/plugins/fixtures.ts";
import { offlineProfile } from "../tools/plugins/profile.ts";
import { TestVault } from "../tools/plugins/test-vault.ts";

const bot = "profile" as const;
const session = randomUUID(), other = randomUUID();
test("Profile library without a bot: installation, consent, revocation and restart are distinct", async t => {
  const settings = mkdtempSync(join(tmpdir(), "octave-plugin-test-")), vault = new TestVault();
  const live = [session, other];
  const start = async () => (await startService({ settings, port: 0, release: { home: settings, fingerprint: "test" },
    pluginVault: vault, pluginSessions: () => live }))!;
  let service = await start();
  t.after(async () => { await service.stop("test"); rmSync(settings, { recursive: true, force: true }); });
  const gui = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => (await service.localBots()).request(request) as Promise<BotReply<A>>;
  const info = () => readService(serviceDirectory(settings))!;
  const plugin = "notes";
  const library = () => gui({ action: "plugins", bot });
  assert.deepEqual((await library()).installed, []);
  assert.deepEqual((await gui({ action: "list" })).bots, []);
  await gui({ action: "plugin-install", bot, plugin });
  assert.deepEqual((await library()).installed, [plugin]);
  const active = (id: string) => askBots(info(), { action: "plugins", bot, session: id });
  assert.deepEqual((await active(session)).plugins, []);
  await gui({ action: "plugin-toggle", bot, plugin, enabled: true });
  const revision = (await library()).plugins.find(p => p.id === plugin)!.revision!;
  const grant = { action: "plugin-grant", bot, plugin, revision, session, enabled: true } as const;
  await assert.rejects(askBots(info(), grant));
  await assert.rejects(gui({ ...grant, session: randomUUID() }));
  await assert.rejects(askBots(info(), { action: "plugins", bot }));
  assert.deepEqual((await active(session)).plugins, []);
  await gui(grant);
  assert.deepEqual((await active(session)).plugins.map(p => p.id), [plugin]);
  assert.deepEqual((await active(other)).plugins, []);
  const tools = { action: "plugin-tools", bot, plugin, session } as const;
  const [tool] = (await askBots(info(), tools)).tools;
  const call = { ...tools, action: "plugin-call", tool: tool!.name, revision: tool!.revision!, args: { query: "Paris" } } as const;
  assert.equal((await askBots(info(), call)).result.notes?.length, 2);
  await assert.rejects(askBots(info(), { ...call, session: other }));
  await gui({ ...grant, enabled: false });
  await assert.rejects(askBots(info(), call));
  await gui(grant);
  await assert.rejects(askBots(info(), call));
  live.shift();
  await assert.rejects(askBots(info(), tools));
  await service.stop("isolated restart"); service = await start();
  live.push(session);
  assert.deepEqual((await library()).installed, [plugin]);
  assert.equal((await library()).plugins.find(p => p.id === plugin)?.enabled, true);
  assert.deepEqual((await active(session)).plugins, []);
  assert.equal(existsSync(join(settings, "bots")), false);
});

import { catalog, installable } from "../src/plugins/catalog.ts";
import { bind, parseConfig } from "../src/plugins/config.ts";

test("Discover exposes only scoped searches without credentials", () => {
  assert.deepEqual(catalog.map(p => p.id), ["context7", "microsoft_learn", "openai_docs"]);
  for (const { id, source, category, tools, url } of catalog) {
    assert.equal(category, "Development");
    assert.equal(new URL(source).protocol, "https:");
    assert.ok(installable.has(id));
    assert.equal(new URL(url).protocol, "https:");
    assert.ok(tools.length);
  }
  for (const item of previousSetup) {
    const [draft] = parseConfig(item.config);
    assert.ok(draft && !draft.blocked);
    assert.equal(draft.id, item.id);
    const { values } = bind(draft, { "input:API_KEY": "demo-local" });
    assert.deepEqual(values, item.id === "render" ? { Authorization: "Bearer demo-local" } : { "X-Goog-Api-Key": "demo-local" });
  }
});

test("Catalog to SDK against loopback only: independent profile, bot and session access", async t => {
  const live = [session];
  const profile = await offlineProfile(undefined, () => live), demo = await fixtures();
  const fetch = globalThis.fetch;
  let requests = 0;
  t.after(async () => { await profile.close(); demo.close(); globalThis.fetch = fetch; });
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith("http://127.0.0.1:")) return fetch(url, init);
    const headers = new Headers(init?.headers);
    requests++;
    if (target !== "https://mcp.render.com/mcp") return documentationFixture(target, init);
    assert.equal(headers.get("authorization"), "Bearer demo-local");
    headers.set("X-Collection", "cities");
    return fetch(demo.origin + "/mcp", { ...init, headers });
  };
  const gui = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => profile.local.request(request) as Promise<BotReply<A>>;
  const item = async (id: string) => (await gui({ action: "plugins", bot })).plugins.find(p => p.id === id)!;
  const legacy = { action: "plugins", bot: profile.bot } as const;
  const before = await gui(legacy);
  const original = profile.store.get("SELECT * FROM integrations");
  const plugin = "openai_docs";
  for (const unsupported of ["notion", "figma", "exa", "playwright", "render", "google_maps", "coingecko"]) await assert.rejects(gui({ action: "plugin-install", bot, plugin: unsupported }));
  await gui({ action: "plugin-install", bot, plugin });
  assert.equal((await item(plugin)).mcp!.url, "https://developers.openai.com/mcp");
  assert.equal(requests, 0);
  async function activate(id: string, bindings: Record<string, string>) {
    const revision = (await item(id)).revision!;
    await gui({ action: "plugin-inspect", bot, plugin: id, revision, bindings, consent: true });
    const inspected = await item(id); assert.equal(inspected.enabled, false);
    await gui({ action: "plugin-toggle", bot, plugin: id, revision: inspected.revision, tools: id === plugin ? ["search_openai_docs"] : ["look_up"], enabled: true });
    return (await item(id)).revision!;
  }
  const revision = await activate(plugin, {});
  const grant = { action: "plugin-grant", bot, session, plugin, revision, enabled: true } as const;
  await gui(grant);
  const use = { action: "plugin-tools", bot, session, plugin } as const;
  const tool = (await askBots(profile.info, use)).tools[0]!;
  const call = { ...use, action: "plugin-call", tool: tool.name, revision: tool.revision!, args: { query: "Paris" } } as const;
  assert.equal(tool.original, "search_openai_docs");
  assert.match((await askBots(profile.info, call)).result.text![0]!, /Offline example: Paris/);
  assert.deepEqual((await askBots(profile.info, legacy)).plugins, []);
  await gui({ ...grant, session: profile.bot });
  assert.deepEqual((await askBots(profile.info, legacy)).plugins.map(p => p.id), [plugin]);
  await gui({ ...grant, session: profile.bot, enabled: false });
  assert.deepEqual(await gui(legacy), before);
  assert.deepEqual(profile.store.get("SELECT * FROM integrations"), original);
  await gui({ action: "plugin-toggle", bot, plugin, revision, enabled: false });
  await assert.rejects(askBots(profile.info, call));
  const guided = previousSetup.find(p => p.id === "render")!;
  await gui({ action: "plugin-import", bot, json: guided.config, phrase: "offline tests only" });
  await activate(guided.id, { "input:API_KEY": "demo-local" });
  await profile.restart();
  assert.equal((await item(guided.id)).enabled, true);
  assert.equal((await item(plugin)).enabled, false);
  assert.deepEqual((await askBots(profile.info, { action: "plugins", bot, session })).plugins, []);
  await gui({ action: "plugin-remove", bot, plugin, confirmed: true, revision: (await item(plugin)).revision! });
  assert.equal(await item(plugin), undefined);
});


test("Two windows without bots: Gmail identity, exploration and sharing must match the displayed consent", async t => {
  const settings = mkdtempSync(join(tmpdir(), "octave-plugin-windows-"));
  const calls: string[] = [];
  const service = (await startService({ settings, port: 0, release: { home: settings, fingerprint: "test" }, pluginSessions: () => [session],
    pluginVault: new TestVault(), gmail: async () => ({
      async authorize(id) { return { account: `${id}@example.test`, credentials: id, cursor: "1" }; },
      async execute(id) { calls.push(id); return { ids: [id] }; },
      async check() { return "local"; }, async revoke() {}, async poll() { return { cursor: "1", ids: [] }; },
    }) }))!;
  t.after(async () => { await service.stop("test"); rmSync(settings, { recursive: true, force: true }); });
  const client = () => async <A extends BotRequest["action"]>(req: BotRequest & { action: A }) => (await service.localBots()).request(req) as Promise<BotReply<A>>;
  const first = client(), second = client(), plugin = "gmail";
  const view = async () => (await first({ action: "plugins", bot })).plugins.find(p => p.id === plugin)!;
  const connect = async (clientId: string) => {
    const { id } = await second({ action: "plugin-mail-authorize", bot, clientId, clientSecret: "offline" });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal((await second({ action: "plugin-mail-authorization", bot, id })).done, true);
    await second({ action: "plugin-toggle", bot, plugin, enabled: true, revision: (await view()).revision });
  };
  await second({ action: "plugin-install", bot, plugin });
  await connect("first");
  const old = await view();
  const before = (await first({ action: "list" })).revision;
  const connection = (await second({ action: "plugin-mail", bot })).connection!;
  await second({ action: "plugin-mail-disconnect", bot, revision: connection.revision, confirmed: true });
  await connect("second");
  const now = await view();
  const list = { action: "plugin-tools", bot, plugin } as const;
  await assert.rejects(first(list));
  await assert.rejects(first({ ...list, revision: old.revision }));
  const grant = { action: "plugin-grant", bot, plugin, session, enabled: true } as const;
  await assert.rejects(first({ ...grant, revision: old.revision! }));
  assert.deepEqual(calls, []);
  assert.deepEqual([old.account, now.account], ["first@example.test", "second@example.test"]);
  const watched = (await first({ action: "watch", revision: before, wait: false })).revision;
  assert.notEqual(watched, before);
  await second({ ...grant, revision: now.revision! });
  assert.notEqual((await first({ action: "watch", revision: watched, wait: false })).revision, watched);
  const [tool] = (await first({ ...list, revision: now.revision })).tools;
  await first({ action: "plugin-call", bot, plugin, tool: tool!.name, revision: tool!.revision!, args: { query: "Paris" } });
  assert.deepEqual(calls, ["second"]);
});

test("A private import named like a publisher never installs that public server, locked or renamed", async t => {
  const profile = await offlineProfile(), demo = await fixtures();
  t.after(async () => { await profile.close(); demo.close(); });
  const gui = async <A extends BotRequest["action"]>(req: BotRequest & { action: A }) => profile.local.request(req) as Promise<BotReply<A>>;
  const list = () => gui({ action: "plugins", bot });
  const plugin = "openai_docs", phrase = "fictional demo phrase";
  const config = (name: string) => JSON.stringify({ servers: { [name]: demo.servers["city-http"] }, inputs: demo.inputs });
  const revision = async () => (await list()).plugins.find(p => p.id === plugin)!.revision!;
  await gui({ action: "plugin-import", bot, json: config("openai-docs"), phrase });
  await gui({ action: "plugin-inspect", bot, plugin, revision: await revision(), bindings: { "input:code": "demo-local" }, consent: true });
  await gui({ action: "plugin-toggle", bot, plugin, revision: await revision(), tools: ["look_up"], enabled: true });
  profile.vault.available = false;
  await profile.restart();
  const locked = await list();
  assert.equal(locked.storage, "locked");
  assert.equal(locked.plugins.some(p => p.id === plugin), false);
  assert.ok(!locked.installed?.includes(plugin));
  await assert.rejects(gui({ action: "plugin-install", bot, plugin }));
  profile.vault.available = true;
  await gui({ action: "plugin-unlock", bot, phrase });
  await gui({ action: "plugin-import", bot, replace: plugin, revision: await revision(), json: config("private-docs") });
  await profile.restart();
  assert.deepEqual((await list()).plugins.map(p => p.id), ["notes", "gmail", "private_docs"]);
});

test("Existing markers recover previously added plugins, not new installs or automatic access", async t => {
  const profile = await offlineProfile();
  t.after(() => profile.close());
  const gui = async <A extends BotRequest["action"]>(req: BotRequest & { action: A }) => profile.local.request(req) as Promise<BotReply<A>>;
  const list = () => gui({ action: "plugins", bot });
  await list();
  const db = new DatabaseSync(join(profile.settings, "plugins/library.db"));
  for (const id of ["coingecko", "google_maps"]) db.prepare("INSERT INTO meta VALUES (?, 'yes')").run(`added:${id}`);
  db.close();
  await profile.restart();
  const data = await list(), plugin = "coingecko";
  const previous = data.plugins.find(p => p.id === plugin)!;
  assert.equal(previous.mcp?.url, "https://mcp.api.coingecko.com/mcp");
  assert.equal(previous.enabled, false);
  assert.ok(data.installed?.includes("google_maps"));
  await gui({ action: "plugin-install", bot, plugin: "google_maps", remove: true });
  await gui({ action: "plugin-remove", bot, plugin, revision: previous.revision!, confirmed: true });
  await profile.restart();
  assert.deepEqual((await list()).installed, []);
  assert.ok(!(await list()).plugins.some(p => p.id === plugin));
  await assert.rejects(gui({ action: "plugin-install", bot, plugin }));
});
