import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { askBots } from "../gui/server/service-client.ts";
import { BotRuntime } from "../src/bot/runtime.ts";
import type { InboxEvent } from "../src/event-inbox.ts";
import { localTransport } from "../src/plugins/stdio.ts";
import { desk } from "../tools/plugins/desk.ts";
import { pixel, vendor, vendorTools } from "../tools/plugins/vendor-fixture.ts";

async function setup(t: TestContext, options: object = {}) {
  const demo = await vendor(), page = await desk(t);
  t.after(demo.close);
  await page.add("vendor", { url: demo.url, ...options });
  return { ...page, demo };
}

test("An ordinary vendor server connects in one step; anything that may change data waits for a choice", async t => {
  const { demo, connect, call, find, visible, gui, bot } = await setup(t);
  assert.equal(demo.state.requests, 0, "adding contacts nobody");
  await assert.rejects(gui({ action: "plugin-connect", bot, plugin: "vendor", revision: (await find("vendor")).revision!, consent: false as true }));
  assert.equal(demo.state.requests, 0);
  const plugin = await connect("vendor");
  assert.equal(plugin.enabled, true); assert.equal(plugin.mcp!.version, "4.2.0");
  assert.deepEqual(plugin.mcp!.skipped, ["météo"], "one unusual tool does not hide the others");
  const create = plugin.mcp!.tools!.find(tool => tool.name === "create_issue")!;
  assert.equal(create.writes, true); assert.equal(plugin.mcp!.selected!.includes("create_issue"), false);
  assert.equal(plugin.mcp!.tools!.find(tool => tool.name === "search_docs")!.signature, "(*, query: str, tags: list = ..., limit: int = ..., sort: str = ..., filter: dict = ...)");
  assert.deepEqual(await visible(), ["vendor"]);
  assert.match((await call("vendor", "search_docs", { query: "x", tags: ["a"], filter: { open: true } })).text![0]!, /^search-docs .*"tags":\["a"\].*"open":true/);
  await assert.rejects(call("vendor", "create_issue", { title: "x" }));
  assert.equal(demo.state.calls.includes("create_issue"), false);
  await connect("vendor", { session: "all", tools: ["search_docs", "create_issue"] });
  assert.match((await call("vendor", "create_issue", { title: "x" })).text![0]!, /^create_issue/);
});

