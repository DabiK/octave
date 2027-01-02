import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { desk } from "../tools/plugins/desk.ts";
import { fakeGoogle, giveGoogleApp, googleClient, scopesOf } from "../tools/plugins/google-fixture.ts";
import { TestVault } from "../tools/plugins/test-vault.ts";
import { popular } from "../src/plugins/catalog.ts";
import { ProfilePlugins } from "../src/plugins/profile.ts";

const addresses = { google_gmail: "https://gmailmcp.googleapis.com/mcp/v1", google_drive: "https://drivemcp.googleapis.com/mcp/v1", google_calendar: "https://calendarmcp.googleapis.com/mcp/v1" };
type Id = keyof typeof addresses;
async function setup(t: TestContext, { app = true } = {}) {
  const google = fakeGoogle(), page = await desk(t);
  t.after(google.close);
  if (app) giveGoogleApp(page.profile.settings);
  const { gui, bot, find } = page;
  /** Comme le bouton de Discover : la ligne du catalogue, collée telle quelle. */
  const add = async (id: Id) => { await gui({ action: "plugin-import", bot, json: popular.find(item => item.paste.includes(addresses[id]))!.paste }); return find(id); };
  const start = async (id: Id) => {
    const base = { action: "plugin-signin", bot, plugin: id } as const;
    const { attempt } = await gui({ ...base, operation: "start", revision: (await find(id)).revision!, consent: true, host: "accounts.google.com" });
    return async (ready: (reply: { launch?: string; done?: true }) => unknown) => {
      for (let n = 0; n < 100; n++) { const reply = await gui({ ...base, operation: "poll", attempt: attempt! }); if (ready(reply)) return reply; await new Promise(next => setTimeout(next, 20)); }
      throw new Error("Sign-in did not move.");
    };
  };
  const approve = async (id: Id, answer?: "refuse") => { const until = await start(id), { launch } = await until(reply => reply.launch); await google.approve(launch!, answer); await until(reply => reply.done); };
  return { ...page, google, add, start, approve, ready: async (id: Id) => { await add(id); await approve(id); return page.connect(id); } };
}

