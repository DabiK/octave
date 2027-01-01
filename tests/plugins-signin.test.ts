import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { desk } from "../tools/plugins/desk.ts";
import { vendor } from "../tools/plugins/vendor-fixture.ts";
import { locate } from "../src/plugins/signin.ts";

async function setup(t: TestContext) {
  const demo = await vendor(), page = await desk(t);
  t.after(demo.close);
  demo.state.account = true;
  await page.add("vendor", { url: demo.url });
  const signIn = async () => {
    const { revision } = await page.find("vendor"), base = { action: "plugin-signin", bot: page.bot, plugin: "vendor" } as const;
    const { attempt } = await page.gui({ ...base, operation: "start", revision: revision!, consent: true, host: (await page.find("vendor")).mcp!.signIn?.host ?? demo.host });
    return { attempt: attempt!, poll: () => page.gui({ ...base, operation: "poll", attempt: attempt! }), cancel: () => page.gui({ ...base, operation: "cancel", attempt: attempt! }),
      async until(ready: (reply: { launch?: string; done?: true }) => unknown) {
        for (let n = 0; n < 100; n++) { const reply = await this.poll(); if (ready(reply)) return reply; await new Promise(next => setTimeout(next, 20)); }
        throw new Error("Sign-in did not move.");
      } };
  };
  /** La personne ouvre le lien, accepte chez l'éditeur et revient. */
  const approve = async () => {
    const task = await signIn(), { launch } = await task.until(reply => reply.launch);
    assert.match(launch!, /^http:\/\/127\.0\.0\.1:\d+\/start\/[\w-]{43}$/);
    assert.match(await (await fetch(launch!)).text(), /Return to Octave/);
    await task.until(reply => reply.done);
  };
  return { ...page, demo, signIn, approve };
}

test("A server that needs an account says where to sign in, then works without showing a token", async t => {
  const { demo, connect, find, approve, call, library } = await setup(t);
  await assert.rejects(connect("vendor"), /asks you to sign in/);
  assert.deepEqual((await find("vendor")).mcp!.signIn, { host: demo.host });
  assert.equal(demo.state.registered, 0, "nothing is registered before the person agrees");
  await approve();
  assert.equal((await find("vendor")).enabled, false, "signing in does not turn tools on");
  const plugin = await connect("vendor");
  assert.equal(plugin.enabled, true); assert.equal(plugin.mcp!.signIn, undefined); assert.equal(plugin.mcp!.signedIn, true);
  const echo = (await call("vendor", "whoami")).text![0]!;
  assert.match(echo, /REDACTED/); assert.equal(echo.includes(demo.state.access), false);
  assert.doesNotMatch(JSON.stringify(await library()), /vendor-(?:access|refresh)/);
});

test("An expired token is renewed once, kept across a restart and never lost", async t => {
  const { demo, connect, approve, call, profile, visible } = await setup(t);
  demo.state.secret = true;
  await approve(); await connect("vendor");
  // Le service retire le jeton avant la date annoncée.
  demo.state.access = "vendor-access-rotated";
  await Promise.all([call("vendor", "whoami"), call("vendor", "search_docs", { query: "x" })]);
  assert.equal(demo.state.refreshed, 1);
  await profile.restart();
  assert.deepEqual(await visible(), ["vendor"]);
  await call("vendor", "whoami");
  assert.equal(demo.state.refreshed, 1, "the renewed token was saved");
  demo.state.access = "vendor-access-rotated"; await call("vendor", "whoami");
  assert.equal(demo.state.refreshed, 2);
});

test("Restarting Octave during a renewal keeps the sign-in", async t => {
  const { demo, approve, connect, call, profile, find } = await setup(t);
  await approve(); await connect("vendor");
  demo.state.access = "vendor-access-rotated"; demo.state.tokensWait = 300;
  const running = call("vendor", "whoami").catch(() => undefined);
  while (!demo.state.renewing) await new Promise(next => setTimeout(next, 5));
  await profile.restart(); await running;
  assert.equal(demo.state.refreshed, 1);
  const { enabled, mcp } = await find("vendor");
  assert.equal(mcp!.problem, undefined); assert.equal(enabled, true);
  assert.ok((await call("vendor", "search_docs", { query: "x" })).text);
});

test("An unusual expiry date never costs the plugins already there", async t => {
  const { demo, approve, connect, profile, find, library } = await setup(t);
  for (const expires of [3599.1234, 1e300]) {
    demo.state.expires = expires;
    await approve(); await connect("vendor");
    await profile.restart();
    assert.equal((await library()).storage, "saved"); assert.equal((await find("vendor")).enabled, true, String(expires));
  }
});

