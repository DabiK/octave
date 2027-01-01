import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectorError, type ConnectorFailure, type Line } from "../src/connectors/contract.ts";
import { discord } from "../src/connectors/discord.ts";
import { slack } from "../src/connectors/slack.ts";

// Les SDK construisent leurs requêtes normalement. Seule la frontière HTTP est simulée.
const dm = "100000000000000002", target = { conversation: "D456", thread: "1700000000.123456" };
const files = [
  { name: "résumé 📊.bin", mime: "application/octet-stream", size: 4, bytes: Uint8Array.of(0, 255, 128, 13) },
  { name: "資料.txt", mime: "text/plain", size: 2, bytes: Uint8Array.of(65, 10) },
];
function transport(reply: (index: number) => Response) {
  const requests: Request[] = [], controller = new AbortController();
  const line: Line = { credentials: { token: "PRIVATE", botToken: "xoxb-PRIVATE" }, account: { id: "bot", name: "bot" }, signal: controller.signal,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      return reply(requests.length - 1);
    } };
  return { requests, line, controller };
}
const safe = (kind: ConnectorFailure) => (error: unknown) => error instanceof ConnectorError && error.kind === kind && !/PRIVATE|résumé|https:/.test(String(error));

test("Discord et Slack annoncent les groupes de fichiers et la permission facultative Slack", () => {
  for (const connector of [slack, discord]) {
    assert.equal(connector.files?.maxBytes, 5 * 1024 * 1024);
    assert.equal(connector.files?.captionChars, 1024);
    assert.equal(connector.files?.group, true);
  }
  assert.match(slack.files!.requirement!, /files:write/);
});

for (const group of [files.slice(0, 1), files]) {
  const text = group.length === 1 ? "" : "@everyone <!channel> & <@U123>".padEnd(1024, "é");
  test(`Discord : ${group.length} fichier(s) dans un seul multipart, mentions bloquées`, async () => {
    const { line, requests } = transport(i => Response.json(i === 0 ? { id: dm, type: 1 } :
      { channel_id: dm, attachments: group.map(({ size }, id) => ({ id: String(id), size })) }));
    await discord.send(line, { conversation: dm }, { files: group, text, quiet: true });
    assert.equal(requests.length, 2);
    const post = requests[1]!;
    assert.equal(post.method, "POST");
    assert.ok(post.url.endsWith(`/channels/${dm}/messages`));
    assert.equal(post.redirect, "error");
    const data = await post.formData(), body = JSON.parse(String(data.get("payload_json")));
    assert.equal(body.content, text || undefined);
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    assert.equal(body.flags, 4096 | 4);
    assert.deepEqual(body.attachments, group.map(({ name }, id) => ({ id, filename: name })));
    for (const [index, file] of group.entries()) {
      const part = data.get(`files[${index}]`);
      assert.ok(part instanceof File);
      assert.equal(part.name, file.name);
      assert.equal(part.type, file.mime);
      assert.deepEqual(new Uint8Array(await part.arrayBuffer()), file.bytes);
    }
  });

  test(`Slack : ${group.length} téléversement(s) privé(s) puis un seul partage dans le fil du DM`, async () => {
    const uploads = group.map((file, i) => ({ id: `F${i}`, title: file.name }));
    const { line, requests } = transport(i => i === 2 * group.length ? Response.json({ ok: true, files: uploads }) :
      i % 2 ? new Response(`OK - ${group[(i - 1) / 2]!.size}`) : ticket(i / 2));
    const address = group.length === 1 ? { conversation: target.conversation } : target;
    await slack.send(line, address, { files: group, text });
    assert.equal(requests.length, 2 * group.length + 1);
    for (const request of requests) {
      assert.equal(request.method, "POST");
      assert.equal(request.redirect, "error");
    }
    for (const [index, file] of group.entries()) {
      const start = requests[2 * index]!, upload = requests[2 * index + 1]!;
      assert.equal(start.url, "https://slack.com/api/files.getUploadURLExternal");
      assert.equal(start.headers.get("authorization"), "Bearer xoxb-PRIVATE");
      const fields = await start.formData();
      assert.equal(fields.get("filename"), file.name);
      assert.equal(fields.get("length"), String(file.size));
      assert.equal(upload.url, uploadURL(index));
      assert.equal(upload.headers.has("authorization"), false);
      assert.equal(upload.headers.has("cookie"), false);
      assert.equal(upload.headers.get("content-type"), "application/octet-stream");
      assert.deepEqual(new Uint8Array(await upload.arrayBuffer()), file.bytes);
    }
    const complete = requests.at(-1)!;
    assert.equal(complete.url, "https://slack.com/api/files.completeUploadExternal");
    const fields = await complete.formData();
    assert.equal(fields.get("channel_id"), target.conversation);
    assert.equal(fields.get("thread_ts"), group.length === 1 ? null : target.thread);
    assert.equal(fields.get("initial_comment"), text ? "@everyone &lt;!channel&gt; &amp; &lt;@U123&gt;" + text.slice(text.indexOf("é")) : null);
    assert.deepEqual(JSON.parse(String(fields.get("files"))), uploads);
  });
}

