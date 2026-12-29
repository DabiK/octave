// Un bot de bout en bout : vrai service, vrai moteur, vrai Python, page et hook par HTTP. Seul le modèle est simulé.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { BotReply, BotRequest } from "../gui/bot-contract.ts";
import { openWindow, readService, stopService } from "../gui/server/service-client.ts";
import { engineArgs } from "../gui/server/launch.ts";
import { parseServeArgs, parseSubagentsArgs } from "../src/cli-options.ts";
import { family, gone, http, openPage, post, sandbox, timeout, until } from "./fixtures/service.ts";

/** Le modèle du moteur suit la demande ; celui de la consolidation, dans le service, note la phrase lue dans l'échange. */
const MODEL = `import { appendFileSync } from "node:fs";
const python = (code, id) => ({ delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name: "python_repl", arguments: JSON.stringify({ code }) } }] }, finish_reason: "tool_calls" });
const say = content => ({ delta: { role: "assistant", content }, finish_reason: "stop" });
globalThis.fetch = async (url, options) => {
  const body = typeof options?.body === "string" ? JSON.parse(options.body) : undefined;
  if (!body?.messages) return Response.json({ data: [] });
  const flat = content => typeof content === "string" ? content : content.map(part => part.text ?? "").join("\\n");
  const last = body.messages.at(-1), text = flat(last.content), call = code => python(code, "appel-" + body.messages.length);
  let choice = say("prêt");
  if (!body.tools) {
    const { exchanges = [] } = JSON.parse(text), found = exchanges.find(item => JSON.stringify(item).includes("Lyon"));
    appendFileSync(__TRACE__, "consolidation\\n");
    choice = say(JSON.stringify({ summary: "Une ville notée.", operations: found ? [{ op: "add", text: "La personne vit à Lyon", about: "personne", kind: "person", sources: [found.id] }] : [] }));
  }
  else if (last.role === "tool") choice = say("résultat : " + (/\\n\\[stdout\\]\\n([^]*?)\\n+Reread with /.exec(text)?.[1] ?? "aucun"));
  else if (text.includes("note mon goût")) choice = call("compteur = 41\\nf = await memory.note('Aime le thé', about='personne', kind='preference')\\nprint(f.status)");
  else if (text.includes("Alerte Python")) choice = call("import os, signal\\nos.kill(os.getpid(), signal.SIGKILL)");
  else if (text.includes("que sais-tu")) choice = call("r = await memory.search('thé Lyon')\\nprint(compteur + 1, sorted(f.text for f in r))");
  else if (text.includes("Alerte disque")) choice = say("alerte lue");
  return new Response("data: " + JSON.stringify({ id: "essai", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, ...choice }] }) + "\\n\\ndata: [DONE]\\n\\n", { headers: { "content-type": "text/event-stream" } });
};
`;

