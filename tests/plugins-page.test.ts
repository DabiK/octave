// Le vrai service et la vraie route de la page : ce que les scénarios remplacent par leur propre branchement.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { vendor } from "../tools/plugins/vendor-fixture.ts";
import { openPage, post, sandbox, timeout, until } from "./fixtures/service.ts";

test("A page that gives up on a connection stops it in the background service", timeout, async t => {
  const box = sandbox(t), demo = await vendor(), entry = join(box.root, "service.mjs"), vault = new URL("../tools/plugins/test-vault.ts", import.meta.url).href;
  t.after(demo.close);
  // Jamais le coffre de la personne.
  const before = readFileSync(entry, "utf8"), after = before.replace("runService({", "runService({ pluginVault: new TestVault(),");
  assert.notEqual(after, before);
  writeFileSync(entry, `import { TestVault } from ${JSON.stringify(vault)};\n${after}`);
  const page = await openPage(await box.open().link()), request = (body: object) => ({ launcher: page.access.launcher, bot: "profile", ...body });
  const ask = async (body: object) => { const reply = await post(page.origin, "/api/bots", request(body)); assert.equal(reply.status, 200, reply.body); return JSON.parse(reply.body) as { plugins: { id: string; revision: string; enabled: boolean }[] }; };
  const { plugins } = await ask({ action: "plugin-import", json: JSON.stringify({ mcpServers: { vendor: { url: demo.url } } }) }), { revision } = plugins.find(plugin => plugin.id === "vendor")!;
  demo.state.silent = true;
  const stop = new AbortController(), trying = fetch(`${page.origin}/api/bots`, { method: "POST", signal: stop.signal, headers: { Origin: page.origin, "Content-Type": "application/json" },
    body: JSON.stringify(request({ action: "plugin-connect", plugin: "vendor", revision, consent: true, session: "all" })) });
  await until(() => demo.state.waiting, "connexion en cours");
  stop.abort(); await assert.rejects(trying);
  await until(() => !demo.state.waiting, "connexion abandonnée", 5_000);
  assert.equal((await ask({ action: "plugins" })).plugins.find(plugin => plugin.id === "vendor")!.enabled, false);
  page.socket.close();
});
