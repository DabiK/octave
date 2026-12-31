import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { allowed, receive, send, upgradeKey } from "../gui/server/remote-wire.ts";

test("le pont SSH n'est ni un client HTTP libre ni un second lanceur", () => {
  for (const path of ["/api/servers", "/api/pick-folder", "/api/session", "http://localhost/api/home", "//localhost/", "/api/../stop", "/api/home?x"]) {
    assert.ok(!allowed(path, {}, ""));
  }
  assert.ok(!allowed("/api/start", { launcher: "foreign" }, ""));
  assert.ok(!allowed("/api/project", {}, "../../"));
  assert.ok(!allowed("/api/attach", {}, "8c167696-5a52-4fbb-bd28-f07439eb7afc"));
  assert.ok(allowed("/api/attach", {}, ""));
  assert.ok(allowed("/api/start", { folder: "projet" }, ""));
});

test("le relais n'accepte qu'un chemin local et un curseur entier, sans autre paramètre", () => {
  const path = "/remote/" + "a".repeat(32), token = "b".repeat(64), url = `${path}?token=${token}`;
  assert.deepEqual(upgradeKey(url + "&since=42"), { path, token, since: 42 });
  for (const wrong of ["ws://elsewhere" + url, "/remote/.." + url, url + "&since=-1", url + "&since=9007199254740992", url + "&token=" + token, url + "&next=x", url + "#"]) {
    assert.equal(upgradeKey(wrong), undefined);
  }
});

test("les lignes SSH tolèrent la bannière et les coupures UTF-8, sans livrer une trame incomplète", async () => {
  const stream = new PassThrough(), chunks: Buffer[] = [];
  stream.on("data", chunk => chunks.push(chunk));
  const frame = { type: "data", id: 1, text: "☁\n\\" } as const;
  send(stream, frame);
  const bytes = Buffer.concat(chunks), split = bytes.indexOf("☁") + 1, seen: unknown[] = [];
  await receive(Readable.from([Buffer.from("Welcome\n"), bytes.subarray(0, split), bytes.subarray(split), bytes.subarray(0, split)]), packet => seen.push(packet));
  assert.deepEqual(seen, [frame]);
  await assert.rejects(receive(Readable.from([Buffer.alloc(65_537, 65), Buffer.from("\n")]), () => {}));
});
