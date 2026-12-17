import assert from "node:assert/strict";
import test from "node:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { followStore, useStore } from "../gui/src/hooks/index.ts";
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

test("une vue rendue rattrape l'état publié entre son rendu et son abonnement", () => {
  // Preact abonne la vue dans un effet, après son premier rendu : c'est cette fenêtre qui laissait la page « Hors ligne ».
  const store = createStore();
  const seen: number[] = [];
  function View() { seen.push(useStore(store)); return null; }
  act(() => {
    render(h(View, {}), fakeParent());
    store.setConnection({ phase: "live" });
  });
  assert.deepEqual(seen, [0, store.version], "la vue se redessine sur la version publiée avant son abonnement");
});

/** Parent minimal pour un rendu Preact sans navigateur : la vue ne rend rien, seul son cycle de vie compte. */
function fakeParent(): Element {
  const node = { nodeType: 1, childNodes: [] as unknown[], firstChild: null as unknown, ownerDocument: {}, namespaceURI: "http://www.w3.org/1999/xhtml",
    insertBefore(child: unknown) { node.childNodes.push(child); node.firstChild = node.childNodes[0]; return child; },
    appendChild(child: unknown) { return node.insertBefore(child); },
    removeChild(child: unknown) { node.childNodes = node.childNodes.filter(other => other !== child); node.firstChild = node.childNodes[0] ?? null; return child; } };
  return node as unknown as Element;
}
