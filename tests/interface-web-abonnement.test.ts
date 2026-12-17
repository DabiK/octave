import assert from "node:assert/strict";
import test from "node:test";
import { followStore } from "../gui/src/hooks.ts";
import { createStore } from "../gui/src/store/store.ts";

test("la page rattrape l'état publié avant de s'abonner au store", () => {
  // Le client démarre juste après le premier rendu : le passage en direct peut être publié avant l'abonnement de la vue.
  const store = createStore();
  const rendered = store.version;
  store.setConnection({ phase: "live" });
  const refreshed: number[] = [];
  const unsubscribe = followStore(store, rendered, version => refreshed.push(version));
  assert.deepEqual(refreshed, [store.version], "la vue se redessine une fois pour l'état déjà publié");
  store.setConnection({ phase: "replaying" });
  assert.deepEqual(refreshed, [store.version - 1, store.version], "puis elle suit les notifications suivantes");
  unsubscribe();
  store.setConnection({ phase: "live" });
  assert.equal(refreshed.length, 2, "plus rien après le désabonnement");
  const quiet: number[] = [];
  followStore(store, store.version, version => quiet.push(version))();
  assert.deepEqual(quiet, [], "rien à rattraper quand rien n'a changé depuis le rendu");
});
