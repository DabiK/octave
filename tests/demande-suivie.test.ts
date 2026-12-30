import assert from "node:assert/strict";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import type { TestContext } from "node:test";
import { ConnectorError, unreached } from "../src/connectors/contract.ts";
import { trackedFetch, Unsent } from "../src/connectors/request.ts";
import { telegram } from "../src/connectors/telegram.ts";

const limit = { timeout: 15_000 }, post = { method: "POST", body: "{}" };
async function listen(t: TestContext, server: Server, scheme = "http"): Promise<string> {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.close(); });
  return `${scheme}://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
/** Accepte la connexion, puis la coupe avant que le chiffrement soit prêt. */
const refusing = (t: TestContext) => listen(t, createServer(socket => { socket.on("error", () => {}); socket.once("data", () => socket.resetAndDestroy()); }), "https");
/** Lit la demande entière, puis coupe sans répondre. */
const swallowing = (t: TestContext, got: string[] = []) => listen(t, createHttp((request, _response) => { let body = ""; request.on("data", chunk => { body += chunk; }).on("end", () => { got.push(body); request.socket.resetAndDestroy(); }); }));

test("une demande coupée avant de partir se distingue d'une demande coupée après, sous le même code", limit, async t => {
  const got: string[] = [], before = await refusing(t), after = await swallowing(t, got), healthy = await listen(t, createHttp((request, response) => { request.resume(); response.end("ok"); }));
  const failure = async (url: string, init: RequestInit = post) => trackedFetch(url, init).then(() => assert.fail("aucune panne"), (error: unknown) => error);
  // Ensemble : l'une ne passe pas pour l'autre.
  const [early, late, fine] = await Promise.all([failure(before), failure(after), trackedFetch(healthy, post)]);
  assert.ok(early instanceof Unsent);
  assert.deepEqual([early.code, unreached(early)], ["ECONNRESET", "ECONNRESET"]);
  assert.ok(!(late instanceof Unsent));
  assert.deepEqual([(late as { cause: { code: string } }).cause.code, unreached(late), got], ["ECONNRESET", undefined, ["{}"]]);
  assert.equal(await fine.text(), "ok");
  const gone = createServer(), closed = await listen(t, gone);
  await new Promise(done => gone.close(done));
  assert.equal(unreached(await failure(closed)), "ECONNREFUSED");
  // Un délai dépassé avant l'envoi ne laisse pas de doute non plus ; après, si.
  const deaf = await listen(t, createServer(socket => { socket.on("error", () => {}); t.after(() => socket.destroy()); }), "https"), heard = new AbortController();
  const mute = await listen(t, createServer(socket => { socket.on("error", () => {}); socket.once("data", () => heard.abort()); t.after(() => socket.destroy()); }));
  assert.equal(unreached(await failure(deaf, { ...post, signal: AbortSignal.timeout(500) })), "TIMEOUT");
  assert.equal(unreached(await failure(mute, { ...post, signal: heard.signal })), undefined);
  assert.equal(unreached(await failure(healthy, { ...post, signal: AbortSignal.abort() })), "ABORTED");
});

test("Telegram : un message qui n'est pas parti peut repartir, un message peut-être arrivé non", limit, async t => {
  const send = async (base: string) => telegram.send({ credentials: { token: `123456:${"A".repeat(35)}` }, account: { id: "9", name: "Nova" }, signal: new AbortController().signal,
    fetch: (_url, init) => trackedFetch(base, init) }, { conversation: "42" }, { text: "Bonjour" }).then(() => assert.fail("aucune panne"), (error: unknown) => error as ConnectorError);
  const early = await send(await refusing(t)), late = await send(await swallowing(t));
  assert.deepEqual([early.kind, early.code, early.message], ["retry", "ECONNRESET", "Could not reach Telegram (ECONNRESET)."]);
  assert.deepEqual([late.kind, late.code, late.message], ["unknown", "ECONNRESET", "The connection to Telegram was cut."]);
});