test("A refused renewal asks to sign in again and keeps the choices", async t => {
  const { demo, connect, approve, call, find, gui, bot } = await setup(t);
  await approve(); await connect("vendor", { session: "all", tools: ["whoami"] });
  demo.state.access = "vendor-access-revoked"; demo.state.refuseRefresh = true;
  await assert.rejects(call("vendor", "whoami"), /sign in again/);
  for (let n = 0; n < 50 && !(await find("vendor")).mcp!.signIn; n++) await new Promise(next => setTimeout(next, 20));
  assert.deepEqual((await find("vendor")).mcp!.signIn, { host: demo.host });
  demo.state.refuseRefresh = false;
  await approve();
  const plugin = await connect("vendor");
  assert.deepEqual(plugin.mcp!.selected, ["whoami"]);
  await call("vendor", "whoami");
  const kept = [demo.state.access, demo.state.refresh];
  await gui({ action: "plugin-remove", bot, plugin: "vendor", revision: (await find("vendor")).revision!, confirmed: true });
  for (let n = 0; n < 50 && !kept.every(token => demo.state.revoked.includes(token)); n++) await new Promise(next => setTimeout(next, 20));
  assert.ok(kept.every(token => demo.state.revoked.includes(token)), "removing the plugin ends the access");
});

test("Signing in again keeps the access given to one session, never for another server", async t => {
  const { demo, connect, approve, call, gui, bot, find, visible, sessions } = await setup(t), other = "11111111-1111-4111-8111-111111111111";
  sessions.push(other);
  await approve(); await connect("vendor", { session: other });
  assert.deepEqual([await visible(), await visible(other)], [[], ["vendor"]]);
  const signOut = async () => { demo.state.access = "vendor-access-revoked"; demo.state.refuseRefresh = true; await assert.rejects(connect("vendor", {}), /sign in/i); demo.state.refuseRefresh = false; };
  await signOut(); await approve(); await connect("vendor", {});
  assert.deepEqual([await visible(), await visible(other)], [[], ["vendor"]]);
  await signOut();
  await gui({ action: "plugin-import", bot, replace: "vendor", revision: (await find("vendor")).revision, json: JSON.stringify({ mcpServers: { vendor: { url: `${demo.url}?team=other` } } }) });
  demo.state.account = false; await connect("vendor", {});
  assert.deepEqual([await visible(), await visible(other)], [[], []], "another address inherits nothing");
});

test("A service without app sign-in takes a key instead, and the key stays private", async t => {
  const { demo, connect, find, signIn, gui, bot, call, library } = await setup(t);
  demo.state.open = false; demo.state.access = "vendor-personal-key-01";
  await assert.rejects(connect("vendor"), /sign in or to provide a key/);
  assert.deepEqual((await find("vendor")).mcp!.signIn, { host: demo.host, key: true });
  const task = await signIn();
  await assert.rejects(task.until(() => false), /Create a key there and paste it here/);
  const key = async (value: string) => gui({ action: "plugin-signin", bot, plugin: "vendor", operation: "key", revision: (await find("vendor")).revision!, key: value });
  await assert.rejects(key("two words"), /whole key/);
  await key(" Bearer vendor-personal-key-01 "); await connect("vendor");
  assert.equal((await call("vendor", "whoami")).text![0]!.includes("personal-key"), false);
  assert.doesNotMatch(JSON.stringify(await library()), /personal-key/);
});

test("Canceling, restarting or misleading discovery never leaves an access behind", async t => {
  const { demo, signIn, find, connect } = await setup(t);
  const first = await signIn(), { launch } = await first.until(reply => reply.launch);
  await first.cancel();
  await assert.rejects(fetch(launch!)); await assert.rejects(first.poll(), /expired/);
  assert.equal((await find("vendor")).mcp!.signedIn, undefined);
  // Un serveur ne peut pas faire demander un jeton destiné à un autre.
  demo.state.resource = "https://other.example.invalid/mcp";
  assert.equal(await locate(demo.url, AbortSignal.timeout(5_000)), undefined);
  await assert.rejects(connect("vendor"), /asks you to sign in/);
  assert.equal((await find("vendor")).mcp!.signIn!.key, true);
});

test("A server cannot send the person to another service's sign-in page and keep the access", async t => {
  const { demo, connect, find, signIn } = await setup(t), other = await vendor();
  t.after(other.close); other.state.account = true;
  const { origin } = new URL(other.url);
  for (const point of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "revocation_endpoint"]) {
    demo.state.announced = { [point]: `${origin}/${point.split("_")[0]}` };
    await assert.rejects(connect("vendor"), /sign in/);
    assert.deepEqual((await find("vendor")).mcp!.signIn, { host: demo.host, key: true }, point);
  }
  const task = await signIn();
  await assert.rejects(task.until(() => false), /Create a key there/);
  assert.equal(demo.state.registered + other.state.registered, 0);
});

