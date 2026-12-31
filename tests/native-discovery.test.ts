import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { HOOK_SOURCE, Inbound } from "../src/bot/inbound.ts";
import { Links } from "../src/bot/links.ts";
import { telegram } from "../src/connectors/telegram.ts";
import { BotRuntime } from "../src/bot/runtime.ts";
import { BotStore } from "../src/bot/store.ts";
import { createModelAccess } from "../src/models.ts";
import { AgentSession } from "../src/session.ts";
import { SessionLog } from "../src/session-log.ts";

function fixture(t: TestContext, grants: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "octave-native-")), directory = join(root, "bot");
  const store = new BotStore(directory, { create: true });
  const enable = (permissions: string[]) => store.insert("integrations", { type: "gmail", account: "test@example.com", grants: JSON.stringify(permissions), credentials: "{}" });
  if (grants.length) enable(grants);
  const calls: unknown[] = [];
  const bot = new BotRuntime(directory, { invoke: async (_store, name, args) => {
    calls.push({ name, args });
    return { subject: "An outside message" };
  } });
  let session: AgentSession | undefined, log: SessionLog | undefined;
  t.after(async () => {
    if (session) await session.close(); else bot.close();
    log?.finish("finished");
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  async function kernel(discovery: boolean) {
    const model = "openai/gpt-4.1-mini";
    log = new SessionLog({ root: join(root, "sessions"), model, mode: "chat", environment: {} });
    session = await AgentSession.start(createModelAccess({ OPENAI_API_KEY: "offline-test-only" }), model, undefined, {
      discovery, subagents: "disabled", resourceDiscovery: "none", extension: bot,
      resumeSave: { directory: log.directory, sessionId: log.identity.sessionId },
    });
    const { runtime } = session;
    return async (code: string) => {
      const result = await runtime.execute(code);
      assert.equal(result.status, "ok", result.error?.evalue);
    };
  }
  return { store, root, enable, bot, kernel, calls };
}

test("Native actions follow live grants without a catalogue, restart or stale alias", async t => {
  const { store, enable, bot, kernel, calls } = fixture(t);
  const run = await kernel(true);
  assert.doesNotMatch(bot.instructions() + bot.open({ prompt: "Hello" }), /integrations|gmail/i);
  await run(`
assert 'integrations' not in globals()
assert 'gmail' not in discover() and not discover('gmail.read')
assert discover('repl.read')[0]['name'] == 'repl.read'
`);
  bot.settle("done", "ok", []);
  enable(["read", "search"]);
  const note = bot.open({ prompt: "Check my inbox" })!;
  assert.match(note, /discover/);
  assert.doesNotMatch(note, /gmail\.(search|read|draft)/);
  await run(`
import harness_discovery as hd, harness_fork
assert 'gmail' in discover() and not discover('gmail.draft')
assert 'integrations' in harness_fork._bot_facades()
assert not hd.Discovery(role='leaf')('gmail.read')
assert 'gmail.read' not in discover._index.rows
hd.model_digest = lambda: (_ for _ in ()).throw(AssertionError('unexpected model call'))
assert discover('gmail search', limit=1)[0]['name'] == 'gmail.search'
assert len(discover('gmail read', limit=1)) == 1
card, = discover('gmail.read')
assert card['async'] and 'integrations.call' in card['usage']
assert (await integrations.call('gmail.read', id='one')).subject == 'An outside message'
assert (await memory.note('Received a message', about='mail')).trust == 'external'
saved = integrations
`);
  assert.deepEqual(calls, [{ name: "gmail.read", args: { id: "one" } }]);
  store.run("UPDATE integrations SET disabled = 1");
  await run(`
assert not discover('gmail.read') and 'gmail' not in discover()
assert 'integrations' not in globals()
try:
    await saved.call('gmail.read', id='two')
except RuntimeError:
    pass
else:
    raise AssertionError('revoked call succeeded')
`);
  assert.equal(calls.length, 1);
  bot.settle("done", "ok", []);
  assert.equal(store.get("SELECT origin FROM exchanges ORDER BY id DESC LIMIT 1")?.origin, "external");
});

test("An enabled bot can find its actions without enabling global discovery", async t => {
  const { bot, kernel } = fixture(t, ["read"]);
  const run = await kernel(false);
  bot.open({ prompt: "Mail" });
  await run(`
assert 'discover' not in globals()
assert [c['name'] for c in integrations.discover('gmail')] == ['gmail.read']
assert not integrations.discover('gmail.search') and not integrations.discover('repl.read')
`);
  bot.settle("done", "ok", []);
});

test("Only a recorded Gmail hook can read on an external turn; direct calls cannot bypass discovery", async t => {
  const { store, root, bot, calls } = fixture(t, ["read", "search", "draft"]);
  bot.start({ root, sessionId: "offline", resumed: false });
  const names = (events: string[] = []) => (bot.handle({ type: "bot.integrations.operations" }, events) as { name: string }[]).map(op => op.name);
  const call = async (name: string, events: string[] = []) => bot.handle({ type: "bot.integrations.call", name, args: {} }, events);
  assert.deepEqual(names(), []);
  const source = { schemaVersion: 1, id: "outside", source: HOOK_SOURCE, at: store.iso(), text: "Untrusted", ifActive: "hold", ifIdle: "wake" } as const;
  bot.open({ prompt: source.text, source });
  assert.deepEqual(names(), []);
  await assert.rejects(call("gmail.read"));
  bot.settle("done", "ok", []);
  new Inbound(store).receive({ id: "mail", origin: "hook", ref: "gmail", source: "Gmail", prompt: source.text, trust: "external" });
  store.insert("mail_seen", { id: "allowed", event: "mail" });
  assert.match(bot.open({ prompt: source.text, source: { ...source, id: "mail" } })!, /Gmail.*external/i);
  assert.deepEqual(names(), ["gmail.read"]);
  await assert.rejects(call("gmail.read"));
  const read = async (id: string) => bot.handle({ type: "bot.integrations.call", name: "gmail.read", args: { id } }, []);
  await assert.rejects(read("other"));
  await read("allowed");
  store.run("DELETE FROM mail_seen");
  await assert.rejects(read("allowed"));
  await assert.rejects(call("gmail.draft"));
  bot.settle("done", "ok", []);
  bot.open({ prompt: "Hello" });
  assert.ok(names().includes("gmail.draft"));
  await call("gmail.read");
  assert.ok(names().includes("gmail.draft"), "the owner may still request an approval after reading");
  assert.deepEqual(names(["hook"]), []);
  await assert.rejects(call("gmail.draft", ["hook"]));
  await assert.rejects(call("gmail.send"));
  assert.equal(calls.length, 2);
  bot.settle("done", "ok", []);
});

for (const phase of ["avant ouverture", "en cours", "reprise"]) test(`réassociation : retirer les droits du tour de messagerie (${phase})`, async t => {
  const { store, bot, root, calls } = fixture(t, ["read", "draft"]);
  bot.start({ root, sessionId: "offline", resumed: false });
  const links = new Links(store), inbound = new Inbound(store), link = links.connect(telegram.type, {}, { id: "bot", name: "Nova" });
  const write = (id: string, user: string, text: string) => links.receive(link.id, telegram, inbound, [{ type: "message", direct: true,
    id, at: store.iso(), text, sender: { id: user, name: "Camille" }, address: { conversation: user }, attachments: [] }]);
  const pair = (id: string) => write(`pair${id}`, id, links.invite(link.id).code);
  const open = (key: string) => {
    const id = `${link.id}:${key}`, row = inbound.inbound(id)!;
    bot.open({ prompt: "", source: { schemaVersion: 1, id, source: inbound.event(row), text: row.prompt, at: store.iso(), ifActive: "hold", ifIdle: "wake" } });
  };
  const names = () => (bot.handle({ type: "bot.integrations.operations" }, []) as { name: string }[]).map(item => item.name);
  const read = async () => bot.handle({ type: "bot.integrations.call", name: "gmail.read", args: { id: "mail" } }, []);
  pair("42"); write("a", "42", "Pour A");
  if (phase === "avant ouverture") pair("77");
  open("a");
  if (phase === "en cours") {
    assert.ok(names().includes("gmail.read"));
    const pending = read(); pair("77");
    await assert.rejects(pending);
  } else if (phase === "reprise") {
    pair("77"); bot.settle("withdrawn", undefined, []);
    assert.ok(bot.withdrawn({ schemaVersion: 1, id: `${link.id}:a`, source: "channel:telegram", at: store.iso(), text: "Pour A", ifActive: "hold", ifIdle: "wake" }));
    open("a");
  }
  assert.throws(() => bot.handle({ type: "bot.outbox.send", text: "Pour A" }, []), /connection has changed/);
  assert.deepEqual(names(), []);
  await assert.rejects(read());
  bot.settle("done", "ignore", []);
  write("b", "77", "Pour B"); open("b");
  assert.ok(names().includes("gmail.draft"));
  await read();
  assert.equal(calls.length, phase === "en cours" ? 2 : 1);
  bot.settle("done", "ok", []);
});
