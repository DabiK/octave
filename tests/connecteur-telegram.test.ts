import assert from "node:assert/strict";
import test from "node:test";
import { ConnectorError } from "../src/connectors/contract.ts";
import type { Incoming, Listening } from "../src/connectors/contract.ts";
import { html, read, telegram } from "../src/connectors/telegram.ts";

const TOKEN = `123456:${"A".repeat(35)}`, account = { id: "9", name: "Nova", handle: "@nova_bot" };
type Reply = object | (() => never) | { status: number; body: object };
/** Une API qui rend ces réponses dans l'ordre, et note ce qu'elle reçoit. */
function api(...replies: Reply[]) {
  const calls: { method: string; body: Record<string, unknown> }[] = [], stop = new AbortController();
  const line = { credentials: { token: TOKEN }, account, signal: stop.signal, fetch: (async (url: string, init: { body: string; redirect: string }) => {
    assert.equal(init.redirect, "error");
    assert.ok(url.startsWith(`https://api.telegram.org/bot${TOKEN}/`));
    calls.push({ method: url.split("/").at(-1)!, body: JSON.parse(init.body) });
    const reply = replies.shift() ?? { ok: true, result: true };
    if (typeof reply === "function") return reply();
    return "status" in reply && "body" in reply ? Response.json(reply.body, { status: reply.status as number }) : Response.json(reply);
  }) as unknown as typeof fetch };
  return { line, calls, stop };
}
const failed = (status: number, description: string, parameters?: object): Reply => ({ status, body: { ok: false, error_code: status, description, ...(parameters ? { parameters } : {}) } });
/** `syscall` : ce que Node faisait. `tried` : ce qu'a donné chaque adresse, quand il n'en a joint aucune. */
const cut = (code?: string, syscall?: string, tried?: string[]) => () => { throw Object.assign(new TypeError("fetch failed"), code ? { cause: { code, syscall, ...(tried ? { errors: tried.map(one => ({ code: one, syscall: "connect" })) } : {}) } } : {}); };
const from = { id: 42, is_bot: false, first_name: "Camille", last_name: "D", username: "camille" }, chat = { id: 42, type: "private" };

test("Telegram : un message, une pièce jointe, une commande et un bouton se lisent dans les mots communs", () => {
  const message = (more: object) => read({ update_id: 1, message: { message_id: 7, date: 1_767_000_000, from, chat, ...more } }, account) as Extract<Incoming, { type: "message" }>;
  assert.deepEqual(message({ text: "Bonjour" }), { type: "message", id: "42.7", at: new Date(1_767_000_000_000).toISOString(), sender: { id: "42", name: "Camille D", handle: "@camille" }, direct: true, address: { conversation: "42" }, text: "Bonjour", attachments: [] });
  assert.deepEqual([message({ caption: "Regarde", photo: [{}] }).text, message({ caption: "Regarde", photo: [{}] }).attachments, message({ animation: {}, document: {} }).attachments], ["Regarde", ["photo"], ["animation"]]);
  assert.deepEqual([message({ text: "/help@Nova_Bot" }).text, message({ text: "/help@autre_bot" }).text], ["/help", "/help@autre_bot"]);
  assert.deepEqual([message({ text: "/start ABCDE23456" }).text, message({ text: "/start ABCDE23456" }).code, message({ text: "/start" }).code], ["/start", "ABCDE23456", undefined]);
  assert.deepEqual([message({ text: "x", chat: { id: -5, type: "supergroup" }, message_thread_id: 3 }).direct, message({ text: "x", chat: { id: -5, type: "supergroup" }, message_thread_id: 3 }).address], [false, { conversation: "-5", thread: "3" }]);
  assert.equal(message({ text: "x", from: { ...from, is_bot: true } }), undefined);
  const pressed = read({ update_id: 2, callback_query: { id: "q1", from, data: "jeton" } }, account)!;
  assert.deepEqual([pressed.type, pressed.id, pressed.type === "choice" && pressed.choice, pressed.sender.id], ["choice", "q1", "jeton", "42"]);
  // Dans un sujet, la réponse au bouton y revient ; un texte transféré n'est pas de la personne.
  assert.deepEqual((read({ update_id: 2, callback_query: { id: "q1", from, data: "jeton", message: { message_id: 8, message_thread_id: 3, chat: { id: 42, type: "private" } } } }, account) as { address?: unknown }).address, { conversation: "42", thread: "3" });
  assert.deepEqual([message({ text: "x" }).forwarded, message({ text: "x", forward_origin: { type: "hidden_user", sender_user_name: "Autre" } }).forwarded], [undefined, true]);
  for (const odd of [undefined, {}, { update_id: 3 }, { message: "x" }, { message: { from } }, { callback_query: { id: "q" } }]) assert.equal(read(odd, account), undefined);
});

