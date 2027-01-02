import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { BotRequest, BotReply } from "../gui/bot-contract.ts";
import { askBots } from "../gui/server/service-client.ts";
import { offlineProfile } from "../tools/plugins/profile.ts";
import { queryPlugin } from "../src/plugins/agent.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeJira } from "../tools/plugins/jira-fixture.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const bot = "profile" as const, plugin = "jira";
async function setup(t: test.TestContext) {
  const session = randomUUID(), other = randomUUID();
  const profile = await offlineProfile(undefined, () => [session, other]);
  const fake = fakeJira(), { state } = fake;
  t.after(async () => { try { await profile.close(); } finally { fake.close(); } });
  const gui = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => profile.local.request(request) as Promise<BotReply<A>>;
  const view = async () => (await gui({ action: "plugins", bot })).plugins.find(p => p.id === plugin)!;
  await gui({ action: "plugin-install", bot, plugin });
  const action = "plugin-jira";
  const begin = async () => {
    const revision = (await view()).revision!;
    const start = { action, bot, revision, operation: "connect", confirmed: true } as const;
    await assert.rejects(askBots(profile.info, start));
    const { attempt } = await gui(start);
    assert.ok(attempt);
    const poll = async (wait: "launch" | "done") => {
      for (let count = 0; count < 500; count++) {
        const result = await gui({ action, bot, revision, operation: "poll", attempt });
        if (result[wait]) return result;
        await sleep(20);
      }
      throw new Error("Local sign-in timed out");
    };
    const cancel = () => gui({ action, bot, revision, operation: "cancel", attempt });
    const { launch } = await poll("launch");
    assert.match(launch!, /^http:\/\/127\.0\.0\.1:\d+\/start\/[\w-]+$/);
    const open = () => fetch(launch!, { redirect: "manual" });
    const callback = fake.callback((await open()).headers.get("location")!);
    assert.equal((await open()).status, 400);
    return { callback, cancel, complete: async () => {
      assert.equal((await fetch(callback)).status, 200);
      await poll("done");
    } };
  };
  const toggle = async (enabled: boolean) => gui({ action: "plugin-toggle", bot, plugin, revision: (await view()).revision!, enabled });
  const connect = async () => { await (await begin()).complete(); await toggle(true); };
  const disconnect = async () => gui({ action, bot, revision: (await view()).revision!, operation: "disconnect", confirmed: true });
  const grant = async (enabled: boolean) => gui({ action: "plugin-grant", plugin, bot, session, revision: (await view()).revision!, enabled });
  const tools = async () => (await askBots(profile.info, { action: "plugin-tools", bot, plugin, session })).tools;
  return { state, session, other, profile, gui, view, begin, connect, disconnect, toggle, grant, tools };
}

test("Jira Cloud requires separate installation, browser consent and session grants", async t => {
  const { state, gui, view, begin, toggle, grant, session, other, profile, tools, disconnect } = await setup(t);
  const installed = await view();
  assert.equal(installed.enabled, false); assert.equal(state.registered, 0);
  await assert.rejects(toggle(true)); await assert.rejects(grant(true));
  const { callback, complete } = await begin();
  // Une page en retard ne peut pas éteindre ce qui n'est pas encore allumé : la connexion en cours doit pouvoir finir.
  await assert.rejects(gui({ action: "plugin-toggle", bot, plugin, enabled: false, revision: "stale" }));
  for (const url of [callback + "&code=duplicate", callback + "&iss=other", callback.replace("state=", "state=bad"), callback.replace("callback?", "other?")]) {
    assert.equal((await fetch(url)).status, 400);
  }
  assert.equal(state.access, "");
  await complete();
  await assert.rejects(fetch(callback));
  assert.equal((await view()).enabled, false); assert.match((await view()).account!, /octave-demo\.atlassian\.net/);
  assert.deepEqual(state.calls, ["getAccessibleAtlassianResources", "atlassianUserInfo", "searchJiraIssuesUsingJql"]);
  for (const file of ["library.db", "jira/plugins.enc"]) assert.ok(!readFileSync(join(profile.settings, "plugins", file)).includes("demo-private-"));
  assert.doesNotMatch(JSON.stringify(await view()), /demo-private-|demo:42|demo-code/);
  await assert.rejects(gui({ action: "plugin-toggle", bot, plugin, enabled: true, revision: installed.revision }));
  await toggle(true); await gui({ action: "plugin-toggle", bot, plugin, enabled: false, revision: installed.revision }); assert.equal((await view()).enabled, false, "turning off always works");
  await toggle(true); await assert.rejects(tools());
  await assert.rejects(gui({ action: "plugin-grant", bot, session: profile.bot, plugin, revision: (await view()).revision!, enabled: true }));
  await grant(true);
  assert.deepEqual((await askBots(profile.info, { action: "plugins", bot, session: other })).plugins, []);
  const cards = await queryPlugin({ type: "plugins.discover" }, () => ({ profile: profile.settings, target: { bot, session },
    signal: new AbortController().signal, allowed: () => true }));
  assert.match(JSON.stringify(cards), /await plugins.jira.get_issue\(key='TEAM-42'\)/);
  assert.doesNotMatch(JSON.stringify(cards), /Untrusted label|demo-private|octave-demo/);
  const approved = await tools(); assert.deepEqual(approved.map(t => t.name), ["my_open_issues", "get_issue"]);
  const call = { action: "plugin-call", bot, plugin, session, tool: "get_issue", revision: approved[1]!.revision!, args: { key: "TEAM-42" } } as const;
  for (const args of [{ key: "TEAM-42", cloudId: "other" }, { key: "TEAM-42 OR 1=1" }, { jql: "anything" }]) await assert.rejects(askBots(profile.info, { ...call, args }));
  await assert.rejects(askBots(profile.info, { ...call, tool: "executeWrite" }));
  assert.equal(state.calls.length, 3);
  const answer = (await askBots(profile.info, call)).result;
  assert.equal(answer.untrusted, true); assert.match(answer.text![0]!, /Keep drafts/);
  await grant(false); await grant(true); await assert.rejects(askBots(profile.info, call));
  await profile.restart(); await assert.rejects(tools());
  assert.equal((await view()).enabled, false); assert.equal(state.registered, 1);
  await toggle(true); await grant(true);
  await disconnect(); await assert.rejects(tools());
  assert.equal(profile.vault.size, 0); assert.deepEqual(state.revoked.sort(), [state.access, state.refresh]);
  await gui({ action: "plugin-install", bot, plugin, remove: true }); assert.equal(await view(), undefined);
});

