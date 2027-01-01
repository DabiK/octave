// Store des mises à jour de la page : ordre des demandes à l'app de bureau, qui en refuse deux à la fois, et vérification horaire.
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Launcher } from "../gui/src/protocol/launcher.ts";
import { createUpdatesStore } from "../gui/src/store/updates.ts";

const OLD = "a".repeat(40), NEW = "b".repeat(40), HOUR = 60 * 60_000;

/** App simulée : chaque demande attend `answer()`, et une demande faite pendant une autre est refusée, comme dans desktop/main.mjs. */
function desktop() {
  const app = { head: OLD, target: NEW, failing: false, asked: [] as string[], refused: 0, answer: () => {} };
  let busy = false;
  const ask = (action: string, reply: () => object) => () => {
    if (busy) { app.refused++; return Promise.resolve({ error: "An update is already in progress." }); }
    busy = true;
    app.asked.push(action);
    return new Promise<never>((done, fail) => {
      app.answer = () => { busy = false; app.answer = () => {}; if (app.failing) fail(new Error("pont coupé")); else done(reply() as never); };
    });
  };
  return Object.assign(app, { bridge: {
    version: ask("version", () => ({ version: "0.1.0", installed: app.head, head: app.head, dirty: false })),
    check: ask("check", () => ({ before: app.head, target: app.target })),
    install: ask("install", () => ({ cancelled: true })),
  } });
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
/** Répond aux demandes jusqu'à ce que la page n'en fasse plus. */
async function answers(app: ReturnType<typeof desktop>): Promise<void> {
  for (let last = -1; last !== app.asked.length;) { last = app.asked.length; await settle(); app.answer(); await settle(); }
}
const withRunning = (count: number) => ({ home: async () => ({ running: Array.from({ length: count }, (_, i) => String(i)) }) }) as unknown as Launcher;
const clock = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

test("rechargée sur les réglages, la page lit la version puis fait quand même sa vérification d'ouverture", async t => {
  clock(t);
  const app = desktop(), updates = createUpdatesStore(app.bridge);
  void updates.read();
  t.after(updates.follow());
  await answers(app);
  assert.deepEqual(app.asked, ["version", "version", "check"]);
  assert.equal(app.refused, 0);
  assert.equal(updates.state.available, true);
  assert.equal(updates.state.busy, "");
});

test("la vérification revient toutes les heures, avec un seul nouvel essai après un échec qu'elle ne montre pas", async t => {
  clock(t);
  const app = desktop(), updates = createUpdatesStore(app.bridge);
  app.failing = true;
  t.after(updates.follow());
  await answers(app);
  assert.equal(updates.state.available, false);
  assert.equal(updates.state.busy, "");
  const failed = app.asked.length;
  t.mock.timers.tick(5 * 60_000);
  await answers(app);
  assert.equal(app.asked.length, failed + 1);
  app.failing = false;
  t.mock.timers.tick(HOUR - 1);
  await answers(app);
  assert.equal(app.asked.length, failed + 1);
  t.mock.timers.tick(1);
  await answers(app);
  assert.equal(updates.state.available, true);
  const before = app.asked.length;
  t.mock.timers.tick(HOUR - 1);
  await answers(app);
  assert.equal(app.asked.length, before);
  t.mock.timers.tick(1);
  await answers(app);
  assert.equal(app.asked.length, before + 2);
});

test("un clic pendant une vérification attend son tour, et un second clic ne demande pas deux installations", async t => {
  clock(t);
  const app = desktop(), updates = createUpdatesStore(app.bridge);
  t.after(updates.follow());
  await settle();
  const first = updates.install(withRunning(0)), second = updates.install(withRunning(0));
  await answers(app);
  assert.deepEqual([await first, await second], ["", ""]);
  assert.equal(app.asked.filter(action => action === "install").length, 1);
  assert.equal(app.refused, 0);
});

test("une version installée entre-temps dans un terminal n'est pas réinstallée par un clic fait pendant la vérification", async t => {
  clock(t);
  const app = desktop(), updates = createUpdatesStore(app.bridge);
  t.after(updates.follow());
  await answers(app);
  assert.equal(updates.state.available, true);
  app.head = NEW;
  t.mock.timers.tick(HOUR);
  const click = updates.install(withRunning(0));
  await answers(app);
  assert.equal(await click, "");
  assert.equal(updates.state.available, false);
  assert.equal(app.asked.includes("install"), false);
});

test("des sessions au travail sont annoncées sans demander l'installation ; sans réponse du lanceur, le service décide", async () => {
  const app = desktop(), updates = createUpdatesStore(app.bridge);
  const warned = updates.install(withRunning(2));
  await answers(app);
  assert.equal(await warned, "2 sessions are running a turn. Update once they finish.");
  assert.equal(app.asked.includes("install"), false);
  const silent = updates.install({ home: async () => { throw new Error("coupé"); } } as unknown as Launcher);
  await answers(app);
  assert.equal(await silent, "");
  assert.equal(app.asked.at(-1), "install");
});

test("sans app de bureau, rien n'est demandé ni proposé", async t => {
  clock(t);
  const updates = createUpdatesStore(undefined);
  t.after(updates.follow());
  assert.equal(await updates.check(), "");
  assert.deepEqual(updates.state, { supported: false, available: false, busy: "" });
});
