// Ce qui est relu au démarrage : un réglage surprenant ne coûte jamais les autres plugins.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { BotStore } from "../src/bot/store.ts";
import { PluginArchive } from "../src/plugins/archive.ts";
import { parseConfig, type Draft } from "../src/plugins/config.ts";
import { PluginRegistry } from "../src/plugins/registry.ts";
import { automatic, target, type Settings } from "../src/plugins/saved.ts";
import type { Plugin } from "../src/plugins/types.ts";
import { TestVault } from "../tools/plugins/test-vault.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";

type Row = { draft: Draft; settings: Settings };

async function shelf(t: TestContext) {
  const demo = await vendor(), bot = "b_000000000184", directory = join(mkdtempSync(join(tmpdir(), "octave-saved-")), bot), vault = new TestVault();
  const store = new BotStore(directory, { create: true });
  let registry = new PluginRegistry(store, vault);
  t.after(async () => { await registry.close(); store.close(); demo.close(); rmSync(join(directory, ".."), { recursive: true, force: true }); });
  const library = async () => await registry.request({ action: "plugins", bot }) as { storage: string; plugins: Plugin[] }, find = async (id: string) => (await library()).plugins.find(plugin => plugin.id === id)!;
  const revision = async (id: string) => (await find(id)).revision!;
  const add = (id: string, server: object = {}) => registry.request({ action: "plugin-import", bot, json: JSON.stringify({ mcpServers: { [id]: { url: demo.url, ...server } } }) });
  const turnOn = async (id: string, tools = ["search_docs"]) => {
    await registry.request({ action: "plugin-inspect", bot, plugin: id, revision: await revision(id), consent: true, bindings: {} });
    await registry.request({ action: "plugin-toggle", bot, plugin: id, revision: await revision(id), enabled: true, tools });
  };
  /** Redémarrer, après avoir éventuellement réécrit les réglages comme une autre version l'aurait fait. */
  const restart = async (rewrite?: (rows: Row[]) => unknown[]) => {
    await registry.close();
    if (rewrite) { const archive = new PluginArchive(store, vault), rows = await archive.open() as Row[]; archive.save(rewrite(rows)); archive.close(); }
    registry = new PluginRegistry(store, vault);
    await registry.settled();
  };
  const saved = async () => { await registry.close(); const archive = new PluginArchive(store, vault), rows = await archive.open() as Row[]; archive.close(); registry = new PluginRegistry(store, vault); return rows; };
  return { registry: () => registry, demo, bot, add, turnOn, restart, saved, find, library, revision, request: (...args: Parameters<PluginRegistry["request"]>) => registry.request(...args) };
}

test("A saved value that looks like an example is still the person's value", async t => {
  const { add, turnOn, restart, find } = await shelf(t);
  await add("web", { headers: { "X-Plain": "team-a", Authorization: "Bearer first-access-key" } });
  await turnOn("web");
  await restart(([row]) => {
    const draft = { ...row!.draft, values: { "X-Plain": "your-team", Authorization: "Bearer my-secret-token" } };
    return [{ draft, settings: { ...row!.settings, target: target(draft, row!.settings) } }];
  });
  const web = await find("web");
  assert.equal(web.enabled, true); assert.deepEqual(web.mcp!.missing, [], "nothing is asked again");
});

test("One unreadable entry never takes the others with it, and its data stays until it is removed", async t => {
  const { add, turnOn, restart, find, library, saved, request, revision, bot } = await shelf(t);
  for (const id of ["web", "odd", "token"]) { await add(id); await turnOn(id); }
  await restart(rows => rows.map(row => row.draft.id === "odd" ? { ...row, draft: { ...row.draft, review: { ...row.draft.review, transport: "carrier-pigeon" } } }
    : row.draft.id === "token" ? { ...row, settings: { ...row.settings, access: { id: 7 } } } : row));
  assert.equal((await library()).storage, "saved");
  assert.equal((await find("web")).enabled, true);
  const odd = await find("odd"), token = await find("token");
  assert.equal(odd.enabled, false); assert.match(odd.blocked!, /could not read.*Remove it, then add it again/);
  assert.equal(token.enabled, false); assert.equal(token.blocked, undefined); assert.match(token.mcp!.problem!, /could not read part of these settings/);
  // Un autre changement réécrit le fichier : l'entrée illisible y reste telle quelle, une autre version saura peut-être la lire.
  await add("later");
  assert.equal(((await saved()).find(row => row.draft.id === "odd")!.draft.review as { transport: string }).transport, "carrier-pigeon");
  await turnOn("token");
  await request({ action: "plugin-remove", bot, plugin: "odd", revision: await revision("odd"), confirmed: true });
  assert.deepEqual((await saved()).map(row => row.draft.id).sort(), ["later", "token", "web"]);
});