test("Jira fails closed before reading data or sharing a rejected connection", async t => {
  const { profile, state, begin, view, toggle } = await setup(t);
  profile.vault.available = false;
  await assert.rejects(begin(), /vault/); assert.equal(state.registered, 0);
  profile.vault.available = true;
  for (const fault of ["issuer", "endpoint"]) {
    state.fault = fault;
    await assert.rejects(begin(), /start sign-in/);
    assert.equal(state.registered, 0);
  }
  state.fault = "";
  const { cancel, callback } = await begin(); await cancel();
  await assert.rejects(fetch(callback)); assert.equal(profile.vault.size, 0);
  state.fault = "rejected-revoke";
  await assert.rejects((await begin()).complete(), /Also revoke access/);
  for (const [fault, told] of [["write", /Sign-in declined/], ["schema", /Atlassian changed/], ["sites", /2 sites.*only one/], ["two-urls", /2 sites/], ["no-site", /no Jira site/], ["stale", /refused to search.*connect again/],
    ["denied", /refused to search/], ["broken", /refused to search/], ["plain", /could not read.*your open issues/]] as const) {
    state.fault = fault; state.calls = []; state.revoked = [];
    await assert.rejects((await begin()).complete(), told);
    assert.equal((await view()).account, undefined); await assert.rejects(toggle(true));
    assert.deepEqual(state.revoked.sort(), [state.access, state.refresh]);
    if (!["denied", "broken", "stale", "plain"].includes(fault)) assert.ok(!state.calls.includes("searchJiraIssuesUsingJql"));
    assert.equal(profile.vault.size, 0);
  }
  state.fault = "";
  // Une panne ou un refus du serveur n'est pas une réponse illisible : le geste à faire n'est pas le même.
  for (const [status, told] of [[401, /refused this connection/], [403, /refused this connection/], [429, /limiting requests/], [503, /having a problem/]] as const) {
    state.status = status; await assert.rejects((await begin()).complete(), told);
  }
  assert.equal((await view()).account, undefined);
});

test("Jira connects an ordinary person, whatever their name or site address", async t => {
  const { state, begin, view, disconnect } = await setup(t);
  for (const [name, url, structured] of [["\u0639\u0644\u06cc\u200c\u0631\u0636\u0627", "https://octave-demo.jira.com", false], ["Ada \u{1f469}\u200d\u{1f4bb}", "https://octave-demo.atlassian.net/", true]] as const) {
    Object.assign(state, { name, url, structured });
    await (await begin()).complete();
    assert.equal((await view()).account, `${name} · ${structured ? "octave-demo.atlassian.net" : "octave-demo.jira.com"}`);
    await disconnect();
  }
});