const uploadURL = (index: number) => `https://files.slack.com/upload/v1/PRIVATE${index}`;
function ticket(index: number, url = uploadURL(index)) { return Response.json({ ok: true, file_id: `F${index}`, upload_url: url }); }

test("Slack refuse un canal, les adresses de téléversement non fiables et la permission absente sans invalider le bot", async () => {
  const { line, requests } = transport(() => Response.json({ ok: false, error: "missing_scope" }));
  await assert.rejects(slack.send(line, { conversation: "C456" }, { files, text: "" }), safe("refused"));
  assert.equal(requests.length, 0);
  await assert.rejects(slack.send(line, target, { files, text: "" }), error => safe("refused")(error) && /files:write/.test(String(error)));
  assert.equal(requests.length, 1);
  for (const url of ["http://files.slack.com/upload/v1/x", "https://files.slack.com.example.org/upload/v1/x", "https://user@files.slack.com/upload/v1/x",
    "https://files.slack.com:9443/upload/v1/x", "https://files.slack.com/upload/v1/../../other"]) {
    const attempt = transport(() => ticket(0, url));
    await assert.rejects(slack.send(attempt.line, target, { files, text: "" }), safe("refused"));
    assert.equal(attempt.requests.length, 1);
  }
});

test("Slack ne partage rien après annulation ou échec du deuxième téléversement", async () => {
  for (const cancel of [true, false]) {
    const { line, requests, controller } = transport(i => {
      if (i % 2 === 0) return ticket(i / 2);
      if (i === 3 && cancel) controller.abort();
      return i === 3 && !cancel ? new Response("PRIVATE", { status: 307 }) : new Response("OK");
    });
    await assert.rejects(slack.send(line, target, { files, text: "" }), ConnectorError);
    assert.equal(requests.length, 4);
    assert.ok(requests.every(request => !request.url.includes("completeUploadExternal")));
  }
});

test("Discord ne téléverse rien hors DM ou après annulation pendant le contrôle du DM", async () => {
  for (const cancel of [true, false]) {
    const { line, controller, requests } = transport(() => {
      if (cancel) controller.abort();
      return Response.json({ id: dm, type: cancel ? 1 : 3 });
    });
    await assert.rejects(discord.send(line, { conversation: dm }, { files, text: "" }), ConnectorError);
    assert.equal(requests.length, 1);
  }
});

test("Réponse perdue ou incomplète après partage : aucune reprise ni fuite", async () => {
  for (const lost of [true, false]) {
    const uncertain = () => {
      if (lost) throw Error("PRIVATE");
      return Response.json({ ok: true, files: [{ id: "F0" }], channel_id: dm, attachments: [] });
    };
    const d = transport(i => i ? uncertain() : Response.json({ id: dm, type: 1 }));
    await assert.rejects(discord.send(d.line, { conversation: dm }, { files, text: "" }), safe("unknown"));
    assert.equal(d.requests.length, 2);
    const s = transport(i => i === 4 ? uncertain() : i % 2 ? new Response("OK") : ticket(i / 2));
    await assert.rejects(slack.send(s.line, target, { files, text: "" }), safe("unknown"));
    assert.equal(s.requests.length, 5);
  }
});