test("un bot créé depuis la page apprend, reçoit un hook, consolide, et reprend seul au redémarrage du service", timeout, async t => {
  const box = sandbox(t), model = join(box.root, "bot-modele.mjs"), trace = join(box.root, "consolidations.txt"), entry = join(box.root, "service.mjs");
  writeFileSync(model, MODEL.replace("__TRACE__", JSON.stringify(trace)));
  // Le service n'hérite d'aucune clé ni option de la fenêtre : le bot lit celles du fichier d'Octave, comme chez la personne.
  writeFileSync(join(box.root, ".env.local"), `OPENCODE_API_KEY=essai-sans-reseau\nNODE_OPTIONS=--import=${model}\n`);
  writeFileSync(entry, `import ${JSON.stringify(model)};\n${readFileSync(entry, "utf8")}`);
  const first = await openPage(await box.open().link());
  const client = (page: { origin: string; access: { launcher: string } }) => async <A extends BotRequest["action"]>(request: BotRequest & { action: A }): Promise<BotReply<A>> => {
    const reply = await post(page.origin, "/api/bots", { launcher: page.access.launcher, ...request });
    assert.equal(reply.status, 200, reply.body);
    return JSON.parse(reply.body) as BotReply<A>;
  };
  let ask = client(first);
  assert.deepEqual((await ask({ action: "list" })).bots, []);
  assert.equal((await post(first.origin, "/api/bots", { launcher: "0".repeat(64), action: "list" })).status, 403, "une page sans droit ne voit aucun bot");
  assert.equal((await http(`${first.origin}/api/bots`)).status, 405);
  const refused = await post(first.origin, "/api/bots", { launcher: first.access.launcher, action: "get", bot: "b_absent" });
  assert.deepEqual([refused.status, refused.body], [422, "This bot does not exist."]);

  const { bot: { id } } = await ask({ action: "create", settings: { name: "Nova", folder: box.project, model: "opencode-go/deepseek-v4.1-flash", consolidation: { model: "", time: "03:00", nightly: false, weekly: false, monthly: false } } });
  const state = async () => (await ask({ action: "get", bot: id })).bot.state;
  await until(async () => await state() === "idle", "démarrage du bot");
  const { link } = await ask({ action: "open", bot: id }), page = await openPage(link);
  assert.equal(await page.turn("note mon goût"), "résultat : active");
  assert.equal(await page.turn("Je vis à Lyon depuis 2020"), "prêt");
  const known = async () => (await ask({ action: "memory", bot: id })).facts.map(fact => [fact.text, fact.trust]).sort();
  assert.deepEqual(await known(), [["Aime le thé", "agent"]]);

  const { automation, secret } = await ask({ action: "automation", bot: id, draft: { name: "Serveur", instruction: "Dis si c'est grave", enabled: true, trigger: { type: "hook" } } });
  const url = automation.trigger.type === "hook" ? automation.trigger.url : assert.fail();
  assert.equal((await http(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, body: "Alerte disque : 95 %" })).status, 202);
  await until(async () => (await ask({ action: "activity", bot: id })).items.some(item => item.type === "in" && item.status === "answered"), "hook traité");

  await until(async () => await state() === "idle", "repos");
  // La liste du projet et un simple `octave --resume` ne montrent que les conversations de la personne.
  assert.deepEqual([existsSync(join(box.project, ".harness-state", "sessions", page.session)), existsSync(join(box.root, "auth", "bots", id, "sessions", page.session))], [false, true]);
  await ask({ action: "consolidate", bot: id, kind: "night" });
  await until(async () => (await ask({ action: "get", bot: id })).bot.passes[0]?.status === "done", "consolidation");
  assert.deepEqual(await known(), [["Aime le thé", "agent"], ["La personne vit à Lyon", "agent"]], "un fait consolidé reste une déduction de l'agent");
  assert.equal(readFileSync(trace, "utf8"), "consolidation\nconsolidation\n", "le texte du hook passe dans un appel à part");

  const service = readService(box.directory)!, rows = family(service.pid);
  await stopService(box.directory, service, { force: true });
  await gone(rows);
  const again = await openPage(await box.open().link());
  assert.notEqual(again.session, page.session, "une fenêtre qui s'ouvre ne prend pas la session du bot");
  ask = client(again);
  await until(async () => await state() === "idle", "le bot revient seul");
  const back = await openPage((await ask({ action: "open", bot: id })).link);
  // La page montre toute la conversation : elle relit le journal d'avant la reprise.
  const journal = await post(back.origin, "/api/journal", { launcher: back.access.launcher, session: page.session });
  assert.equal(journal.status, 200, journal.body);
  assert.match(journal.body, /Je vis à Lyon depuis 2020/);
  assert.equal(await back.turn("que sais-tu"), "résultat : 42 ['Aime le thé', 'La personne vit à Lyon']", "Python et mémoire sont revenus");
  // Python mort, le bot n'entendrait plus rien : son moteur sort, et le service le relance avec sa conversation.
  const before = (await ask({ action: "get", bot: id })).bot.sessionId, inbound = async () => (await ask({ action: "activity", bot: id })).items.filter(item => item.type === "in").map(item => item.status);
  const alert = async (body: string) => assert.equal((await http(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, body })).status, 202);
  await alert("Alerte Python");
  await until(async () => { const { bot } = await ask({ action: "get", bot: id }); return bot.state === "idle" && bot.sessionId !== before; }, "relance après la mort de Python");
  await alert("Alerte disque : 99 %");
  await until(async () => (await inbound())[0] === "answered", "hook après la relance");
  assert.deepEqual(await inbound(), ["answered", "failed", "answered"]);
  // Reprise depuis la liste des sessions, la conversation du bot revient avec lui, pas dans un moteur ordinaire.
  await until(async () => await state() === "idle", "repos");
  const { bot: { sessionId } } = await ask({ action: "stop", bot: id }), resumed = await post(again.origin, "/api/start", { launcher: again.access.launcher, folder: box.project, resume: sessionId });
  assert.equal(resumed.status, 200, resumed.body);
  assert.match((JSON.parse(resumed.body) as { engine: string }).engine, /^b\d+$/);
  assert.equal(await state(), "idle");
  // `octave --gui --resume`, même avec l'identifiant d'avant la reprise.
  const line = await openPage(await box.open({ engine: ["--resume", page.session.slice(0, 8)] }).link());
  assert.equal(line.session, (await ask({ action: "get", bot: id })).bot.sessionId);
  // Et la commande `octave --resume` d'un terminal rejoint le même moteur.
  const closed = new AbortController();
  for await (const event of openWindow(readService(box.directory)!, { terminal: true, folder: box.project, flags: ["--resume", page.session.slice(0, 8)], environment: box.environment, envFile: join(box.root, ".env.local") }, closed.signal)) {
    if (event.type !== "opened") { assert.equal(event.type === "session" && event.session.id, line.session); break; }
  }
  closed.abort();
  const traces = readFileSync(join(box.directory, "service.log"), "utf8");
  for (const word of ["Lyon", "thé", "Nova", secret!]) assert.equal(traces.includes(word), false, `« ${word} » n'a rien à faire dans le journal du service`);
  await ask({ action: "remove", bot: id });
  assert.equal(existsSync(join(box.root, "auth", "bots", id)), false);
});

test("--bot est réservé au moteur du service et n'accepte qu'un dossier absolu", () => {
  const args = engineArgs("/e", "/cli.ts", ["http://127.0.0.1:1"], ["--bot", "/reglages/bots/b_1", "--resume", "00000000-0000-4000-8000-000000000000", "--model", "a/b"]);
  assert.equal(args[0], "--disable-warning=ExperimentalWarning");
  const parsed = parseSubagentsArgs(args.slice(3));
  assert.deepEqual([parseServeArgs(parsed.args.slice(1)).bot, parsed.model], ["/reglages/bots/b_1", "a/b"]);
  assert.equal(engineArgs("/e", "/cli.ts", [], [])[0], "--env-file-if-exists=/e");
  assert.throws(() => parseServeArgs(["--bot", "relatif"]), /Usage/);
  assert.throws(() => parseServeArgs(["--bot", "/a", "--bot", "/b"]), /Usage/);
});
