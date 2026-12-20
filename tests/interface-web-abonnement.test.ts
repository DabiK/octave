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

function update(text: string, agentId = "main") {
  return { type: "agent", agentId, event: { type: "message_update",
    message: { role: "assistant", content: [{ type: "text", text }] } } } as const;
}

test("le texte en cours change sans redessiner la page, sauf à son apparition et à sa disparition", () => {
  const store = createStore();
  let renders = 0;
  function Page() { useStore(store.page); renders++; return null; }
  const parent = fakeParent();
  act(() => { render(h(Page, {}), parent); });
  act(() => { store.receive(update("A")); });
  assert.equal(renders, 2);
  const texts: string[] = [];
  const stop = store.subscribe(() => texts.push(store.state.streaming.main ?? ""));
  act(() => { store.receive(update("AB")); });
  act(() => { store.receive(update("ABC")); });
  assert.deepEqual(texts, ["AB", "ABC"]);
  assert.equal(renders, 2);
  act(() => { store.receive(update("")); });
  assert.equal(renders, 3);
  act(() => { store.receive(update("D")); });
  act(() => { store.receive({ type: "agent", agentId: "main", event: { type: "message_end" } }); });
  assert.equal(renders, 5);
  stop();
  act(() => { render(null, parent); });
});

test("une notification groupée conserve les changements de la page et les sections de réflexion", () => {
  const queue: (() => void)[] = [];
  const store = createStore(flush => queue.push(flush));
  const flush = () => { assert.equal(queue.length, 1); queue.shift()!(); };
  store.receive(update("A", "worker"));
  flush();
  const before = store.page.version;
  store.receive(update("AB", "worker"));
  store.setConnection({ phase: "live" });
  store.receive(update("ABC", "worker"));
  flush();
  assert.ok(store.page.version > before);
  const connected = store.page.version;
  store.receive(update("ABCD", "worker"));
  flush();
  assert.equal(store.page.version, connected);
  for (const thinking of ["one", "two"]) {
    const version = store.page.version;
    store.receive({type: "agent", agentId: "worker", event: {type: "message_update", message: {role: "assistant",
      content: [{type: "thinking", thinking}, {type: "text", text: "ABCDE"}]}}});
    flush();
    if (thinking === "one") assert.ok(store.page.version > version);
    else assert.equal(store.page.version, version);
  }
});
