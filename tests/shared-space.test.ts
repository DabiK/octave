import assert from "node:assert/strict";
import test from "node:test";
import { SharedSpaces } from "../src/shared-space.ts";

type Reply = { ok: boolean; transaction: string; values: Record<string, unknown>; error?: { kind: string }; versions?: Record<string, number> };
const begin = (store: SharedSpaces, actor = "main", spaces = ["tasks"]) => store.handle(actor, { type: "shared.begin", spaces }) as Reply;
const commit = (store: SharedSpaces, actor: string, tx: Reply, values = tx.values) => store.handle(actor, { type: "shared.commit", transaction: tx.transaction, values }) as Reply;

test("shared : écritures atomiques, conflit sur une lecture et reprise idempotente", () => {
  const events: Record<string, unknown>[] = [];
  const store = new SharedSpaces(event => events.push(event));
  const seed = begin(store, "main", ["tasks", "brief"]);
  assert.equal(commit(store, "main", seed, { tasks: [{ title: "A" }], brief: "v1" }).ok, true);
  store.grant("a", { tasks: "write", brief: "read" });
  store.grant("b", { tasks: "write", brief: "read" });
  const a = begin(store, "a", ["tasks", "brief"]), b = begin(store, "b", ["tasks", "brief"]);
  a.values.tasks = [{ title: "A", owner: "a" }];
  const accepted = commit(store, "a", a);
  assert.equal(accepted.ok, true);
  assert.deepEqual(commit(store, "a", a), accepted);
  b.values.tasks = [{ title: "A", owner: "b" }];
  assert.equal(commit(store, "b", b).error?.kind, "conflict");
  assert.deepEqual(begin(store).values.tasks, [{ title: "A", owner: "a" }]);
  const pending = begin(store, "a", ["tasks", "brief"]);
  const changedBrief = begin(store, "main", ["brief"]);
  commit(store, "main", changedBrief, { brief: "v2" });
  pending.values.tasks = [];
  assert.equal(commit(store, "a", pending).error?.kind, "conflict");
  assert.deepEqual(begin(store).values.tasks, [{ title: "A", owner: "a" }]);
  assert.equal(events.length, 3);
});

test("shared : droits contrôlés sur tout le bloc, valeurs imbriquées et révocation", () => {
  const store = new SharedSpaces();
  commit(store, "main", begin(store, "main", ["tasks", "infos"]), { tasks: [1], infos: { nested: { n: 1 } } });
  store.grant("a", { tasks: "append", infos: "read" });
  const denied = begin(store, "a", ["tasks", "infos"]);
  denied.values.tasks = [1, 2];
  denied.values.infos = { nested: { n: 2 } };
  assert.equal(commit(store, "a", denied).error?.kind, "permission");
  assert.deepEqual(begin(store).values.tasks, [1]);
  assert.equal(commit(store, "a", begin(store, "a"), { tasks: [2] }).error?.kind, "permission");
  assert.equal(commit(store, "a", begin(store, "a"), { tasks: [1, 2] }).ok, true);
  assert.throws(() => store.grant("b", { tasks: "write" }, "a"), /Délégation/);
  assert.equal(begin(store, "a", ["secret"]).error?.kind, "permission");
  assert.equal(begin(store, "a", ["constructor"]).error?.kind, "permission");
  assert.throws(() => store.grant("b", { toString: "write" }, "a"), /non autorisé/);
  const stale = begin(store, "a");
  store.revoke("a");
  assert.equal(commit(store, "a", stale).error?.kind, "permission");
  store.close();
  assert.equal(begin(store).error?.kind, "permission");
});

test("shared : identité des blocs, validation JSON et instantanés détachés", () => {
  const store = new SharedSpaces();
  store.grant("a", { tasks: "write" });
  const tx = begin(store);
  assert.equal(commit(store, "a", tx, { tasks: [] }).error?.kind, "permission");
  assert.equal(commit(store, "main", tx, { tasks: [1] }).ok, true);
  const snapshot = begin(store);
  (snapshot.values.tasks as number[]).push(2);
  assert.deepEqual(begin(store).values.tasks, [1]);
  assert.equal(commit(store, "main", snapshot, { tasks: [NaN] }).error?.kind, "value");
  const abort = begin(store);
  store.handle("main", { type: "shared.abort", transaction: abort.transaction });
  assert.equal(commit(store, "main", abort).error?.kind, "conflict");
});

test("shared : append dictionnaire, suppression racine et limites sans publication partielle", () => {
  const store = new SharedSpaces();
  commit(store, "main", begin(store, "main", ["infos", "constructor"]), { infos: { a: { n: 1 } }, constructor: [1] });
  store.grant("a", { infos: "append" });
  const denied = begin(store, "a", ["infos"]);
  assert.equal(commit(store, "a", denied, { infos: { a: { n: 2 }, b: 3 } }).error?.kind, "permission");
  assert.equal(commit(store, "a", begin(store, "a", ["infos"]), { infos: { a: { n: 1 }, b: 3 } }).ok, true);
  const tooBig = begin(store, "main", ["infos", "constructor"]);
  assert.equal(commit(store, "main", tooBig, { infos: {}, constructor: "x".repeat(1_048_577) }).error?.kind, "value");
  assert.deepEqual(begin(store, "main", ["infos"]).values.infos, { a: { n: 1 }, b: 3 });
  assert.equal(commit(store, "main", begin(store, "main", ["constructor"]), {}).ok, true);
  assert.equal(Object.hasOwn(begin(store, "main", ["constructor"]).values, "constructor"), false);
});