test("A function renamed by the update keeps the choice made before it", async t => {
  const { demo, add, turnOn, restart, find } = await shelf(t);
  demo.state.tools = [{ name: "get__item", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } }];
  await add("web"); await turnOn("web", ["get_item"]);
  await restart(([row]) => [{ draft: row!.draft, settings: { ...row!.settings, shapes: undefined, schema: "0".repeat(64), selected: ["get__item"] } }]);
  const web = await find("web");
  assert.equal(web.enabled, true); assert.deepEqual(web.mcp!.selected, ["get_item"]); assert.equal(web.mcp!.problem, undefined);
});

test("A server left without any function turned on does not keep running", async t => {
  const { demo, add, find, request, revision, bot, registry } = await shelf(t);
  registry().idleMs = 40;
  demo.state.tools = [{ name: "create_issue", inputSchema: { type: "object", properties: {} } }, { name: "search_docs", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } }];
  await add("web");
  const inspect = async () => request({ action: "plugin-inspect", bot, plugin: "web", revision: await revision("web"), consent: true, bindings: {} });
  await inspect();
  assert.ok((await find("web")).mcp!.tools, "time to choose");
  await new Promise(next => setTimeout(next, 120));
  assert.equal((await find("web")).mcp!.tools, undefined, "then it stops");
  await inspect();
  await request({ action: "plugin-toggle", bot, plugin: "web", revision: await revision("web"), enabled: true, tools: ["search_docs"] });
  await new Promise(next => setTimeout(next, 120));
  assert.equal((await find("web")).enabled, true);
});

test("Only a program Octave can recognize again restarts on its own", { skip: process.platform === "win32" }, t => {
  const directory = mkdtempSync(join(tmpdir(), "octave-program-")), own = join(directory, "my-server"), script = join(directory, "server.mjs");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(own, "#!/bin/sh\n", { mode: 0o755 }); writeFileSync(script, "");
  const alone = (command: string, ...args: string[]) => automatic(parseConfig(JSON.stringify({ mcpServers: { x: { command, args } } }))[0]!, {});
  for (const args of [["stdio", "--port", "1"], [directory], ["run", "-i", "--rm", "mcp/time"]]) assert.equal(alone(own, ...args), true, args.join(" "));
  assert.equal(alone(process.execPath, script), true);
  // Un lanceur qui en appelle un autre : rien ne dit ce qu'il lancera demain.
  for (const [command, ...args] of [["nice", "npx", "-y", "some-server@latest"], ["time", "npx", "some-server"], ["arch", "-arm64", "npx", "some-server"], ["nice", "-n", "5", "ls"], [own, "npx", "some-server@latest"], [own, "--", "/usr/local/bin/uvx", "some-server"]])
    assert.equal(alone(command!, ...args), false, [command, ...args].join(" "));
});

test("What this version cannot read in a plugin stays in the file until the person connects it again", async t => {
  const { add, turnOn, restart, saved, find } = await shelf(t), access = { id: "x", access: "personal-key-0001", scopes: ["a", "b"], client: 7 }, selected = ["search_docs", { future: true }];
  await add("web"); await turnOn("web");
  await restart(rows => rows.map(row => ({ ...row, settings: { ...row.settings, access, selected } })));
  await add("later");
  assert.deepEqual((({ settings }) => [settings.access, settings.selected])((await saved()).find(row => row.draft.id === "web")!), [access, selected]);
  await find("web"); await turnOn("web");
  const { settings } = (await saved()).find(row => row.draft.id === "web")!;
  assert.deepEqual(settings.selected, ["search_docs"]); assert.equal(settings.access, undefined);
  assert.equal((await find("web")).enabled, true);
});