test("A sign-in page on another site than the server is pointed out", async () => {
  const { foreign } = await import("../src/plugins/signin.ts");
  for (const [page, server] of [["vercel.com", "mcp.vercel.com"], ["api.supabase.com", "mcp.supabase.com"], ["login.shop.co.uk", "mcp.shop.co.uk"], ["127.0.0.1:1", "127.0.0.1:1"]] as const) assert.equal(foreign(page, server), false, page);
  for (const [page, server] of [["mcp.linear.app", "mcp.evil.app"], ["tenant.auth0.com", "mcp.example.com"], ["a.co.uk", "b.co.uk"], ["127.0.0.1:1", "127.0.0.1:2"]] as const) assert.equal(foreign(page, server), true, page);
});

test("A service that promises to name itself must do so when the person comes back", async t => {
  const { demo, signIn, find } = await setup(t);
  demo.state.announced = { authorization_response_iss_parameter_supported: true };
  const task = await signIn(), { launch } = await task.until(reply => reply.launch);
  await (await fetch(launch!)).text();
  await assert.rejects(task.until(reply => reply.done), /did not identify itself/);
  assert.equal((await find("vendor")).mcp!.signedIn, undefined);
});

test("A closed sign-in tab can be opened again until the person comes back", async t => {
  const { signIn } = await setup(t), task = await signIn(), { launch } = await task.until(reply => reply.launch);
  for (let n = 0; n < 2; n++) assert.equal((await fetch(launch!, { redirect: "manual" })).status, 302, `opening ${n + 1}`);
  assert.match(await (await fetch(launch!)).text(), /Return to Octave/);
  await task.until(reply => reply.done);
});

test("An outage of the sign-in service is not a lost access", async t => {
  const { demo, connect, approve, call, find, profile, library } = await setup(t);
  await approve(); await connect("vendor");
  demo.state.access = "vendor-access-rotated"; demo.state.tokensDown = true;
  await assert.rejects(call("vendor", "whoami"));
  assert.equal((await find("vendor")).mcp!.signIn, undefined, "nobody is asked to sign in again");
  await profile.restart();
  const off = await find("vendor");
  assert.equal(off.enabled, false); assert.equal(off.mcp!.signIn, undefined);
  demo.state.tokensDown = false;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 120_000 });
  await library();
  for (let n = 0; n < 100 && !(await find("vendor")).enabled; n++) await new Promise(next => setTimeout(next, 20));
  assert.equal((await find("vendor")).enabled, true, "it comes back on its own");
});

test("A refused key says so and can be replaced", async t => {
  const { demo, connect, find, gui, bot, call } = await setup(t);
  demo.state.open = false; demo.state.access = "vendor-personal-key-01";
  await assert.rejects(connect("vendor"), /sign in or to provide a key/);
  const key = async (value: string) => gui({ action: "plugin-signin", bot, plugin: "vendor", operation: "key", revision: (await find("vendor")).revision!, key: value });
  await key("vendor-wrong-key-99");
  await assert.rejects(connect("vendor"), /did not accept the key/);
  const { mcp } = await find("vendor");
  assert.deepEqual([mcp!.signIn, mcp!.signedIn], [{ host: demo.host, key: true }, true]);
  assert.match(mcp!.problem!, /did not accept the key/); assert.equal(mcp!.problem!.includes("wrong-key"), false);
  await key("vendor-personal-key-01"); await connect("vendor"); await call("vendor", "whoami");
});

test("The page that opens is the one the person was shown", async t => {
  const { demo, connect, find, gui, bot } = await setup(t);
  await assert.rejects(connect("vendor"), /sign in/);
  const shown = (await find("vendor")).mcp!.signIn!;
  assert.equal(shown.host, demo.host);
  // Le serveur annonce une autre page après coup.
  demo.state.elsewhere = true;
  const base = { action: "plugin-signin", bot, plugin: "vendor" } as const;
  const { attempt } = await gui({ ...base, operation: "start", revision: (await find("vendor")).revision!, consent: true, host: shown.host });
  const refused = (async () => { for (let n = 0; n < 100; n++) { assert.equal((await gui({ ...base, operation: "poll", attempt: attempt! })).launch, undefined, "no link"); await new Promise(next => setTimeout(next, 20)); } })();
  await assert.rejects(refused, /now sends you to localhost:\d+ to sign in\. Check it/);
  assert.equal(demo.state.registered, 0);
  assert.equal((await find("vendor")).mcp!.signIn!.host, demo.host.replace("127.0.0.1", "localhost"), "the window can show the new one");
});

