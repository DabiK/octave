// App de bureau (desktop/) : canal machine du lanceur, testé sans Electron.
import assert from "node:assert/strict";
import test from "node:test";
import { createLinkOffer, parseGuiArgs } from "../gui/server/launch.ts";

const link = `http://127.0.0.1:5123/?moteur=principal#cle=${"a".repeat(64)}`;

test("avec --link-json, le lanceur donne chaque lien sur une ligne JSON sans ouvrir de navigateur", async () => {
  assert.deepEqual(parseGuiArgs(["--no-open", "--link-json", "--resume", "abc"]), { port: undefined, open: false, linkJson: true, engine: ["--resume", "abc"] });
  assert.equal(parseGuiArgs([]).linkJson, false);
  const printed: string[] = [];
  const offer = createLinkOffer("json", line => printed.push(line), async () => assert.fail("Navigateur ouvert"));
  const next = link.replace(/a{64}$/, "b".repeat(64));
  await offer(link);
  await offer(next);
  assert.deepEqual(printed.map(line => JSON.parse(line)), [{ link }, { link: next }], "une ligne JSON par lien, le premier compris");
});
