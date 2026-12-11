import assert from "node:assert/strict";
import test from "node:test";
import { TeamMailbox } from "../src/team-mailbox.ts";
import type { TeamMember, TeamMessage } from "../src/team-mailbox.ts";

test("team : un intervalle invalide est refusé", () => {
  for (const invalid of [-1, 0.5, Infinity, NaN]) assert.throws(() => new TeamMailbox(invalid), /teamReminderEvery/);
});

test("team : les messages lus et les horaires correspondent à la page remise au destinataire", context => {
  const first = "2026-12-11T09:00:00.000Z";
  const second = "2026-12-11T09:01:00.000Z";
  context.mock.timers.enable({ apis: ["Date"], now: new Date(first) });
  const mailbox = new TeamMailbox(2);
  const member = (id: string): TeamMember => ({ id, name: id, brief: null, status: "running" });
  const peers = [member("a"), member("b")];
  mailbox.handle("a", [member("worker")], false, { type: "team.send", to: "worker", text: "T1" });
  context.mock.timers.tick(60_000);
  mailbox.handle("b", [member("worker")], false, { type: "team.send", to: "worker", text: "T2" });
  assert.deepEqual(mailbox.notice("worker"), { kind: "arrival", pending: 2, oldestAt: first, latestAt: second });
  assert.equal(mailbox.notice("a"), undefined);
  assert.equal(mailbox.notice("worker"), undefined);
  const page = mailbox.handle("worker", peers, false, { type: "team.messages", peer: "b" }) as TeamMessage[];
  assert.deepEqual(page, [{ seq: 2, from: "b", to: "worker", text: "T2", receivedAt: second }]);
  assert.deepEqual(mailbox.notice("worker"), { kind: "reminder", pending: 1, oldestAt: first, latestAt: first });
  assert.deepEqual(mailbox.handle("worker", peers, false, { type: "team.messages", unread: true, after: 2 }), []);
  assert.equal(mailbox.deferFinish("worker"), 1);
  assert.equal(mailbox.notice("worker")?.kind, "finish");
  assert.equal(mailbox.deferFinish("worker"), 0);
  const unread = mailbox.handle("worker", peers, false, { type: "team.messages", unread: true }) as TeamMessage[];
  assert.deepEqual(unread, [{ seq: 1, from: "a", to: "worker", text: "T1", receivedAt: first }]);
  assert.equal(mailbox.notice("worker"), undefined);
  mailbox.handle("a", [member("worker")], false, { type: "team.send", to: "worker", text: "T3" });
  assert.deepEqual(mailbox.notice("worker"), { kind: "arrival", pending: 1, oldestAt: second, latestAt: second });
});