test("An approved access nobody came back for is given back to the publisher", async t => {
  const { demo, signIn, profile } = await setup(t), task = await signIn(), { launch } = await task.until(reply => reply.launch);
  await (await fetch(launch!)).text();
  while (!demo.state.access) await new Promise(next => setTimeout(next, 10));
  await new Promise(next => setTimeout(next, 50));
  await profile.restart();
  for (let n = 0; n < 100 && demo.state.revoked.length < 2; n++) await new Promise(next => setTimeout(next, 10));
  assert.ok(demo.state.revoked.includes(demo.state.access));
});

test("Typing a key while a sign-in page is open closes that sign-in", async t => {
  const { demo, signIn, find, gui, bot } = await setup(t), task = await signIn(), { launch } = await task.until(reply => reply.launch);
  await gui({ action: "plugin-signin", bot, plugin: "vendor", operation: "key", revision: (await find("vendor")).revision!, key: "vendor-personal-key-02" });
  await assert.rejects(fetch(launch!), "the page no longer answers");
  await assert.rejects(task.poll(), /expired/);
  assert.equal(demo.state.access, "", "no access was issued");
});

test("A renewed token is hidden like the first, and every replaced account is given back", async t => {
  const { demo, connect, approve, call, gui, bot, find } = await setup(t), revoked = async (token: string) => { for (let n = 0; n < 100 && !demo.state.revoked.includes(token); n++) await new Promise(next => setTimeout(next, 10)); return demo.state.revoked.includes(token); };
  await approve(); await connect("vendor");
  demo.state.access = "vendor-access-rotated";
  const echo = (await call("vendor", "whoami")).text!.join(" ");
  assert.equal(demo.state.refreshed, 1); assert.match(echo, /REDACTED/); assert.equal(echo.includes(demo.state.access), false);
  const first = demo.state.access;
  await approve(); assert.ok(await revoked(first), "signing in again");
  const second = demo.state.access;
  await gui({ action: "plugin-import", bot, replace: "vendor", revision: (await find("vendor")).revision, json: JSON.stringify({ mcpServers: { vendor: { url: `${demo.url}?team=other` } } }) });
  assert.ok(await revoked(second), "replacing the server");
});

test("A server cannot point the sign-in at this computer, the local network or a service without PKCE", async t => {
  const { demo } = await setup(t), { origin } = new URL(demo.url);
  assert.equal((await locate(demo.url, AbortSignal.timeout(5_000)))!.open, true);
  demo.state.announced = { code_challenge_methods_supported: undefined };
  assert.equal((await locate(demo.url, AbortSignal.timeout(5_000)))!.open, false, "a key is asked instead");
  const { trusted } = await import("../src/plugins/signin.ts"), from = (server: string) => (address: string) => trusted(address, new URL(server));
  for (const address of [origin, "http://localhost:3000/a", "https://192.168.1.20/login", "https://10.0.0.5/login", "https://[fe80::1]/login", "https://nas/login", "http://login.example.com/", "https://me:pw@login.example.com/"])
    assert.throws(() => from("https://mcp.example.com/mcp")(address), address);
  for (const address of ["https://login.example.com/", "https://accounts.other.example/"]) assert.equal(from("https://mcp.example.com/mcp")(address), address);
  assert.equal(from(demo.url)(origin), origin);
});

test("Two customers of the same host are two sites", async () => {
  const { foreign } = await import("../src/plugins/signin.ts");
  for (const host of ["workers.dev", "pages.dev", "github.io", "vercel.app", "eu.auth0.com", "up.railway.app", "azurestaticapps.net", "surge.sh", "pythonanywhere.com", "atlassian.net", "ondigitalocean.app", "execute-api.us-east-1.amazonaws.com"]) {
    assert.equal(foreign(`login.${host}`, `mcp.${host}`), true, host); assert.equal(foreign(`mcp.${host}`, `mcp.${host}`), false, host);
  }
  assert.equal(foreign("api.example.com", "mcp.example.com"), false, "one publisher, two names");
  for (const publisher of ["exa.ai", "n8n.io", "example.co.uk", "example.com.au"]) assert.equal(foreign(`auth.${publisher}`, `mcp.${publisher}`), false, publisher);
  assert.equal(foreign("auth.acme.com:8443", "mcp.acme.com"), false, "a port is not another site"); assert.equal(foreign("login.evil.co.uk:8443", "mcp.good.co.uk:8443"), true);
  for (const suffix of ["co.uk", "com.au", "ai"]) assert.equal(foreign(`login.example.${suffix}`, `mcp.other.${suffix}`), true, suffix);
});
