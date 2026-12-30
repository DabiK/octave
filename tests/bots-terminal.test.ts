// Les bots depuis un terminal : `octave bot` et l'écran /bots. Vrais processus (service, moteurs, Python), modèle simulé, aucun réseau.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { Screen } from "./fixtures/terminal.ts";
import { openPage, post, release, sandbox, services, timeout, until } from "./fixtures/service.ts";
import type { Box } from "./fixtures/service.ts";
import { runBotCommand } from "../bin/bot.ts";
import type { BotRuntime } from "../bin/bot.ts";
import { runChat } from "../bin/chat.ts";
import { UsageError, parseBotArgs, parseOctaveArgs, runOctave } from "../bin/octave.ts";
import type { Launch } from "../bin/octave.ts";
import type { BotReply, BotRequest } from "../gui/bot-contract.ts";
import { askBots, readService } from "../gui/server/service-client.ts";
import { BotStore } from "../src/bot/store.ts";
import { Goals } from "../src/bot/goals.ts";
import { Outbox } from "../src/bot/outbox.ts";
import { ChatUI } from "../src/chat-ui.ts";
import { ChatTheme } from "../src/chat-theme.ts";
import { runEngineTui } from "../src/engine/tui-client.ts";

const DOWN = "\x1b[B", TAB = "\t", ENTER = "\r", PAGE_DOWN = "\x1b[6~";

/** Le service lit les clés du dépôt d'Octave, jamais celles du terminal : un bot part avec elles. */
function box(t: TestContext): Box {
  const box = sandbox(t);
  writeFileSync(join(box.root, ".env.local"), `OPENCODE_GO_API_KEY=essai-sans-reseau\nPI_MODEL=opencode-go/deepseek-v4.1-flash\nNODE_OPTIONS=--import=${join(box.root, "modele.mjs")}\nESSAI_TRACES=${box.traces}\nESSAI_LIBERER=${box.free}\nESSAI_COPIE=${box.copying}\n`);
  return box;
}
/** `octave bot`, relié au vrai service ; rend son code et ses lignes. */
function commands(box: Box, extra: Partial<BotRuntime> = {}) {
  return async (...args: string[]) => {
    const lines: string[] = [];
    const code = await runBotCommand(args, { home: box.root, cwd: box.project, environment: box.environment, directory: box.directory, entry: join(box.root, "service.mjs"), release: release(box, "v1"),
      terminal: true, say: line => lines.push(line), ask: async () => false, ...extra });
    return { code, text: lines.join("\n") };
  };
}
/** L'écran d'`octave` dans un terminal simulé. */
function terminal(t: TestContext, box: Box) {
  const screen = new Screen(), signals = new EventEmitter();
  const chat: typeof runChat = options => runChat({ ...options, tui: (engine, more) => runEngineTui(engine, { ...more, terminalAdapter: screen, input: new PassThrough(), signals }) });
  t.after(() => { signals.emit("SIGTERM"); });
  let from = 0;
  return { screen, chat,
    open: () => { const done = chat({ home: box.root, cwd: box.project, environment: box.environment, flags: [], directory: box.directory, entry: join(box.root, "service.mjs"), release: release(box, "v1"), say() {}, ask: async () => false });
      done.catch(() => { /* Rendu à l'essai qui l'attend. */ }); return done; },
    async see(pattern: RegExp) {
      try { await until(() => pattern.test(screen.output.slice(from)), "écran", 20_000); }
      catch { assert.fail(`${pattern} absent de l'écran : ${screen.output.slice(from).replace(/\s+/g, " ").slice(-1500)}`); }
    },
    press(...keys: string[]) { from = screen.output.length; for (const key of keys) screen.input!(key); },
    type(line: string) { from = screen.output.length; screen.type(line); } };
}