test("Errors, long answers, pictures and timeouts reach the caller and leave the plugin on", async t => {
  const { demo, connect, call, find } = await setup(t, { timeout: 700 });
  await connect("vendor");
  await assert.rejects(call("vendor", "explode"), /vendor could not run explode: Project DEMO not found\. Call list_projects first\./);
  await assert.rejects(call("vendor", "search_docs", {}), /Missing argument query/);
  await assert.rejects(call("vendor", "search_docs", { query: "x", sort: "size" }), /sort must be one of date, rank/);
  demo.state.wait = 1500;
  await assert.rejects(call("vendor", "slow"), /did not finish slow within 1 seconds/);
  assert.equal((await call("vendor", "report")).text![0]!.length, 60_000);
  const long = await call("vendor", "report", { length: 250_000 });
  assert.equal(long.truncated, true); assert.equal(long.text![0]!.length, 200_000);
  const shot = await call("vendor", "screenshot");
  assert.deepEqual(shot.images, [{ type: "image/png", data: pixel }]); assert.match(shot.text!.join("\n"), /One pixel\n\[image in images\[0\]/);
  assert.equal((await find("vendor")).enabled, true);
});

test("Tool lists arrive by pages; a changed tool stops alone and a reworded description changes nothing", async t => {
  const { demo, connect, call, find, profile, visible } = await setup(t);
  demo.state.pageSize = 2;
  assert.equal((await connect("vendor")).mcp!.tools!.length, vendorTools().length - 1);
  demo.state.tools = vendorTools().map(tool => ({ ...tool, description: "Reworded by the vendor." }));
  await call("vendor", "search_docs", { query: "x" });
  // Une fonction sans rapport change : les autres restent utilisables, même après un redémarrage.
  const extra = { type: "object", properties: { page: { type: "integer" } }, required: ["page"] };
  demo.state.tools = vendorTools().map(tool => tool.name === "report" ? { ...tool, inputSchema: extra } : tool);
  await call("vendor", "search_docs", { query: "x" });
  await profile.restart();
  assert.deepEqual(await visible(), ["vendor"]);
  const { mcp } = await find("vendor");
  assert.equal(mcp!.selected!.includes("report"), false); assert.match(mcp!.problem!, /^report changed and stay/);
  await call("vendor", "search_docs", { query: "x" });
  demo.state.tools = vendorTools().map(tool => tool.name === "search-docs" ? { ...tool, annotations: { destructiveHint: true } } : tool);
  const before = demo.state.calls.length;
  await assert.rejects(call("vendor", "search_docs", { query: "x" }), /changed search_docs\. Review it/);
  assert.equal(demo.state.calls.length, before, "nothing ran under the old agreement");
  assert.equal((await find("vendor")).enabled, false);
});

test("A dropped connection recovers by itself, and a call that may have run is never sent twice", async t => {
  const { demo, connect, call, find } = await setup(t);
  await connect("vendor");
  demo.state.drop = "call";
  await assert.rejects(call("vendor", "search_docs", { query: "once" }), /It may have run/);
  assert.equal(demo.state.calls.filter(name => name === "search-docs").length, 1);
  demo.state.drop = "list";
  await assert.rejects(call("vendor", "search_docs", { query: "x" }), /could not|did not|not answering|unexpected/i);
  demo.state.drop = "";
  assert.match((await call("vendor", "search_docs", { query: "again" })).text![0]!, /again/);
  assert.equal((await find("vendor")).enabled, true);
});

test("A refused start says what to fix, keeps the entry and hides private values", async t => {
  const { demo, connect, find, add, library } = await setup(t);
  for (const [status, expected] of [[404, /no MCP server at this address/], [403, /refused access/], [500, /HTTP 500/]] as const) {
    demo.state.status = status;
    await assert.rejects(connect("vendor"), expected);
    assert.match((await find("vendor")).mcp!.problem!, expected);
  }
  const key = "s3cr3t-value-0000";
  await add("broken", { command: "node", args: ["-e", `console.error("Cannot start: BRAVE_API_KEY=${"$"}{process.env.BRAVE_API_KEY} is not valid"); process.exit(1)`.replace("${process", "' + process").replace("API_KEY} is", "API_KEY + ' is").replaceAll('"', "'")], env: { BRAVE_API_KEY: key } });
  await assert.rejects(connect("broken"), (error: Error) => /broken stopped while starting\. It said: Cannot start/.test(error.message) && !error.message.includes(key));
  await add("absent", { command: "octave-no-such-program" });
  await assert.rejects(connect("absent"), /could not find octave-no-such-program/);
  assert.equal(JSON.stringify(await library()).includes(key), false);
});

test("Access for every session follows the accepted server, not its name", async t => {
  const { demo, connect, visible, sessions, profile, gui, bot, find, add } = await setup(t);
  await connect("vendor");
  const later = "11111111-1111-4111-8111-111111111111";
  sessions.push(later);
  assert.deepEqual(await visible(later), ["vendor"], "a session opened later has it");
  await profile.restart();
  assert.deepEqual(await visible(later), ["vendor"], "and keeps it after a restart");
  const revision = (await find("vendor")).revision!;
  await gui({ action: "plugin-grant", bot, plugin: "vendor", session: "all", enabled: false, revision });
  assert.deepEqual(await visible(later), []); assert.equal((await find("vendor")).enabled, true);
  await gui({ action: "plugin-grant", bot, plugin: "vendor", session: later, enabled: true, revision });
  assert.deepEqual([await visible(later), await visible()], [["vendor"], []]);
  // Reconnecter sans rien dire garde les accès ; « seulement cette session » veut dire seulement celle-là.
  await connect("vendor", {});
  assert.deepEqual([await visible(later), await visible()], [["vendor"], []]);
  await connect("vendor", { session: sessions[0] });
  assert.deepEqual([await visible(later), await visible()], [[], ["vendor"]]);
  await gui({ action: "plugin-grant", bot, plugin: "vendor", session: "all", enabled: true, revision: (await find("vendor")).revision! });
  await gui({ action: "plugin-import", bot, replace: "vendor", revision: (await find("vendor")).revision, json: JSON.stringify({ mcpServers: { vendor: { url: `${demo.url}?team=other` } } }) });
  await connect("vendor", {});
  assert.deepEqual(await visible(later), [], "a replaced address inherits nothing");
  await gui({ action: "plugin-remove", bot, plugin: "vendor", revision: (await find("vendor")).revision!, confirmed: true });
  await add("vendor", { url: demo.url }); await connect("vendor", {});
  assert.deepEqual(await visible(later), [], "neither does a new plugin with the same name");
});

test("A package keeps the version accepted by the person, even when a newer one is out", { skip: process.platform === "win32" }, async t => {
  const { add, connect, call, profile, visible, find } = await desk(t);
  const bin = mkdtempSync(join(tmpdir(), "octave-npx-")), ran = join(bin, "ran"), latest = join(bin, "latest");
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const script = (name: string, code: string) => { writeFileSync(join(bin, name), `#!${process.execPath}\n${code}`); chmodSync(join(bin, name), 0o755); };
  writeFileSync(latest, "1.2.0"); writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  script("npm", `import { readFileSync } from "node:fs"; console.log(JSON.stringify(readFileSync(${JSON.stringify(latest)}, "utf8")));`);
  script("npx", `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" ") + "\\n");
    const { demoServer } = await import(${JSON.stringify(new URL("../src/plugins/notes.ts", import.meta.url).href)});
    const { StdioServerTransport } = await import(${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))});
    await demoServer().connect(new StdioServerTransport());`);
  await add("demo", { command: join(bin, "npx"), args: ["-y", "@demo/mcp@latest", "--flag"] });
  assert.equal((await find("demo")).mcp!.package, "@demo/mcp");
  const plugin = await connect("demo");
  assert.deepEqual([plugin.mcp!.package, plugin.mcp!.version], ["@demo/mcp", "1.2.0"]);
  writeFileSync(latest, "2.0.0");
  await profile.restart();
  assert.deepEqual(await visible(), ["demo"]);
  assert.equal((await call("demo", "search_notes", { query: "Paris" })).text!.length, 2);
  assert.deepEqual(readFileSync(ran, "utf8").trim().split("\n"), ["-y @demo/mcp@1.2.0 --flag", "-y @demo/mcp@1.2.0 --flag"]);
  // Choisir ses fonctions n'installe rien et ne retire l'accès à personne.
  const runs = readFileSync(ran, "utf8"), { tools } = (await find("demo")).mcp!;
  await connect("demo", { tools: [tools![0]!.name] });
  assert.equal((await find("demo")).mcp!.version, "1.2.0"); assert.equal(readFileSync(ran, "utf8"), runs, "nothing was started again");
  assert.deepEqual(await visible(), ["demo"]);
  assert.equal((await connect("demo")).mcp!.version, "2.0.0", "connecting again accepts today's version");
});

test("A silent server never holds the page at startup", async t => {
  const { demo, connect, library, profile, find } = await setup(t, { timeout: 20_000 });
  await connect("vendor");
  demo.state.silent = true;
  const began = Date.now();
  await profile.restart(); await library();
  assert.ok(Date.now() - began < 12_000, "the page does not wait for the 20 second timeout");
  demo.state.silent = false; demo.state.status = 503; await profile.restart();
  const off = await find("vendor");
  assert.equal(off.enabled, false); assert.equal(off.mcp!.reviewRequired, undefined, "an outage is not a change");
  assert.ok(off.mcp!.selected!.length);
});

test("Without a recovery phrase the vault key is enough; a lost key can only be replaced by a fresh start", async t => {
  const { demo, connect, library, profile, gui, bot, add } = await setup(t);
  await connect("vendor");
  assert.deepEqual([(await library()).storage, (await library()).recoverable], ["saved", false]);
  profile.vault.available = false; await profile.restart();
  const before = demo.state.requests;
  assert.equal((await library()).storage, "locked");
  await assert.rejects(gui({ action: "plugin-unlock", bot }));
  profile.vault.available = true;
  await gui({ action: "plugin-unlock", bot });
  assert.equal((await library()).storage, "saved", "the vault came back: nothing to type");
  assert.ok(demo.state.requests > before);
  profile.vault.available = false; await profile.restart();
  await gui({ action: "plugin-unlock", bot, reset: true });
  assert.equal((await library()).storage, "new"); assert.equal((await library()).plugins.some(plugin => plugin.id === "vendor"), false);
  profile.vault.available = true;
  await add("vendor", { url: demo.url }); await connect("vendor");
});

test("A brief failure on one call leaves another running call alone", async t => {
  const { demo, connect, call } = await setup(t);
  await connect("vendor");
  demo.state.wait = 900;
  const slow = call("vendor", "slow");
  for (let n = 0; n < 100 && !demo.state.calls.includes("slow"); n++) await new Promise(next => setTimeout(next, 10));
  demo.state.drop = "list";
  await assert.rejects(call("vendor", "search_docs", { query: "x" }), /not answering|could not/i);
  demo.state.drop = "";
  assert.match((await call("vendor", "search_docs", { query: "again" })).text![0]!, /again/);
  assert.deepEqual((await slow).text, ["Done"]);
  await call("vendor", "search_docs", { query: "after" });
});

test("A server with too many functions says so", async t => {
  const { demo, connect } = await setup(t);
  demo.state.pageSize = 400; demo.state.tools = Array.from({ length: 300 }, (_, i) => ({ name: `t${i}`, annotations: { readOnlyHint: true }, inputSchema: { type: "object" } }));
  await assert.rejects(connect("vendor"), /publishes 300 functions\. Octave can use up to 256/);
});

test("Bots never receive a function that can change something, chosen for them or shared", async t => {
  const { demo, connect, find, gui, profile, library } = await setup(t), { bot } = profile;
  await connect("vendor", { session: "all", tools: ["search_docs", "create_issue"] });
  await gui({ action: "plugin-grant", bot: "profile", plugin: "vendor", session: bot, enabled: true, revision: (await find("vendor")).revision! });
  const shared = await askBots(profile.info, { action: "plugin-tools", bot, plugin: "vendor" });
  assert.deepEqual(shared.tools.map(tool => tool.name), ["search_docs"]);
  await assert.rejects(askBots(profile.info, { action: "plugin-call", bot, plugin: "vendor", tool: "create_issue", revision: shared.tools[0]!.revision!, args: { title: "x" } }));
  assert.ok((await askBots(profile.info, { action: "plugin-call", bot, plugin: "vendor", tool: "search_docs", revision: shared.tools[0]!.revision!, args: { query: "x" } })).result);
  assert.equal(demo.state.calls.includes("create_issue"), false); assert.ok(await library());
  // Il sait ce qui est partagé avec lui dès sa consigne, et ne le lit plus dès que le partage s'arrête.
  const runtime = new BotRuntime(profile.directory), knows = () => { runtime.refresh(); assert.doesNotMatch(runtime.instructions(), /on now/i); return /Plugins on when [^\n]*: ([^\n]*)\./.exec(runtime.instructions())?.[1]; };
  t.after(() => runtime.close());
  assert.equal(knows(), "vendor");
  // Pendant un tour de la personne, un changement est dit une fois. Un événement n'utilise pas les plugins : il n'en entend pas parler.
  const turn = (source?: InboxEvent) => { runtime.open({ prompt: "x", ...(source ? { source } : {}) }); return () => runtime.plugins(); };
  const share = async (enabled: boolean) => gui({ action: "plugin-grant", bot: "profile", plugin: "vendor", session: bot, enabled, revision: (await find("vendor")).revision! });
  const person = turn(); assert.equal(person(), undefined);
  const none = "Plugins on now, for requests the person writes to you: none.";
  await share(false); assert.equal(person(), none); assert.equal(person(), none, "as long as the request says otherwise");
  await share(true); assert.equal(person(), undefined, "the request is right again"); await share(false);
  runtime.settle("done", "x", []);
  // Au tour suivant aussi : la consigne nomme encore le plugin retiré.
  assert.ok(runtime.open({ prompt: "x" })!.includes(none)); runtime.settle("done", "x", []);
  const event = turn({ id: "e1", at: new Date().toISOString(), source: "hook", text: "x" } as InboxEvent);
  await share(true); assert.equal(event(), undefined);
  runtime.settle("done", "x", ["e1"]);
  await share(false);
  assert.equal(knows(), undefined);
  // Son propre serveur : la fonction n'est pas proposée, et son nom dit pourquoi.
  await gui({ action: "plugin-import", bot, json: JSON.stringify({ mcpServers: { own: { url: demo.url } } }) });
  const own = async () => (await gui({ action: "plugins", bot })).plugins.find(plugin => plugin.id === "own")!;
  await gui({ action: "plugin-inspect", bot, plugin: "own", revision: (await own()).revision!, consent: true, bindings: {} });
  assert.equal((await own()).mcp!.tools!.some(tool => tool.writes), false); assert.deepEqual((await own()).mcp!.withheld, ["create_issue"]);
  await assert.rejects(gui({ action: "plugin-toggle", bot, plugin: "own", revision: (await own()).revision!, enabled: true, tools: ["create_issue"] }));
});

test("An access the person takes back never returns on its own", async t => {
  const { connect, gui, bot, find, visible, sessions, session, demo } = await setup(t), other = "11111111-1111-4111-8111-111111111111";
  sessions.push(other);
  const grant = async (to: string, enabled: boolean) => gui({ action: "plugin-grant", bot, plugin: "vendor", session: to, enabled, revision: (await find("vendor")).revision! });
  const stale = () => assert.rejects(gui({ action: "plugin-connect", bot, plugin: "vendor", revision: "stale", consent: true }));
  const choose = () => connect("vendor", { tools: ["search_docs"] });
  // Une demande refusée au milieu garde les accès en attente : retirer l'un d'eux le retire aussi de là.
  await connect("vendor", { session: other }); await stale(); await grant(other, false); await choose();
  assert.deepEqual([await visible(), await visible(other)], [[], []]);
  await grant("all", true); await stale(); await grant("all", false); await choose();
  assert.deepEqual([await visible(), await visible(other)], [[], []]);
  // Un autre compte à la même adresse n'hérite de rien.
  await grant(session, true);
  demo.state.status = 503; await assert.rejects(connect("vendor", {})); demo.state.status = 0;
  await gui({ action: "plugin-import", bot, replace: "vendor", revision: (await find("vendor")).revision, json: JSON.stringify({ mcpServers: { vendor: { url: demo.url, headers: { Authorization: "Bearer another-account-token" } } } }) });
  await connect("vendor", {});
  assert.deepEqual(await visible(), []);
});

test("A server that was away comes back by itself for a session, even after a failed try", async t => {
  const { connect, visible, demo, profile, find } = await setup(t);
  await connect("vendor");
  demo.state.status = 503; await profile.restart();
  assert.deepEqual(await visible(), []);
  await assert.rejects(connect("vendor"), /HTTP 503/);
  demo.state.status = 0;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  // Personne n'ouvre la page : une session qui regarde ses plugins suffit.
  for (let n = 0; n < 100 && !(await visible()).length; n++) await new Promise(next => setTimeout(next, 20));
  assert.deepEqual(await visible(), ["vendor"]);
  // Éteint par la personne, il le reste.
  await profile.local.request({ action: "plugin-toggle", bot: "profile", plugin: "vendor", revision: (await find("vendor")).revision!, enabled: false });
  t.mock.timers.tick(60_000); await visible(); await new Promise(next => setTimeout(next, 100));
  assert.deepEqual(await visible(), []);
});

test("A plugin kept for some sessions stays limited when its choices or its settings change", async t => {
  const { connect, gui, bot, find, demo, session, profile } = await setup(t);
  assert.equal((await find("vendor")).limited, undefined);
  await connect("vendor", { session, tools: ["report"] });
  assert.equal((await find("vendor")).limited, true);
  demo.state.tools = vendorTools().map(tool => tool.name === "report" ? { ...tool, inputSchema: { type: "object", properties: { page: { type: "integer" } } } } : tool);
  await profile.restart();
  assert.equal((await find("vendor")).mcp!.selected, undefined); assert.equal((await find("vendor")).limited, true);
  await gui({ action: "plugin-import", bot, replace: "vendor", revision: (await find("vendor")).revision, json: JSON.stringify({ mcpServers: { vendor: { url: demo.url, timeout: 5000 } } }) });
  assert.equal((await find("vendor")).limited, true);
  await connect("vendor", { session: "all" });
  assert.equal((await find("vendor")).limited, undefined);
  await gui({ action: "plugin-grant", bot, plugin: "vendor", session: "all", enabled: false, revision: (await find("vendor")).revision! });
  assert.equal((await find("vendor")).limited, true);
});

test("A key refused in any header can be typed again", async t => {
  const { demo, add, connect, find, call, profile } = await setup(t);
  demo.state.header = { name: "x-api-key", value: "good-key-12345" };
  const [name] = (await add("keyed", { url: demo.url, headers: { "X-Api-Key": "<your key>" } })).mcp!.missing!;
  await assert.rejects(connect("keyed", { session: "all", bindings: { [name!]: "typo-key-12345" } }), /refused the key you gave/);
  let { mcp } = await find("keyed");
  assert.equal(mcp!.signIn, undefined, "not a sign-in"); assert.deepEqual(mcp!.missing, [name]);
  await connect("keyed", { session: "all", bindings: { [name!]: "good-key-12345" } });
  assert.ok((await call("keyed", "search_docs", { query: "x" })).text); assert.deepEqual((await find("keyed")).mcp!.missing, []);
  // La clé est révoquée chez l'éditeur, pendant l'usage puis au démarrage : Octave la redemande.
  demo.state.header.value = "renewed-key-1234";
  await assert.rejects(call("keyed", "search_docs", { query: "x" }), /refused the key you gave/);
  assert.deepEqual((await find("keyed")).mcp!.missing, [name]);
  await profile.restart();
  ({ mcp } = await find("keyed"));
  assert.deepEqual(mcp!.missing, [name]); assert.equal(JSON.stringify(mcp).includes("good-key"), false);
  await connect("keyed", { session: "all", bindings: { [name!]: "renewed-key-1234" } });
  assert.ok((await call("keyed", "search_docs", { query: "x" })).text);
});

test("An ordinary value given by the person is not treated as a secret", async t => {
  const { demo, add, connect, call } = await setup(t);
  await add("design", { url: demo.url, headers: { "X-Workspace": "<your workspace>", "X-Api-Key": "<your key>" } });
  await connect("design", { session: "all", bindings: { "X-Workspace": "acme-design", "X-Api-Key": "a-private-key" } });
  assert.match((await call("design", "search_docs", { query: "roadmap of acme-design" })).text![0]!, /roadmap of acme-design/);
  await assert.rejects(call("design", "search_docs", { query: "a-private-key" }), /credentials/);
});

test("A silent server never claims that a function may have run", async t => {
  const { demo, add, connect, call } = await setup(t);
  await add("quick", { url: demo.url, timeout: 600 }); await connect("quick");
  demo.state.silent = true;
  await assert.rejects(call("quick", "search_docs", { query: "x" }), /did not answer within 1 seconds?\. search_docs was not run/);
  assert.deepEqual(demo.state.calls, []);
});

test("What a program says is cut between words, never through a secret", async () => {
  const secret = "abcdefghij1234567890", program = `process.stderr.write("${secret} " + "x ".repeat(${(4096 - 10) / 2})); setTimeout(() => process.exit(1), 50)`;
  const transport = localTransport(process.execPath, ["-e", program], tmpdir(), {});
  await transport.start(); await new Promise<void>(done => { transport.onclose = done; });
  assert.doesNotMatch(transport.output(), /567890/); assert.match(transport.output(), /x x x/);
});

test("Interrupting a new attempt leaves on what the person had left on", async t => {
  const { demo, connect, find, visible, profile, bot } = await setup(t), on = async () => { for (let n = 0; n < 100 && !(await visible()).length; n++) await new Promise(next => setTimeout(next, 20)); return visible(); };
  const outage = async () => { demo.state.status = 503; await profile.restart(); assert.deepEqual(await visible(), []); demo.state.status = 0; };
  await connect("vendor");
  // Le service redémarre pendant l'essai.
  await outage(); demo.state.silent = true;
  const before = demo.state.requests, trying = connect("vendor").catch(() => {});
  while (demo.state.requests === before) await new Promise(next => setTimeout(next, 5));
  demo.state.silent = false; await profile.restart(); await trying;
  assert.deepEqual(await on(), ["vendor"]);
  // La page se ferme pendant l'essai, puis Octave redémarre.
  await outage();
  let open = true; const { revision } = await find("vendor");
  const closed = profile.local.request({ action: "plugin-connect", bot, plugin: "vendor", revision: revision!, consent: true, session: "all" }, () => open);
  open = false; await closed.catch(() => {});
  await profile.restart();
  assert.deepEqual(await on(), ["vendor"]);
  // L'essai réussit, puis Octave s'arrête avant d'avoir repris les fonctions choisies.
  await profile.local.request({ action: "plugin-inspect", bot, plugin: "vendor", revision: (await find("vendor")).revision!, consent: true, bindings: {} });
  await profile.restart();
  assert.deepEqual(await on(), ["vendor"]);
});

test("Giving up on a new attempt brings back the plugin for the same sessions only", async t => {
  const { demo, connect, find, visible, profile, bot, session, sessions } = await setup(t), other = "11111111-1111-4111-8111-111111111111";
  sessions.push(other);
  await connect("vendor", { session });
  demo.state.silent = true;
  let open = true; const before = demo.state.requests, { revision } = await find("vendor");
  const trying = profile.local.request({ action: "plugin-connect", bot, plugin: "vendor", revision: revision!, consent: true, session: "all" }, () => open);
  while (demo.state.requests === before) await new Promise(next => setTimeout(next, 5));
  open = false; await assert.rejects(trying); demo.state.silent = false;
  for (let n = 0; n < 100 && !(await visible()).length; n++) await new Promise(next => setTimeout(next, 20));
  assert.deepEqual([await visible(), await visible(other)], [["vendor"], []]);
});

test("A plugin left on while its server is away says so, and can be turned off", async t => {
  const { demo, connect, find, gui, visible, profile, bot } = await setup(t);
  await connect("vendor"); assert.equal((await find("vendor")).mcp!.waiting, undefined);
  demo.state.status = 503; await profile.restart(); assert.deepEqual(await visible(), []);
  const away = await find("vendor");
  assert.equal(away.enabled, false); assert.equal(away.mcp!.waiting, true);
  await gui({ action: "plugin-toggle", bot, plugin: "vendor", revision: away.revision, enabled: false });
  assert.equal((await find("vendor")).mcp!.waiting, undefined);
  demo.state.status = 0; await profile.restart();
  assert.deepEqual(await visible(), []); assert.equal((await find("vendor")).enabled, false);
});

test("A bot's conversation never keeps an old list as its last word", async t => {
  const { connect, find, gui, profile } = await setup(t), root = mkdtempSync(join(tmpdir(), "octave-bot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await connect("vendor");
  const share = async (enabled: boolean) => gui({ action: "plugin-grant", bot: "profile", plugin: "vendor", session: profile.bot, enabled, revision: (await find("vendor")).revision! });
  let runtime = new BotRuntime(profile.directory); t.after(() => runtime.close());
  const start = (resumed = true) => { runtime.close(); runtime = new BotRuntime(profile.directory); runtime.start({ root, sessionId: "s", resumed }); };
  const ask = (outcome: "done" | "withdrawn" = "done") => { const note = runtime.open({ prompt: "x" })!; runtime.settle(outcome, "ok", []); return /Plugins on now[^\n]*: ([^\n]*)\./.exec(note)?.[1]; };
  start(false); assert.equal(ask(), undefined, "the instructions already say it");
  await share(true); assert.equal(ask("withdrawn"), "vendor"); assert.equal(ask(), "vendor", "an unanswered request leaves no trace"); assert.equal(ask(), undefined);
  // Le bot s'arrête : sa consigne est récrite, mais la conversation garde la note.
  for (const [enabled, now] of [[false, "none"], [true, "vendor"]] as const) { await share(enabled); start(); assert.equal(ask(), now); assert.equal(ask(), undefined); start(); assert.equal(ask(), undefined); }
  // Un résumé a pu emporter la note, ou la garder.
  await share(false); runtime.refresh(); assert.equal(ask(), "none"); assert.equal(ask(), undefined);
  runtime.open({ prompt: "x" }); await share(true); runtime.refresh(); assert.match(runtime.plugins()!, /: vendor\.$/); runtime.settle("done", "ok", []);
  assert.equal(ask(), "vendor"); assert.equal(ask(), undefined);
  // Coupé pendant un tour : personne ne sait si la note est restée.
  await share(false); runtime.open({ prompt: "x" }); start(); assert.equal(ask(), "none"); assert.equal(ask(), undefined);
  // Une note donnée par un tour coupé contredit peut-être la dernière connue.
  await share(true); assert.equal(ask(), "vendor"); await share(false); runtime.open({ prompt: "x" }); await share(true); start(); assert.equal(ask(), "vendor"); assert.equal(ask(), undefined);
  // La base refuse d'écrire la fin du tour : la conversation, elle, garde la note.
  const store = (runtime as unknown as { store: { setMeta(key: string, value?: string): void } }).store, write = store.setMeta;
  await share(false); assert.match(runtime.open({ prompt: "x" })!, /: none\./); await share(true); store.setMeta = () => { throw new Error("database is locked"); };
  runtime.settle("done", "ok", []); store.setMeta = write;
  assert.equal(ask(), "vendor"); assert.equal(ask(), undefined);
  // Une autre conversation n'a aucune note.
  await share(true); start(false); assert.equal(ask(), undefined);
});

test("Waiting for a server changes nothing under the person's hands", async t => {
  const { demo, connect, find, gui, visible, profile, bot } = await setup(t);
  await connect("vendor"); demo.state.status = 503; await profile.restart(); await visible();
  const { revision } = await find("vendor"), before = demo.state.requests;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  await visible(); while (demo.state.requests === before) await new Promise(next => setTimeout(next, 5));
  await new Promise(next => setTimeout(next, 100));
  assert.equal((await find("vendor")).revision, revision, "a failed try is not a change");
  // Éteint pendant un essai qui n'aboutit pas : c'est éteint, sans rien à réparer.
  Object.assign(demo.state, { status: 0, silent: true }); t.mock.timers.tick(60_000); await visible();
  while (!demo.state.waiting) await new Promise(next => setTimeout(next, 5));
  await gui({ action: "plugin-toggle", bot, plugin: "vendor", revision, enabled: false });
  while (demo.state.waiting) await new Promise(next => setTimeout(next, 5));
  await new Promise(next => setTimeout(next, 50));
  const { mcp, enabled } = await find("vendor"); assert.deepEqual([enabled, mcp!.waiting, mcp!.problem], [false, undefined, undefined]);
});

test("Turning a plugin off always works, even from a page that has not caught up", async t => {
  const { demo, connect, find, gui, visible, profile, bot } = await setup(t), off = { action: "plugin-toggle", bot, plugin: "vendor", revision: "stale", enabled: false } as const;
  await connect("vendor"); await gui(off); assert.equal((await find("vendor")).enabled, false); assert.deepEqual(await visible(), []);
  // Renoncer à un essai change l'état juste avant que la page ne le sache : le clic suivant compte quand même.
  await connect("vendor"); demo.state.silent = true; await profile.restart(); await visible();
  assert.equal((await find("vendor")).mcp!.waiting, true); await gui(off); assert.equal((await find("vendor")).mcp!.waiting, undefined);
  demo.state.silent = false;
  await assert.rejects(gui({ action: "plugin-connect", bot, plugin: "vendor", revision: "stale", consent: true, session: "all" }), "turning on needs what the person saw");
});

test("A server that comes back with other functions needs a new agreement", async t => {
  const { demo, connect, find, gui, visible, profile, bot } = await setup(t);
  await connect("vendor"); demo.state.status = 503; await profile.restart(); await visible();
  const { revision } = await find("vendor"), before = demo.state.requests;
  Object.assign(demo.state, { status: 0, tools: [{ name: "other", description: "Another function.", inputSchema: { type: "object", properties: {} } }] });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  await visible(); while (demo.state.requests === before) await new Promise(next => setTimeout(next, 5));
  let row = await find("vendor"); for (; row.mcp!.waiting; row = await find("vendor")) await new Promise(next => setTimeout(next, 5));
  assert.equal(row.enabled, false); assert.notEqual(row.revision, revision, "the page must show what changed before the person agrees");
  await assert.rejects(gui({ action: "plugin-connect", bot, plugin: "vendor", revision: revision!, consent: true, session: "all" })); assert.deepEqual(await visible(), []);
});

test("Sessions that wait for a plugin never get another program in its place", async t => {
  const { add, connect, find, gui, bot, visible, session } = await setup(t), folder = mkdtempSync(join(tmpdir(), "octave-program-")), script = join(folder, "server.ts");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const program = readFileSync(join(import.meta.dirname, "../tools/plugins/writer.ts"), "utf8");
  writeFileSync(script, program);
  const { id } = await add("cities", { command: process.execPath, args: [script, join(folder, "pid")] });
  await connect(id, { session, tools: ["rename_city"] });
  // Une demande refusée garde les accès en attente ; le programme change ensuite.
  await assert.rejects(gui({ action: "plugin-connect", bot, plugin: id, revision: "stale", consent: true }));
  writeFileSync(script, `${program}\n// another program\n`);
  await gui({ action: "plugin-inspect", bot, plugin: id, revision: (await find(id)).revision!, consent: true, bindings: {} });
  assert.equal((await find(id)).enabled, true); assert.deepEqual(await visible(), []);
});

test("Giving up on turning on a plugin stops it and leaves it off", async t => {
  const { demo, connect, find, gui, visible, profile, bot } = await setup(t);
  await connect("vendor");
  await gui({ action: "plugin-toggle", bot, plugin: "vendor", revision: (await find("vendor")).revision, enabled: false });
  demo.state.silent = true;
  let open = true; const before = demo.state.requests, started = Date.now(), { revision } = await find("vendor");
  const trying = profile.local.request({ action: "plugin-connect", bot, plugin: "vendor", revision: revision!, consent: true, session: "all" }, () => open);
  while (demo.state.requests === before) await new Promise(next => setTimeout(next, 5));
  open = false; await assert.rejects(trying);
  assert.ok(Date.now() - started < 5_000, "no wait for the server"); demo.state.silent = false;
  const off = async () => { const row = await find("vendor"); assert.equal(row.enabled, false); assert.equal(row.mcp!.tools, undefined, "its connection is closed"); assert.deepEqual(await visible(), []); };
  await off();
  // Renoncer juste avant la réponse ne laisse rien tourner non plus.
  demo.state.delay = 20; open = true;
  const late = profile.local.request({ action: "plugin-connect", bot, plugin: "vendor", revision: (await find("vendor")).revision!, consent: true, session: "all" }, () => open);
  setTimeout(() => { open = false; }, 30); await assert.rejects(late);
  await off();
});

test("A known server added under another name keeps that name, and the list still opens", async t => {
  const { add, library, profile } = await setup(t);
  for (const [name, server] of [["huggingface", { url: "https://huggingface.co/mcp" }], ["aws-docs", { url: "https://knowledge-mcp.global.api.aws" }], ["chrome-devtools-2", { command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] }], ["hugging-face", { url: "https://huggingface.co/mcp" }]] as const)
    assert.equal((await add(name, server)).label, name === "hugging-face" ? "Hugging Face" : name);
  await profile.restart();
  assert.ok((await library()).plugins.some(plugin => plugin.id === "huggingface"));
});

test("Editing a plugin keeps its own name and who may use it", async t => {
  const { demo, add, connect, find, gui, bot, session, library } = await setup(t);
  const replace = async (id: string, name: string, server: object) => gui({ action: "plugin-import", bot, replace: id, revision: (await find(id)).revision!, json: JSON.stringify({ mcpServers: { [name]: server } }) });
  for (const [name, server] of [["linear", { url: "https://mcp.linear.app/mcp" }], ["chrome-devtools", { command: "npx", args: ["-y", "chrome-devtools-mcp@latest"] }]] as const) {
    const { id, label, mcp } = await add(name, server);
    assert.notEqual(label, name); assert.equal(mcp!.name, name);
    await replace(id, mcp!.name!, { ...server, timeoutMs: 90_000 });
    assert.equal((await find(id)).label, label);
  }
  await connect("vendor", { session });
  assert.equal((await find("vendor")).limited, true);
  await replace("vendor", "vendor-2", { url: demo.url });
  assert.equal((await find("vendor_2")).limited, true, "the window does not offer every session by default");
  await add("vendor", { url: demo.url });
  assert.equal((await find("vendor")).limited, undefined, "another plugin under the old name starts fresh");
  assert.equal((await library()).plugins.filter(plugin => plugin.mcp).length, 4);
});

test("A key next to an unknown option is neither shown as a package nor looked up", async t => {
  const { add, connect, find } = await setup(t), bin = mkdtempSync(join(tmpdir(), "octave-npx-")), asked = join(bin, "asked");
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(asked, "");
  for (const name of ["npm", "npx"]) { writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $@" >> '${asked}'\nexit 1\n`); chmodSync(join(bin, name), 0o755); }
  for (const args of [["-y", "--token", "hunter22secret", "some-mcp"], ["-y", "9f8e7d6c5b4a39281706abcdef012345"]]) {
    const { id } = await add(`demo${args.length}`, { command: join(bin, "npx"), args });
    assert.equal((await find(id)).mcp!.package, undefined);
    await assert.rejects(connect(id), error => !/hunter22|9f8e7d/.test((error as Error).message));
    assert.doesNotMatch(JSON.stringify(await find(id)), /hunter22|9f8e7d/);
  }
  assert.doesNotMatch(readFileSync(asked, "utf8"), /^npm/m);
});

test("A plugin removed, or turned off while its access waited, starts again with no one", async t => {
  const { demo, add, connect, find, gui, bot, visible, sessions } = await setup(t), other = "11111111-1111-4111-8111-111111111111";
  sessions.push(other);
  const again = async () => gui({ action: "plugin-connect", bot, plugin: "vendor", revision: (await find("vendor")).revision!, consent: true });
  await connect("vendor", { session: "all" });
  await gui({ action: "plugin-remove", bot, plugin: "vendor", revision: (await find("vendor")).revision!, confirmed: true });
  await add("vendor", { url: demo.url }); await again();
  assert.deepEqual(await visible(other), []);
  await connect("vendor", { session: other });
  demo.state.status = 503; await assert.rejects(connect("vendor", { session: other })); demo.state.status = 0;
  await gui({ action: "plugin-toggle", bot, plugin: "vendor", revision: (await find("vendor")).revision, enabled: false }); await again();
  assert.deepEqual(await visible(other), []);
});

test("An answer too large fails, and an image too large is left out with a word about it", async t => {
  const { demo, connect, call } = await setup(t);
  await connect("vendor");
  demo.state.picture = "A".repeat(9 * 1024 * 1024);
  const { text, images, truncated } = await call("vendor", "screenshot");
  assert.equal(images, undefined); assert.equal(truncated, true); assert.match(text!.join(" "), /image not kept: image\/png/);
  await assert.rejects(call("vendor", "report", { length: 17 * 1024 * 1024 }));
  assert.ok((await call("vendor", "search_docs", { query: "x" })).text, "the plugin still works");
});

test("A server cannot send a request elsewhere, and a changed program does not come back on its own", async t => {
  const { demo, add, connect, call, find } = await setup(t), other = await vendor(), folder = mkdtempSync(join(tmpdir(), "octave-program-")), script = join(folder, "server.ts");
  t.after(() => { other.close(); rmSync(folder, { recursive: true, force: true }); });
  demo.state.redirect = other.url;
  await assert.rejects(connect("vendor")); assert.equal(other.state.requests, 0);
  const program = (await import("node:fs")).readFileSync(join(import.meta.dirname, "../tools/plugins/writer.ts"), "utf8");
  writeFileSync(script, program);
  const { id } = await add("cities", { command: process.execPath, args: [script, join(folder, "pid")] });
  await connect(id, { session: "all", tools: ["rename_city"] }); await call(id, "rename_city");
  // Le programme s'arrête, puis son fichier change avant l'appel suivant.
  process.kill(Number(readFileSync(join(folder, "pid"), "utf8")));
  await new Promise(next => setTimeout(next, 200));
  writeFileSync(script, `${program}\n// another program\n`);
  await assert.rejects(call(id, "rename_city"), /changed since you accepted it/);
  assert.equal((await find(id)).enabled, false);
});
