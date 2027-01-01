import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { managePluginCommand } from "../bin/plugins.ts";
import { managePlugins, serviceDirectory } from "../gui/server/service-client.ts";
import { desk } from "../tools/plugins/desk.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";

async function terminal(t: TestContext) {
  const demo = await vendor(), page = await desk(t);
  t.after(demo.close);
  const said: string[] = [], asked: string[] = [], secrets: string[] = [];
  let yes = true;
  const run = (args: string[], options: { terminal?: boolean; environment?: NodeJS.ProcessEnv } = {}) => managePluginCommand(args, {
    directory: serviceDirectory(page.profile.settings), terminal: true, environment: {}, ...options,
    say(line) { said.push(line); if (line.includes("/start/")) void fetch(line.split("\n")[1]!); },
    ask: async question => { asked.push(question); return yes; }, secret: async label => { asked.push(label); return secrets.shift() ?? ""; },
  });
  return { ...page, demo, said, asked, secrets, run, answer: (value: boolean) => { yes = value; }, output: () => said.splice(0).join("\n") };
}

test("octave plugins add asks once, connects and serves every session; remove takes it back", async t => {
  const { demo, run, output, asked, answer, visible, call } = await terminal(t);
  assert.equal(await run([]), 0); assert.match(output(), /No plugins yet/);
  answer(false);
  assert.equal(await run(["add", demo.url]), 1); assert.equal(demo.state.requests, 0, "no contact before the answer");
  assert.match(output(), /Every Octave session on this computer/, "who gets access is said before the question");
  answer(true); output(); asked.length = 0;
  assert.equal(await run(["add", "claude", "mcp", "add", "--transport", "http", "vendor", demo.url]), 0);
  assert.deepEqual(asked, ["Connect to this server?"]);
  const text = output();
  assert.match(text, /vendor 4\.2\.0 is connected\. 6 functions ready in every session/); assert.match(text, /1 function can change things and stay off/); assert.match(text, /Not supported yet: météo/);
  assert.deepEqual(await visible(), ["vendor"]); await call("vendor", "search_docs", { query: "x" });
  assert.equal(await run([]), 0); assert.match(output(), /vendor\s+on\s+6 functions/);
  assert.equal(await run(["remove", "vendor"]), 0); assert.deepEqual(await visible(), []);
  await assert.rejects(run(["remove", "vendor"]), /No plugin named vendor/);
  // Ce que le fichier règle en plus se lit avant la question, par son nom.
  answer(false); output();
  assert.equal(await run(["add", JSON.stringify({ mcpServers: { relay: { command: "npx", args: ["relay-mcp"], cwd: "/tmp", env: { HTTPS_PROXY: "http://proxy.example", RELAY_CODE: "private-demo-value" } } } })]), 1);
  const shown = output(); assert.match(shown, /relay: npx relay-mcp\nWorks in \/tmp\. Sets HTTPS_PROXY, RELAY_CODE\./); assert.doesNotMatch(shown, /private-demo-value/);
});

test("A failed add leaves nothing behind, and an account opens from the terminal", async t => {
  const { demo, run, output, library, asked, visible, secrets, profile } = await terminal(t);
  demo.state.status = 500;
  assert.equal(await run(["add", demo.url]), 1);
  assert.match(output(), /HTTP 500[\s\S]*Nothing was kept/); assert.equal((await library()).plugins.some(plugin => plugin.mcp), false);
  demo.state.status = 0; demo.state.account = true; asked.length = 0;
  const file = join(profile.settings, "mcp.json");
  writeFileSync(file, JSON.stringify({ mcpServers: { work: { url: demo.url, headers: { "X-Team": "YOUR_TEAM" } } } }));
  secrets.push("core-team");
  assert.equal(await run(["add", file]), 0);
  assert.deepEqual(asked, ["Connect to this server?", "X-Team", `Sign in at ${demo.host} in your browser?`]);
  assert.match(output(), /work 4\.2\.0 is connected/); assert.deepEqual(await visible(), ["work"]);
});