test("Telegram : l'écoute ne confirme un message qu'une fois écrit, et reprend au curseur donné", async () => {
  const { line, calls, stop } = api({ ok: true, result: [{ update_id: 10, message: { message_id: 1, date: 1, from, chat, text: "un" } }, { update_id: 11, edited_message: {} }] }, { ok: true, result: [] }, cut());
  const got: { texts: string[]; cursor?: string; asked: number }[] = [];
  let online = 0;
  const listening: Listening = { ...line, cursor: "10", online: () => { online++; }, receive: (arrivals, cursor) => { got.push({ texts: arrivals.map(item => item.type === "message" ? item.text : ""), cursor, asked: calls.length }); } };
  await assert.rejects(telegram.listen(listening), (error: unknown) => error instanceof ConnectorError && error.kind === "unknown");
  // Une fois tout confirmé, le numéro ne sert plus : après une semaine sans message, Telegram en tire un autre au hasard, peut-être plus petit.
  assert.deepEqual(got, [{ texts: ["un"], cursor: "12", asked: 1 }, { texts: [], cursor: "", asked: 2 }]);
  assert.deepEqual([calls.map(call => call.body.offset), online], [[10, 12, undefined], 2]);
  assert.deepEqual([calls[0]!.method, calls[0]!.body.allowed_updates], ["getUpdates", ["message", "callback_query"]]);
  // Une écriture qui échoue n'avance rien : Telegram redonnera le message.
  const again = api({ ok: true, result: [{ update_id: 10, message: { message_id: 1, date: 1, from, chat, text: "un" } }] });
  await assert.rejects(telegram.listen({ ...again.line, online() {}, receive() { throw new Error("disque plein"); } }), /disque plein/);
  assert.equal(again.calls.length, 1);
  stop.abort();
  await telegram.listen({ ...line, online() {}, receive() {} });
  assert.equal(calls.length, 3, "arrêtée, elle ne demande plus rien");
});

test("Telegram : chaque panne dit si le message est parti, sans jamais montrer le jeton", async () => {
  const kinds: [Reply, string, RegExp, number?][] = [
    [failed(401, "Unauthorized"), "credentials", /BotFather/], [failed(409, "Conflict: terminated by other getUpdates request"), "conflict", /Another program/],
    [failed(429, "Too Many Requests: retry after 7", { retry_after: 7 }), "retry", /slow down/, 7000], [failed(502, "Bad Gateway"), "unknown", /502/],
    [failed(400, "Bad Request: chat not found"), "refused", /^Telegram refused: chat not found\.$/], [failed(403, "Forbidden: bot was blocked by the user"), "refused", /blocked by the user/],
    [cut("ECONNREFUSED", "connect"), "retry", /ECONNREFUSED/], [cut("ENOTFOUND", "getaddrinfo"), "retry", /ENOTFOUND/], [cut("UND_ERR_CONNECT_TIMEOUT"), "retry", /CONNECT_TIMEOUT/],
    // Le réseau tombe après l'envoi, avant la réponse : Telegram a pu recevoir le message.
    [cut("ENETDOWN", "read"), "unknown", /cut/], [cut("ECONNRESET", "read"), "unknown", /cut/], [cut("ETIMEDOUT", "read"), "unknown", /cut/],
    // Toutes les adresses essayées, aucune jointe : rien n'est parti.
    [cut("ETIMEDOUT", undefined, ["ETIMEDOUT", "EHOSTUNREACH"]), "retry", /ETIMEDOUT/], [cut(), "unknown", /cut/]];
  for (const [reply, kind, message, retryMs] of kinds) {
    const { line } = api(reply);
    await assert.rejects(telegram.send(line, { conversation: "42" }, { text: "Bonjour" }), (error: unknown) => {
      assert.ok(error instanceof ConnectorError);
      assert.deepEqual([error.kind, error.retryMs], [kind, retryMs]);
      assert.match(error.message, message);
      assert.equal(`${error.message} ${error.stack} ${String(error.cause)}`.includes(TOKEN), false);
      return true;
    });
  }
  const { line, calls } = api();
  await assert.rejects(telegram.check({ ...line, credentials: { token: "../../autre" } }), /This is not a Telegram bot token/);
  assert.equal(calls.length, 0, "rien ne part avec un jeton mal formé");
});

