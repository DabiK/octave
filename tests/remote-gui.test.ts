import assert from "node:assert/strict";
import test from "node:test";
import { startGuiServer } from "../gui/server/static.ts";
import { createLauncher } from "../gui/src/protocol/launcher.ts";

test("le relais exige l’origine et le droit du lanceur, sans transmettre son secret au serveur", async t => {
  const calls: unknown[] = [];
  const server = await startGuiServer({ root: ".", engine: () => ({ url: "ws://127.0.0.1:4999/", token: "a".repeat(64) }), supervisor: {
    home: async () => ({}), start: async () => "principal", journal: async () => ({}),
    remote: async (...args) => { calls.push(args); return { live: [] }; },
  } });
  t.after(() => server.close());
  const link = new URL(server.mintLink("principal", undefined, "window"));
  const post = (path: string, data: object, origin = link.origin) => fetch(link.origin + path, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data) });
  const { launcher } = await (await post("/api/session", { key: link.hash.slice(5) })).json() as { launcher: string };
  const ask = { host: "test", path: "/api/home", body: {} };
  assert.equal((await post("/api/remote", ask)).status, 403);
  assert.equal((await post("/api/remote", { ...ask, launcher }, "https://example.org")).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await post("/api/remote", { ...ask, launcher })).status, 200);
  assert.deepEqual(calls, [["test", "/api/home", {}, undefined, "window"]]);
});

test("les vues d’un autre serveur ne modifient pas le lanceur du fil ni ses réglages de serveurs", () => {
  const here = createLauncher("local", () => {});
  const other = here.at!("vps");
  assert.equal(other.host, "vps");
  assert.equal(other.at!(""), here);
  assert.equal(other.at!("vps"), other);
  assert.equal(other.servers, here.servers);
});