test("octave bot n'est jamais envoyé au modèle comme une demande, et refuse ce qu'il ne connaît pas", () => {
  assert.deepEqual(parseOctaveArgs(["bot"]), { kind: "bot", args: [] });
  assert.deepEqual(parseOctaveArgs(["bots", "stop", "Nova"]), { kind: "bot", args: ["stop", "Nova"] });
  assert.deepEqual(parseOctaveArgs(["bot de veille : résume-le"]), { kind: "cli", args: ["bot de veille : résume-le"] });
  assert.deepEqual(parseBotArgs(["create", "Mon", "bot", "--folder", "../site", "--effort", "low"]), { action: "create", name: "Mon bot", folder: "../site", effort: "low", yes: false });
  assert.deepEqual(parseBotArgs(["remove", "Nova", "--yes"]), { action: "remove", name: "Nova", yes: true });
  for (const args of [["arrête"], ["create"], ["list", "Nova"], ["stop"], ["stop", "Nova", "--yes"], ["create", "Nova", "--model"], ["create", "Nova", "--model", "--effort"], ["create", "Nova", "--folder", "a", "--folder", "b"], ["open", "--force"]])
    assert.throws(() => parseBotArgs(args), UsageError, args.join(" "));
  const launches: Launch[] = [];
  runOctave(["bot", "stop", "Nova"], { home: "/o", node: "/n/node", environment: { PATH: "/usr/bin" }, say() {}, ensurePage: () => assert.fail("la page n'est pas nécessaire"), update: () => assert.fail(), terminal: false, window: () => "headless", handOver: launch => { launches.push(launch); } });
  assert.deepEqual([launches[0]!.args, launches[0]!.env.OCTAVE_ENV_FILE], [["/o/bin/bot.ts", "stop", "Nova"], "/o/.env.local"]);
});

test("un bot se crée, s'ouvre, s'arrête et se supprime au terminal, et l'app voit le même", timeout, async t => {
  const place = box(t), octave = commands(place), client = terminal(t, place);
  assert.match((await octave("list")).text, /not running in the background/);
  assert.deepEqual(services(place), [], "regarder ne lance rien");
  const made = await octave("create", "Mon", "bot", "--folder", ".");
  assert.deepEqual([made.code, made.text], [0, 'Mon bot is created and ready. Talk to it with octave bot open "Mon bot".']);
  assert.match((await octave()).text, /^Mon bot +ready +opencode-go\/deepseek-v4\.1-flash$/m);
  await assert.rejects(octave("create", "mon bot"), /already named/);
  await assert.rejects(octave("open", "Nova"), /No bot is named Nova\. Your bots: Mon bot\./);
  await assert.rejects(commands(place, { terminal: false })("open", "Mon bot"), /needs a terminal/);

  const page = await openPage(await place.open().link());
  const fromApp = async <A extends BotRequest["action"]>(request: BotRequest & { action: A }) => {
    const reply = await post(page.origin, "/api/bots", { launcher: page.access.launcher, ...request });
    assert.equal(reply.status, 200, reply.body);
    return JSON.parse(reply.body) as BotReply<A>;
  };
  const [bot] = (await fromApp({ action: "list" })).bots;
  assert.deepEqual([bot!.name, bot!.state, (await fromApp({ action: "get", bot: bot!.id })).bot.settings.folder], ["Mon bot", "idle", place.project]);

  const done = commands(place, { chat: client.chat })("open", "MON BOT");
  await client.see(/\/sessions to open another session/);
  client.type("retiens");
  await client.see(/variable posée/);
  client.type("/exit");
  assert.equal((await done).code, 0);

  assert.match((await octave("stop", "Mon bot")).text, /is stopped\. Its memory is kept/);
  assert.equal((await fromApp({ action: "list" })).bots[0]!.state, "stopped");
  assert.match((await octave()).text, /Mon bot +stopped/);
  assert.equal((await octave("start", bot!.id)).code, 0);
  assert.equal((await fromApp({ action: "list" })).bots[0]!.state, "idle");

  const kept = await octave("remove", "Mon bot");
  assert.deepEqual([kept.code, kept.text], [1, "Nothing was deleted."], "sans réponse, rien n'est supprimé");
  const questions: string[] = [];
  assert.equal((await commands(place, { ask: async question => { questions.push(question); return true; } })("remove", "Mon bot")).code, 0);
  assert.match(questions[0]!, /memory, goals and automations\? This cannot be undone/);
  assert.deepEqual((await fromApp({ action: "list" })).bots, []);
  assert.equal(existsSync(join(place.root, "auth", "bots", bot!.id)), false);
  assert.match((await octave()).text, /No bots yet/);
});