test("Jira CLI: rotating refresh, identity and schema binding, no credentials, revocation in flight", async t => {
  const { profile, gui, session, state, connect, grant, tools, disconnect, view } = await setup(t);
  state.expires = 30; await connect(); state.expires = 3600;
  await grant(true);
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, ["bin/octave.ts", "plugins", "jira", ...args], {
    timeout: 10_000, env: { PATH: process.env.PATH, HOME: profile.settings, HARNESS_AUTH_DIR: profile.settings, OCTAVE_PLUGIN_SESSION: session },
  })).stdout;
  const search = await cli("my_open_issues"); assert.match(search, /TEAM-42/);
  assert.equal(state.refreshed, 1); assert.doesNotMatch(search, /demo-private|octave-demo|demo:42/);
  const detail = await cli("get_issue", "--key", "TEAM-42");
  assert.match(detail, /Keep drafts/); assert.doesNotMatch(detail + search, /extra-private/);
  state.fault = "wrong";
  await assert.rejects(cli("get_issue", "--key", "TEAM-42"));
  state.fault = "";
  await assert.rejects(gui({ action: "plugin-install", bot, plugin, remove: true }));
  const call = async () => askBots(profile.info, { action: "plugin-call", bot, session, plugin,
    tool: "my_open_issues", revision: (await tools())[0]!.revision!, args: {} });
  state.account = "another"; state.calls = [];
  await assert.rejects(call(), /no longer the one you connected/); assert.ok(!state.calls.includes("searchJiraIssuesUsingJql"));
  state.account = "demo:42";
  for (const fault of ["schema", "echo", "plain", "overflow"]) {
    state.fault = fault; await assert.rejects(call(), error => !String(error).includes("demo-private") && /could not read|changed the Jira functions/.test(String(error)));
  }
  state.fault = ""; state.delay = 300; state.calls = [];
  const request = assert.rejects(call());
  for (let n = 0; n < 100 && state.calls.length < 3; n++) await sleep(10);
  assert.equal(state.calls.length, 3); await grant(false); await request;
  state.fault = "revoke";
  await assert.rejects(disconnect(), /Disconnected locally/);
  assert.equal((await view()).account, undefined); assert.equal(profile.vault.size, 0);
  assert.deepEqual(state.revoked.sort(), [state.access, state.refresh]);
});

test("Jira reads what Atlassian really sends, in every known shape", async t => {
  const { profile, session, state, connect, grant, tools } = await setup(t);
  await connect(); await grant(true);
  const [search, read] = await tools();
  const call = async (tool: typeof search, args: Record<string, string> = {}) =>
    (await askBots(profile.info, { action: "plugin-call", bot, session, plugin, tool: tool!.name, revision: tool!.revision!, args })).result.text!.join("\n");
  for (const flat of [false, true]) {
    state.flat = flat;
    assert.match(await call(search), /^TEAM-42 · Improve offline mode\nIn progress$/);
    assert.match(await call(read, { key: "TEAM-42" }), /Keep drafts/);
  }
  state.flat = false; state.remaining = 5;
  assert.match(await call(search), /TEAM-42[\s\S]*More of your open issues match/);
  // Un ticket ordinaire : émoji composé, retours à la ligne de Windows, espace invisible. Un secret collé dedans est masqué, pas le ticket.
  state.summary = "Fix \u{1f469}\u200d\u{1f4bb} login\u200b"; state.notes = "\r\n\r\nSteps\u202e\u{e0069}\u{e0067}\u2060\u200c\u200d\u200c\npassword: hunter2-demo";
  assert.match(await call(search), /Fix \u{1f469}\u200d\u{1f4bb} login\n/u);
  const ticket = await call(read, { key: "TEAM-42" });
  assert.match(ticket, /Steps\npassword: \[REDACTED\]/); assert.doesNotMatch(ticket, /hunter2|\r|(?!\u200d\u{1f4bb})\p{Cf}|mcp-app-v2/u);
  state.fault = "denied"; await assert.rejects(call(read, { key: "TEAM-9999" }), /did not return TEAM-9999.*connect it again/);
  state.fault = "plain"; await assert.rejects(call(search), /could not read/);
  state.fault = ""; state.status = 401; await assert.rejects(call(search), /refused this connection/);
});

test("A profile import named jira is never an Atlassian connection", async t => {
  const { profile, state, gui, view } = await setup(t);
  await gui({ action: "plugin-install", bot, plugin, remove: true });
  const json = JSON.stringify({ servers: { jira: { url: "https://other.invalid/mcp" } } });
  await gui({ action: "plugin-import", bot, json, phrase: "test only, never a credential" });
  await profile.restart();
  assert.equal((await view()).mcp?.url, "https://other.invalid/mcp");
  await assert.rejects(gui({ action: "plugin-install", bot, plugin }));
  await assert.rejects(gui({ action: "plugin-jira", bot, operation: "connect", confirmed: true, revision: (await view()).revision! }));
  assert.equal(state.registered, 0);
});