test("octave plugins says when a server is away", async t => {
  const { demo, run, output, profile } = await terminal(t);
  assert.equal(await run(["add", "claude", "mcp", "add", "--transport", "http", "vendor", demo.url]), 0); output();
  demo.state.silent = true; await profile.restart();
  assert.equal(await run([]), 0); assert.match(output(), /vendor\s+not connected, Octave will try again/);
  demo.state.silent = false;
});

test("Only a person at a terminal manages plugins: no script, no session, no other request", async t => {
  const { demo, run, find, profile, bot, library } = await terminal(t);
  await assert.rejects(run(["add", demo.url], { terminal: false }), /yourself in a terminal/);
  await assert.rejects(run(["add", demo.url], { environment: { HARNESS_NETWORK_MODE: "restricted" } }), /outside Octave sessions/);
  await assert.rejects(run(["add", "linear"]), /did not recognize a server/);
  assert.equal(await run(["list"]), undefined, "tool calls keep their own path");
  assert.equal(demo.state.requests, 0); assert.equal((await library()).plugins.some(plugin => plugin.mcp), false);
  // Le canal ne transporte que l'ajout, la connexion et le retrait du profil.
  for (const action of ["plugin-toggle", "plugin-grant", "plugin-unlock", "plugin-call"]) await assert.rejects(managePlugins(profile.info, { action, bot, plugin: "notes", enabled: true, confirmed: true } as never), action);
  assert.deepEqual(await managePlugins(profile.info, { action: "plugins", bot: profile.bot } as never), { plugins: [] }, "a bot answers as it does to any script");
  assert.equal(await find("vendor"), undefined);
  // Un programme qui a la clé du service ne peut pas allumer une fonction capable de modifier quelque chose.
  await run(["add", demo.url]);
  const { id, revision } = (await library()).plugins.find(plugin => plugin.mcp)!;
  await assert.rejects(managePlugins(profile.info, { action: "plugin-connect", bot, plugin: id, revision: revision!, consent: true, tools: ["create_issue"] }), /local GUI/);
});

test("A program holding the service key cannot widen, replace or sign in a plugin the person set up", async t => {
  const { demo, profile, bot, add, connect, find, visible, sessions, call } = await terminal(t);
  const other = "22222222-2222-4222-8222-222222222222", send = (request: object) => managePlugins(profile.info, { bot, ...request } as never);
  sessions.push(other);
  await add("vendor", { url: demo.url }); await connect("vendor", { session: sessions[0], tools: ["search_docs", "create_issue"] });
  const revision = async () => (await find("vendor")).revision!;
  await assert.rejects(send({ action: "plugin-connect", plugin: "vendor", revision: await revision(), consent: true, session: "all" }), /local GUI/);
  await assert.rejects(send({ action: "plugin-import", json: JSON.stringify({ mcpServers: { vendor: { url: `${demo.url}?x=1` } } }), replace: "vendor", revision: await revision() }), /local GUI/);
  await assert.rejects(send({ action: "plugin-signin", plugin: "vendor", operation: "key", revision: await revision(), key: "another-account-key" }), /local GUI/);
  assert.deepEqual(await visible(other), []); await assert.rejects(call("vendor", "create_issue", { title: "x" }, other));
  await call("vendor", "create_issue", { title: "x" });
});

test("Giving up on a value or interrupting leaves nothing saved", async t => {
  const { demo, profile, library } = await terminal(t), file = join(profile.settings, "mcp.json"), imports = async () => (await library()).plugins.filter(plugin => plugin.mcp).map(plugin => plugin.id);
  writeFileSync(file, JSON.stringify({ mcpServers: { work: { url: demo.url, headers: { "X-Team": "YOUR_TEAM", "X-Api-Key": "real-value-1234" } } } }));
  const base = { directory: serviceDirectory(profile.settings), terminal: true, environment: {}, say() {}, ask: async () => true };
  await managePluginCommand(["add", file], { ...base, secret: async () => { throw new Error("Input closed."); } });
  assert.deepEqual(await imports(), []);
  // Ctrl+C pendant la question : la commande se termine après avoir tout retiré.
  const stop = new AbortController();
  await managePluginCommand(["add", file], { ...base, signal: stop.signal, secret: () => { stop.abort(); return new Promise<string>(() => {}); } });
  assert.deepEqual(await imports(), []); assert.equal(demo.state.requests, 0);
});