test("Telegram : un bot déjà branché ailleurs est refusé, sans toucher à ce branchement", async () => {
  const me = { ok: true, result: { id: 9, is_bot: true, first_name: "Nova", username: "nova_bot" } };
  const free = api(me, { ok: true, result: { url: "" } });
  assert.deepEqual(await telegram.check(free.line), account);
  const taken = api(me, { ok: true, result: { url: "https://exemple.test/hook" } });
  await assert.rejects(telegram.check(taken.line), /already sends its messages to another program/);
  assert.deepEqual(taken.calls.map(call => call.method), ["getMe", "getWebhookInfo"]);
});

test("Telegram : un message porte ses boutons, son fil et sa mise en forme, ou repart sans elle", async () => {
  const { line, calls } = api({ ok: true, result: {} }, failed(400, "Bad Request: can't parse entities: Unsupported start tag"), { ok: true, result: {} });
  await telegram.send(line, { conversation: "42", thread: "3" }, { text: "**Oui** <b>", choices: [{ id: "a", label: "Send" }, { id: "b", label: "Reject" }, { id: "c", label: "Un choix au nom bien plus long que les autres" }], quiet: true });
  assert.deepEqual(calls[0], { method: "sendMessage", body: { chat_id: 42, message_thread_id: 3, link_preview_options: { is_disabled: true }, disable_notification: true, parse_mode: "HTML", text: "<b>Oui</b> &lt;b&gt;",
    reply_markup: { inline_keyboard: [[{ text: "Send", callback_data: "a" }, { text: "Reject", callback_data: "b" }], [{ text: "Un choix au nom bien plus long que les autres", callback_data: "c" }]] } } });
  await telegram.send(line, { conversation: "42" }, { text: "**Oui**" });
  assert.deepEqual([calls[2]!.body.text, "parse_mode" in calls[2]!.body], ["**Oui**", false]);
  await telegram.settle!(line, "q1");
  for (const step of [0, 1, 2, 3]) await telegram.typing!(line, { conversation: "42", thread: "3" }, { bubble: 77, step });
  await telegram.publish!(line, [{ name: "help", description: "Aide" }]);
  assert.deepEqual(calls.slice(3).map(call => [call.method, call.body]), [["answerCallbackQuery", { callback_query_id: "q1" }], ...[".", "..", "...", "."].flatMap(dots => [["sendChatAction", { chat_id: 42, message_thread_id: 3, action: "typing" }], ["sendMessageDraft", { chat_id: 42, message_thread_id: 3, draft_id: 77, text: `💭 Thinking${dots}` }]]), ["setMyCommands", { commands: [{ command: "help", description: "Aide" }] }]]);
  assert.equal(telegram.invite!(account, "ABCDE23456"), "https://t.me/nova_bot?start=ABCDE23456");
});

