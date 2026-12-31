import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MailReplies } from "../gui/plugin-mail-contract.ts";
import type { Gmail } from "../gui/server/bot-integrations.ts";
import { createBotsClient } from "../gui/src/protocol/bots.ts";
import { keepAccess } from "../src/bot/access.ts";
import { BotStore } from "../src/bot/store.ts";
import { ProfileMail } from "../src/plugins/mail.ts";

const start = { action: "plugin-mail-authorize", bot: "profile", clientId: "desktop", clientSecret: "private-client" } as const;
const status = (mail: ProfileMail) => mail.request({ action: "plugin-mail", bot: "profile" }) as Promise<MailReplies["plugin-mail"]>;
async function connect(mail: ProfileMail) {
  const { id } = await mail.request(start) as MailReplies["plugin-mail-authorize"];
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(await mail.request({ action: "plugin-mail-authorization", bot: "profile", id }), { done: true });
}
function fixture(t: TestContext, overrides: Partial<Awaited<ReturnType<Gmail>>> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "octave-mail-"));
  const meta = new Map<string, string>();
  const store = { directory, meta: (key: string) => meta.get(key), write: <T>(fn: () => T) => fn(),
    setMeta(key: string, value?: string) { if (value === undefined) meta.delete(key); else meta.set(key, value); } };
  const bots: { id: string; name: string; store: BotStore }[] = [];
  const calls: string[] = [];
  const gmail: Gmail = async () => ({
    async authorize(id, secret, grants) {
      assert.deepEqual([id, secret, grants], [start.clientId, start.clientSecret, ["search"]]);
      return { account: "me@example.test", credentials: "private-refresh", cursor: "0" };
    },
    async execute(secret, operation, args) {
      assert.deepEqual([secret, operation, args], ["private-refresh", "search", { query: "abc" }]);
      calls.push(operation);
      return { ids: ["abc"], extra: secret };
    },
    async revoke() { calls.push("revoke"); },
    async check() { throw Error(); }, async poll() { throw Error(); }, ...overrides,
  });
  const create = (load = gmail) => new ProfileMail(store, () => bots, load);
  t.after(() => { for (const bot of bots) bot.store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, meta, bots, calls, create, gmail };
}

test("Profile Gmail connects without bots, persists privately and revokes a search in flight", async t => {
  const { create, directory, meta, calls, gmail } = fixture(t);
  const mail = create();
  assert.equal(mail.available(), false);
  await assert.rejects(mail.request({ ...start, clientSecret: "" }));
  await connect(mail);
  const epoch = mail.epoch();
  assert.ok(epoch);
  const view = await status(mail);
  assert.equal(view.connection?.account, "me@example.test");
  assert.doesNotMatch(JSON.stringify([view, [...meta]]), /private-/);
  await mail.close();
  const resumed = create();
  assert.equal(resumed.epoch(), epoch);
  await assert.rejects(resumed.invoke({ query: "abc" }, () => false));
  await assert.rejects(resumed.invoke({ query: "abc", body: "not a draft" }, () => true));
  assert.deepEqual(await resumed.invoke({ query: "abc" }, () => true), { ids: ["abc"] });
  assert.deepEqual(calls, ["search"]);
  const disconnect = { action: "plugin-mail-disconnect", bot: "profile", confirmed: true, revision: view.connection!.revision } as const;
  let begin!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  const finish = new Promise<void>(resolve => { release = resolve; });
  await resumed.close();
  const delayed = create(async () => ({ ...await gmail(), async execute() {
    begin(); await finish; return { ids: ["late"] };
  } }));
  const result = delayed.invoke({ query: "abc" }, () => true);
  await started;
  await delayed.request(disconnect);
  release();
  await assert.rejects(result);
  assert.equal(delayed.available(), false);
  assert.deepEqual(readdirSync(join(directory, "access")), []);
  await connect(delayed);
  assert.notEqual(delayed.epoch(), epoch);
  await assert.rejects(delayed.request(disconnect));
  await delayed.close();
});

test("Explicit reuse binds the exact Gmail grant, never duplicates a bot token or edits drafts", async t => {
  const { create, bots, directory, meta, calls } = fixture(t);
  const store = new BotStore(join(directory, "existing"), { create: true });
  bots.push({ id: "one", name: "Planner", store });
  const hook = registerHooks({ resolve(specifier, context, next) {
    return specifier === "@googleapis/gmail" ? { shortCircuit: true, url: new URL("../tools/plugins/gmail-fixture.ts", import.meta.url).href } : next(specifier, context);
  } });
  t.after(() => hook.deregister());
  const credentials = keepAccess(store, JSON.stringify({ clientId: "demo", clientSecret: "fiction", refreshToken: "fiction", grants: ["search", "draft"] }));
  store.insert("integrations", { type: "gmail", account: "other@example.test", credentials, grants: '["draft"]' });
  store.insert("mail_drafts", { id: "pending", recipient: "me@example.test", subject: "Hi", body: "Review" });
  const mail = create();
  assert.deepEqual((await status(mail)).sources, []);
  store.run(`UPDATE integrations SET grants = '["search","draft"]'`);
  const [source] = (await status(mail)).sources;
  assert.ok(source);
  const reuse = { action: "plugin-mail-reuse", bot: "profile", source: source.source, revision: source.revision } as const;
  assert.equal(mail.available(), false);
  await assert.rejects(mail.request({ ...reuse, revision: "stale" }));
  await mail.request(reuse);
  assert.ok(mail.available());
  assert.deepEqual(readdirSync(directory), ["existing"]);
  assert.equal(JSON.stringify([...meta]).includes(credentials), false);
  assert.deepEqual(await mail.invoke({ query: "is:unread" }, () => true), { ids: ["demo-unread-1", "demo-unread-2"] });
  store.setMeta("gmailEpoch", "reconnected");
  assert.equal(mail.available(), false);
  await assert.rejects(mail.invoke({ query: "abc" }, () => true));
  const view = await status(mail);
  await mail.request({ action: "plugin-mail-disconnect", bot: "profile", confirmed: true, revision: view.connection!.revision });
  await assert.rejects(mail.request(reuse));
  assert.deepEqual(calls, []);
  assert.equal(store.get("SELECT body FROM mail_drafts")?.body, "Review");
  assert.equal(store.get("SELECT grants FROM integrations")?.grants, '["search","draft"]');
  await mail.close();
});

test("A cancelled OAuth prompt cannot reconnect or leak provider errors", async t => {
  const { create } = fixture(t, { async authorize(_id, _secret, _grants, signal, show) {
    show("https://accounts.google.com/example");
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    throw Error("private-refresh");
  } });
  const mail = create();
  const { id } = await mail.request(start) as MailReplies["plugin-mail-authorize"];
  const poll = { action: "plugin-mail-authorization", bot: "profile", id } as const;
  assert.deepEqual(await mail.request(poll), { url: "https://accounts.google.com/example" });
  await assert.rejects(mail.request(start));
  assert.deepEqual(await mail.request({ ...poll, cancel: true }), {});
  await assert.rejects(mail.request(poll), /expired/);
  assert.equal(mail.available(), false);
  await mail.close();
});

test("The profile mail decoder refuses incomplete reuse choices", async () => {
  const client = createBotsClient(async () => ({ sources: [{ account: "me@example.test", source: "one", name: "Planner" }] }));
  await assert.rejects(client.call({ action: "plugin-mail", bot: "profile" }), /Invalid response/);
});