test("Google plugins ask for an account first, then only what each one needs", async t => {
  const { google, add, connect, find, approve, library } = await setup(t);
  assert.equal((await library()).google, true);
  for (const [id, scopes] of Object.entries({ google_gmail: scopesOf("gmail.readonly", "gmail.compose"), google_drive: scopesOf("drive.readonly"), google_calendar: scopesOf("calendar.calendarlist.readonly", "calendar.events.readonly") }) as [Id, string[]][]) {
    await add(id); google.state.requests = [];
    // Google donne sa liste sans compte : le plugin ne doit pas paraître prêt pour autant.
    await assert.rejects(connect(id), /Sign in to Google/);
    assert.deepEqual((await find(id)).mcp!.signIn, { host: "accounts.google.com" });
    assert.deepEqual(google.state.requests, [], "nothing is contacted before the person signs in");
    await approve(id);
    const { asked } = google.state;
    assert.deepEqual(asked.get("scope")!.split(" "), scopes);
    assert.deepEqual(["client_id", "response_type", "code_challenge_method", "access_type", "prompt"].map(name => asked.get(name)), [googleClient.id, "code", "S256", "offline", "consent"]);
    assert.match(asked.get("redirect_uri")!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.equal(asked.has("resource"), false);
    const { enabled, mcp } = await connect(id);
    assert.equal(enabled, true); assert.equal(mcp!.signedIn, true); assert.equal(mcp!.signIn, undefined);
  }
});

test("Gmail reads by itself, writes drafts only when chosen and never sends", async t => {
  const { google, ready, call, connect, profile, library } = await setup(t), plugin = await ready("google_gmail");
  assert.equal(plugin.label, "Gmail");
  assert.deepEqual(plugin.mcp!.selected!.toSorted(), ["get_draft", "get_message", "get_thread", "list_drafts", "list_labels", "search_threads"]);
  assert.deepEqual(plugin.mcp!.tools!.filter(tool => tool.writes).map(tool => tool.name), ["create_draft", "update_draft"]);
  const text = (await call("google_gmail", "search_threads", { query: "is:unread" })).text!.join(" ");
  assert.match(text, /search_threads .*is:unread/); assert.equal(text.includes(google.state.access), false, "the access never reaches the agent");
  await assert.rejects(call("google_gmail", "create_draft", { subject: "Hi" }));
  await connect("google_gmail", { session: "all", tools: [...plugin.mcp!.selected!, "create_draft"] });
  await call("google_gmail", "create_draft", { subject: "Hi" });
  assert.deepEqual(google.state.calls, ["search_threads", "create_draft"]);
  // Ni la page, ni les fichiers du profil ne montrent la clé de l'app ou les jetons.
  const shown = JSON.stringify(await library()), files = readdirSync(join(profile.settings, "plugins")).map(name => readFileSync(join(profile.settings, "plugins", name), "latin1")).join("\n");
  for (const secret of [googleClient.secret, google.state.access, google.state.refresh]) { assert.equal(shown.includes(secret), false); assert.equal(files.includes(secret), false); }
});

test("A pasted Google address gives no more than the plugin of the catalogue", async t => {
  const { gui, bot, find, approve, connect } = await setup(t);
  await gui({ action: "plugin-import", bot, json: JSON.stringify({ mcpServers: { mail: { url: addresses.google_gmail, allowedTools: ["search_threads", "send_message"] } } }) });
  await approve("mail" as Id);
  const { mcp } = await connect("mail");
  assert.deepEqual(mcp!.tools!.map(tool => tool.name), ["search_threads"]);
  assert.equal((await find("mail")).label, "mail");
});

test("Someone who brings their own Google token keeps every function, with writes off", async t => {
  const { google, gui, bot, connect, call, find } = await setup(t, { app: false });
  google.accept("ya29.own-demo-token");
  await gui({ action: "plugin-import", bot, json: JSON.stringify({ mcpServers: { mine: { url: addresses.google_gmail, headers: { Authorization: "Bearer ${MY_GOOGLE_TOKEN}" } } } }) });
  const { mcp } = await connect("mine", { session: "all", bindings: { [(await find("mine")).mcp!.missing![0]!]: "ya29.own-demo-token" } });
  assert.ok(mcp!.tools!.some(tool => tool.name === "send_message")); assert.equal(mcp!.selected!.includes("send_message"), false);
  await call("mine", "list_filters");
  assert.deepEqual(google.state.calls, ["list_filters"]);
});

test("A permission left unticked is explained and nothing is kept", async t => {
  const { google, add, approve, find } = await setup(t);
  await add("google_gmail");
  google.state.ticked = scopesOf("gmail.compose");
  await assert.rejects(approve("google_gmail"), /Google did not give Octave every permission.*Tick every box/);
  assert.equal((await find("google_gmail")).mcp!.signedIn, undefined);
  google.state.ticked = undefined;
  await assert.rejects(approve("google_gmail", "refuse"), /declined/);
  await approve("google_gmail");
  assert.equal((await find("google_gmail")).mcp!.signedIn, true);
});

test("The access is renewed each hour, survives a restart and asks again when Google ends it", async t => {
  const { google, ready, call, profile, visible, find } = await setup(t);
  await ready("google_calendar"); google.expire();
  await call("google_calendar", "list_events", { calendarId: "primary" });
  assert.equal(google.state.refreshed, 1);
  // L'accès enregistré se suffit : il continue même si le fichier de l'app n'est plus là.
  rmSync(join(profile.settings, "google-client.json"));
  await profile.restart();
  assert.deepEqual(await visible(), ["google_calendar"]);
  google.expire(); await call("google_calendar", "list_calendars");
  assert.equal(google.state.refreshed, 2);
  giveGoogleApp(profile.settings); google.state.ended = true;
  await assert.rejects(call("google_calendar", "list_calendars"), /sign in again/);
  for (let n = 0; n < 50 && !(await find("google_calendar")).mcp!.signIn; n++) await new Promise(next => setTimeout(next, 20));
  assert.deepEqual((await find("google_calendar")).mcp!.signIn, { host: "accounts.google.com" });
});

test("Removing one Google plugin or signing in again never cuts the others", async t => {
  const { google, ready, approve, connect, call, gui, bot, find } = await setup(t);
  await ready("google_gmail"); await ready("google_drive");
  await approve("google_drive"); await connect("google_drive");
  await gui({ action: "plugin-remove", bot, plugin: "google_drive", revision: (await find("google_drive")).revision!, confirmed: true });
  await new Promise(next => setTimeout(next, 50));
  // Google retire d'un coup tous les accès donnés à une même app : ne jamais le lui demander pour un seul plugin.
  assert.equal(google.state.requests.some(url => url.includes("revoke")), false);
  await call("google_gmail", "search_threads", { query: "x" });
});

test("A refusal from Google is told in its own words", async t => {
  const { google, ready, call, find } = await setup(t);
  await ready("google_drive");
  google.state.refusal = "Drive MCP API has not been used in project 1234 before or it is disabled.";
  await assert.rejects(call("google_drive", "search_files", { query: "x" }), /drivemcp\.googleapis\.com refused this request.*has not been used in project 1234/);
  const { enabled, mcp } = await find("google_drive");
  assert.equal(enabled, true); assert.equal(mcp!.signIn, undefined, "signing in again would not help");
  assert.equal(mcp!.problem, undefined, "one refused file is not a broken plugin");
});

test("A Google API left off in the project is explained when the plugin connects", async t => {
  const { google, add, approve, connect } = await setup(t);
  await add("google_drive"); await approve("google_drive");
  google.state.closed = "Drive MCP API has not been used in project 1234 before or it is disabled.";
  await assert.rejects(connect("google_drive"), /refused access with this sign-in\. It said: Drive MCP API has not been used in project 1234/);
});

test("When Google ends the access, the page says what to do even if the app file is wrong or gone", async t => {
  const { google, ready, call, find, profile, start } = await setup(t), file = join(profile.settings, "google-client.json");
  const waiting = async () => { for (let n = 0; n < 50; n++) { const { signIn } = (await find("google_gmail")).mcp!; if (signIn) return signIn; await new Promise(next => setTimeout(next, 20)); } };
  await ready("google_gmail"); google.state.ended = true;
  writeFileSync(file, "{");
  await assert.rejects(call("google_gmail", "list_labels"), /sign in again/);
  assert.deepEqual(await waiting(), { host: "accounts.google.com" });
  // Le fichier disparaît entre l'affichage du bouton et le clic.
  rmSync(file);
  const until = await start("google_gmail");
  await assert.rejects(until(() => false), /needs its Google app.*google-client\.json/);
});

test("Disconnecting the older Gmail search keeps the plugins of the same Google app", async t => {
  const google = fakeGoogle(), settings = mkdtempSync(join(tmpdir(), "octave-google-")), revoked: string[] = [], bot = "profile" as const;
  const older = { async authorize(clientId: string, clientSecret: string) { return { account: "me@example.test", credentials: JSON.stringify({ clientId, clientSecret, refreshToken: "older" }), cursor: "0" }; },
    async revoke(credentials: string) { revoked.push(JSON.parse(credentials).clientId); } };
  giveGoogleApp(settings);
  const vault = new TestVault(), boot = () => new ProfilePlugins(settings, () => [], () => [], vault, async () => older as never);
  let library = boot();
  t.after(async () => { await library.close(); google.close(); rmSync(settings, { recursive: true, force: true }); });
  const cycle = async (clientId: string) => {
    const { id } = await library.mail.request({ action: "plugin-mail-authorize", bot, clientId, clientSecret: "private-client" }) as { id: string };
    await new Promise(next => setTimeout(next, 20));
    await library.mail.request({ action: "plugin-mail-authorization", bot, id });
    const { connection } = await library.mail.request({ action: "plugin-mail", bot }) as { connection: { revision: string } };
    await library.mail.request({ action: "plugin-mail-disconnect", bot, revision: connection.revision, confirmed: true });
  };
  await cycle(googleClient.id);
  assert.deepEqual(revoked, [googleClient.id], "nothing else uses this app yet");
  const open = () => true, request = async (value: object) => await library.request({ bot, plugin: "google_calendar", ...value } as never, open) as unknown;
  const revision = async () => (await request({ action: "plugins" }) as { plugins: { id: string; revision: string }[] }).plugins.find(plugin => plugin.id === "google_calendar")!.revision;
  await request({ action: "plugin-import", json: popular.find(item => item.id === "google_calendar")!.paste });
  const signing = { action: "plugin-signin", revision: await revision() } as const, step = async (value: object) => await library.signIn({ bot, plugin: "google_calendar", ...signing, ...value } as never);
  const { attempt } = await step({ operation: "start", consent: true, host: "accounts.google.com" });
  let link: string | undefined;
  while (!link) { link = (await step({ operation: "poll", attempt })).launch; await new Promise(next => setTimeout(next, 10)); }
  await google.approve(link);
  while (!(await step({ operation: "poll", attempt })).done) await new Promise(next => setTimeout(next, 10));
  // Google révoque par projet, et le numéro du projet ouvre l'identifiant de chaque client.
  for (const id of [googleClient.id, "1234-second.apps.googleusercontent.com", "99-other.apps.googleusercontent.com"]) await cycle(id);
  assert.deepEqual(revoked, [googleClient.id, "99-other.apps.googleusercontent.com"]);
  // Octave vient de démarrer, puis trousseau fermé : il ne sait pas encore quels plugins partagent ce projet.
  await library.close(); library = boot(); await cycle(googleClient.id);
  await library.close(); vault.available = false; library = boot(); await cycle(googleClient.id);
  assert.equal(revoked.length, 2, "in doubt, nothing is cut");
});

test("Without its Google app, Octave offers nothing it cannot do, and a wrong file says why", async t => {
  const { add, connect, find, library, profile, start, google } = await setup(t, { app: false }), file = join(profile.settings, "google-client.json");
  assert.equal((await library()).google, undefined);
  await add("google_gmail");
  await assert.rejects(connect("google_gmail"), /Sign in to Google/);
  assert.deepEqual((await find("google_gmail")).mcp!.signIn, { host: "gmailmcp.googleapis.com", key: true });
  const wrong = [() => giveGoogleApp(profile.settings, "web"), () => writeFileSync(file, "{"), () => giveGoogleApp(profile.settings, "installed", { ...googleClient, id: "https://evil.example" })];
  for (const write of wrong) {
    write();
    assert.equal((await library()).google, true);
    await assert.rejects(connect("google_gmail"), /google-client\.json is not a Google client for a desktop app/);
    const until = await start("google_gmail");
    await assert.rejects(until(() => false), /google-client\.json is not a Google client for a desktop app/);
  }
  assert.deepEqual(google.state.requests.filter(url => url.includes("oauth2")), []);
});