test("Telegram : la bulle et « écrit… » se passent l'une de l'autre, sauf si Telegram demande de ralentir", async () => {
  const waiting = { bubble: 1, step: 0 }, to = { conversation: "42" };
  await telegram.typing!(api({ ok: true, result: true }, failed(400, "Bad Request: method is not available")).line, to, waiting);
  await telegram.typing!(api(cut("ECONNRESET", "read"), { ok: true, result: true }).line, to, waiting);
  await assert.rejects(telegram.typing!(api({ ok: true, result: true }, failed(429, "Too Many Requests: retry after 60", { retry_after: 60 })).line, to, waiting), { retryMs: 60_000 });
});

test("Telegram : le Markdown courant devient ses balises, et rien d'autre ne passe pour une balise", () => {
  assert.equal(html("# Titre\n- un\n- `a<b`\n**gras** et [lien](https://exemple.test/?a=1&b=2)"), '<b>Titre</b>\n• un\n• <code>a&lt;b</code>\n<b>gras</b> et <a href="https://exemple.test/?a=1&amp;b=2">lien</a>');
  assert.equal(html("avant\n```ts\nif (a < b) **x**\n```\naprès <script>"), "avant\n<pre>if (a &lt; b) **x**</pre>\naprès &lt;script&gt;");
  assert.equal(html("```\nouvert"), "<pre>ouvert</pre>");
  assert.equal(html('[x](javascript:alert(1)) [y](https://e.test/"onclick="z)'), '[x](javascript:alert(1)) [y](https://e.test/"onclick="z)');
  assert.equal(html("2 * 3 * 4 et a**b"), "2 * 3 * 4 et a**b");
  assert.ok(telegram.split("é".repeat(9000)).every(part => part.length <= 4000));
});

test("Telegram : documents natifs, seul sans légende ou album ordonné dans le sujet privé", async () => {
  const files = [{ name: "résumé.bin", mime: "application/octet-stream", size: 3, bytes: Uint8Array.of(0, 255, 128) },
    { name: "données.csv", mime: "text/csv", size: 2, bytes: Uint8Array.of(65, 10) }];
  const { line } = api(), requests: Request[] = [];
  line.fetch = async (url, init) => {
    const request = new Request(url, init);
    requests.push(request);
    const messages = files.map((_, message_id) => ({ message_id, document: { file_id: "id" } }));
    return Response.json({ ok: true, result: request.url.endsWith("sendDocument") ? messages[0] : messages });
  };
  const to = { conversation: "42", thread: "17" };
  await telegram.send(line, to, { text: "", files: files.slice(0, 1) });
  await telegram.send(line, to, { text: "<rapport>", files, quiet: true });
  assert.deepEqual(requests.map(r => r.url.split("/").at(-1)), ["sendDocument", "sendMediaGroup"]);
  const [single, album] = await Promise.all(requests.map(r => r.formData()));
  assert.equal(single!.has("caption"), false);
  assert.equal(album!.get("disable_notification"), "true");
  const media = JSON.parse(String(album!.get("media")));
  assert.deepEqual(media.map(({ type, caption }: { type: string; caption?: string }) => [type, caption]), [["document", "<rapport>"], ["document", undefined]]);
  for (const data of [single!, album!]) {
    assert.equal(data.get("chat_id"), "42");
    assert.equal(data.get("message_thread_id"), "17");
    for (const [index, part] of (data === single ? ["document"] : media.map((m: { media: string }) => m.media.replace(/^attach:\/\//, ""))).entries()) {
      const file = data.get(part) as File;
      assert.deepEqual([file.name, file.type, new Uint8Array(await file.arrayBuffer())], [files[index]!.name, files[index]!.mime, files[index]!.bytes]);
    }
  }
  let calls = 0;
  line.fetch = async () => { calls++; return Response.json({ ok: false, description: "parse PRIVATE" }, { status: 400 }); };
  await assert.rejects(telegram.send(line, to, { text: "", files }), e => e instanceof ConnectorError && e.kind === "refused" && !e.message.includes("PRIVATE"));
  assert.equal(calls, 1);
  line.fetch = async () => Response.json({ ok: true, result: [{ message_id: 1 }] });
  await assert.rejects(telegram.send(line, to, { text: "", files }), { kind: "unknown" });
});
