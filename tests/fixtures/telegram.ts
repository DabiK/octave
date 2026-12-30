// Une API Telegram locale, pour un vrai service : elle garde les messages, et note ce que le bot envoie. Aucun réseau.
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Box } from "./service.ts";
import { until } from "./service.ts";

export const TOKEN = `123456:${"A".repeat(35)}`;
interface Message { text: string; reply_markup?: { inline_keyboard: { text: string; callback_data: string }[][] } }

export async function fakeTelegram(t: TestContext, box: Box) {
  const updates: ({ update_id: number } & Record<string, unknown>)[] = [], sent: Message[] = [], methods: string[] = [], from = { id: 42, is_bot: false, first_name: "Camille", username: "camille" }, chat = { id: 42, type: "private" };
  let update = 0, waiting: { response: ServerResponse; timer: NodeJS.Timeout } | undefined;
  const reply = (response: ServerResponse, result: unknown) => { response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, result })); };
  const flush = () => {
    const found = waiting && [...updates];
    if (!found?.length) return;
    clearTimeout(waiting!.timer);
    reply(waiting!.response, found);
    waiting = undefined;
  };
  const server = createServer((request, response) => void (async () => {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(request.url!)!, values = JSON.parse(body);
    methods.push(method!);
    if (token !== TOKEN) { response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" })); return; }
    if (method === "getMe") reply(response, { id: 9, is_bot: true, first_name: "Nova", username: "nova_bot" });
    else if (method === "getWebhookInfo") reply(response, { url: "" });
    else if (method === "sendMessage") { sent.push(values); reply(response, { message_id: 1000 + sent.length }); }
    else if (method === "getUpdates") {
      waiting?.response.destroy();
      // Un numéro confirme tout ce qui le précède : Telegram ne le redonnera plus, même à une demande sans numéro.
      updates.splice(0, updates.filter(item => item.update_id < Number(values.offset ?? 0)).length);
      // Une attente courte : fermer le service ne doit pas dépendre d'elle.
      const mine = waiting = { response, timer: setTimeout(() => { if (waiting === mine) waiting = undefined; reply(response, []); }, 1000) };
      response.on("close", () => { clearTimeout(mine.timer); if (waiting === mine) waiting = undefined; });
      flush();
    } else reply(response, true);
  })().catch(() => response.destroy()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  // Le service n'hérite pas des options de Node : la fausse API se branche dans son point d'entrée. Tout autre appel échoue, un essai ne sort jamais.
  const entry = join(box.root, "service.mjs"), patch = join(box.root, "telegram.mjs"), patience = join(box.root, "patience");
  writeFileSync(patch, `import { writeFileSync } from "node:fs";
import { getDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
const real = globalThis.fetch;
globalThis.fetch = async (url, options) => { if (!String(url).startsWith("https://api.telegram.org/")) throw new TypeError("Aucun réseau pendant un essai."); writeFileSync(${JSON.stringify(patience)}, String(getDefaultAutoSelectFamilyAttemptTimeout())); return real(String(url).replace("https://api.telegram.org", "http://127.0.0.1:${(server.address() as AddressInfo).port}"), options); };
`);
  writeFileSync(entry, `import ${JSON.stringify(patch)};\n${readFileSync(entry, "utf8")}`);
  return { sent, methods, /** Temps que le service laisse à une adresse pour répondre. */ patience: () => Number(readFileSync(patience, "utf8")), texts: () => sent.map(item => item.text),
    write(text: string) { updates.push({ update_id: ++update, message: { message_id: update, date: Math.floor(Date.now() / 1000), from, chat, text } }); flush(); },
    press(label: string) {
      const button = sent.flatMap(item => item.reply_markup?.inline_keyboard.flat() ?? []).findLast(item => item.text === label)!;
      updates.push({ update_id: ++update, callback_query: { id: `q${update}`, from, data: button.callback_data } });
      flush();
    },
    says: (pattern: RegExp) => until(() => sent.some(item => pattern.test(item.text)), `Telegram : ${pattern}`) };
}