test("l'écran /bots crée un bot, ouvre sa conversation, répond à ses demandes et le supprime", timeout, async t => {
  const place = box(t), client = terminal(t, place), done = client.open();
  await client.see(/\/sessions to open another session/);
  client.type("/bots");
  await client.see(/\+ New bot/);
  client.press(ENTER);
  await client.see(/Name the new bot/);
  client.press("Nova", ENTER);
  await client.see(/octave {2}Nova/);
  await client.see(/\/sessions to open another session/);
  client.type("retiens");
  await client.see(/variable posée/);

  const info = readService(place.directory)!, [bot] = (await askBots(info, { action: "list" })).bots;
  const store = new BotStore(join(place.root, "auth", "bots", bot!.id));
  t.after(() => store.close());
  const outbox = new Outbox(store), goals = new Goals(store);
  outbox.saveChannel({ name: "Équipe", url: "http://127.0.0.1:9/" });
  const sent = outbox.send("Le site répond de nouveau.", "Équipe", undefined, "external");
  const goal = goals.propose({ title: "Lire le journal", why: "Être au courant", doneWhen: "Un résumé existe", review: "weekly", budget: 3 });

  await until(async () => (await askBots(info, { action: "list" })).bots[0]!.state === "idle", "tour sauvegardé");
  client.type("/bots");
  await client.see(/Nova.*Current · ready · 2 waiting for you/);
  client.press(TAB);
  await client.see(/Waiting for you +2 requests/);
  client.press(ENTER);
  await client.see(/Send to Équipe +Le site répond/);
  client.press(ENTER);
  await client.see(/Send this to Équipe\?/);
  await client.see(/read text from outside.*Le site répond de nouveau\./s);
  // « Later » vient d'abord : Entrée seule n'envoie rien.
  client.press(ENTER);
  await client.see(/Waiting for you +2 requests/);
  assert.equal(outbox.row(sent.id).status, "waiting");
  client.press(ENTER);
  await client.see(/Send to Équipe/);
  client.press(ENTER);
  await client.see(/Send this to Équipe\?/);
  client.press(DOWN, DOWN, ENTER);
  await client.see(/Waiting for you +1 request\b/);
  assert.equal(outbox.row(sent.id).status, "rejected");
  client.press(ENTER);
  await client.see(/Start this goal\?.*Done when: Un résumé existe/s);
  client.press(DOWN, ENTER);
  await client.see(/Nova · (ready|working).*Notifications/s);
  assert.equal(goals.list().find(item => item.id === goal.id)?.status, "active");

  client.press(DOWN, DOWN, DOWN, ENTER);
  await client.see(/Delete Nova\?.*Keep it/s);
  client.press(ENTER);
  await client.see(/Nova · (ready|working)/);
  client.press(DOWN, DOWN, DOWN, ENTER);
  await client.see(/Delete Nova\?/);
  client.press(DOWN, ENTER);
  assert.equal(await done, 0, "la conversation supprimée rend la main");
  assert.match(client.screen.output, /Nova is deleted\.\r\n$/, "rien ne propose d'y revenir");
  await until(() => !existsSync(join(place.root, "auth", "bots", bot!.id)), "dossier effacé");
});

test("un texte plus long que l'écran se lit en entier avant de répondre", async t => {
  const screen = new Screen();
  screen.rows = 24;
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: screen, theme: new ChatTheme(), onInterrupt() {} });
  ui.start("");
  t.after(() => ui.close());
  const about = Array.from({ length: 60 }, (_, index) => `ligne ${index + 1}.`).join("\n"), answer = ui.choose({ title: "Send?", about, items: [{ value: "later" }, { value: "yes" }] });
  await until(() => /ligne 1\..*PgUp PgDn read/s.test(screen.output), "début");
  assert.doesNotMatch(screen.output, /ligne 60\./);
  for (let page = 0; page < 10; page++) { screen.input!(PAGE_DOWN); await new Promise(done => setTimeout(done, 30)); }
  await until(() => /ligne 60\./.test(screen.output), "fin");
  for (let line = 1; line <= 60; line++) assert.ok(screen.output.includes(`ligne ${line}.`), `ligne ${line} sautée`);
  screen.input!(DOWN); screen.input!(ENTER);
  assert.equal(await answer, "yes");
});

test("octave bot lance le service comme octave le fait, par l'unité de démarrage quand il y en a une", timeout, async t => {
  const place = box(t);
  await assert.rejects(commands(place, { launch: async () => "lancé par l'unité" })("create", "Nova"), /lancé par l'unité/);
  assert.equal(readService(place.directory), undefined, "aucun autre service n'a démarré");
});
