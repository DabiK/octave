// Les bots depuis un terminal : `octave bot` et l'écran /bots. Vrais processus (service, moteurs, Python), modèle simulé, aucun réseau.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Screen } from "./fixtures/terminal.ts";
import { openPage, post, release, sandbox, services, timeout, until } from "./fixtures/service.ts";
import { fakeTelegram, TOKEN } from "./fixtures/telegram.ts";
import type { Box } from "./fixtures/service.ts";
import { runBotCommand, secretReader } from "../bin/bot.ts";
import type { BotRuntime } from "../bin/bot.ts";
import { runChat } from "../bin/chat.ts";
import { UsageError, parseBotArgs, parseOctaveArgs, runOctave } from "../bin/octave.ts";
import type { Launch } from "../bin/octave.ts";
import type { BotReply, BotRequest, BotSettings } from "../gui/bot-contract.ts";
import { settingsChange } from "../gui/server/bots.ts";
import { askBots, openWindow, readService, stopService } from "../gui/server/service-client.ts";
import type { ServiceInfo } from "../gui/server/service-client.ts";
import { browseBots } from "../src/chat-bots.ts";
import { botSettings } from "../src/chat-bot-settings.ts";
import { BotStore } from "../src/bot/store.ts";
import { Goals } from "../src/bot/goals.ts";
import { Outbox } from "../src/bot/outbox.ts";
import { ChatUI } from "../src/chat-ui.ts";
import { ChatTheme } from "../src/chat-theme.ts";
import { runEngineTui } from "../src/engine/tui-client.ts";

const DOWN = "\x1b[B", TAB = "\t", ENTER = "\r", PAGE_DOWN = "\x1b[6~", ESC = "\x1b", SAVE = "\x13", CLEAR = "\x15";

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
      terminal: true, say: line => lines.push(line), ask: async () => false, secret: async () => assert.fail("aucun secret attendu"), ...extra });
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
  assert.deepEqual([made.code, made.text], [0, 'Mon bot is created and ready. Talk to it with octave bot open \'Mon bot\'.']);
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
  // Relancé encore sans que personne lui ait parlé, il a toujours sa conversation.
  await octave("stop", "Mon bot"); await octave("start", "Mon bot");
  assert.equal((await fromApp({ action: "get", bot: bot!.id })).bot.unread, 0, "aucune conversation perdue à signaler");
  client.press();
  const back = commands(place, { chat: client.chat })("open", "Mon bot");
  await client.see(/variable posée/);
  client.type("/exit");
  assert.equal((await back).code, 0);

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

  client.press(DOWN, DOWN, DOWN, DOWN, ENTER);
  await client.see(/Delete Nova\?.*Keep it/s);
  client.press(ENTER);
  await client.see(/Nova · (ready|working)/);
  client.press(DOWN, DOWN, DOWN, DOWN, ENTER);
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
  // Un réglage invalide se dit en une phrase.
  const wrong = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/bot.ts", import.meta.url)), "list"], { encoding: "utf8", env: { ...place.environment, HARNESS_AUTH_DIR: "relatif" } });
  assert.deepEqual([wrong.status, wrong.stderr.replace(/^\(node.*\n|^\(Use.*\n/gm, "")], [1, "[error] HARNESS_AUTH_DIR must be an absolute path.\n"]);
});

/** Une liste ouverte dans un terminal simulé, et de quoi cliquer sur l'une de ses lignes. */
async function list(t: TestContext, columns: number, options: Parameters<ChatUI["choose"]>[0]) {
  const screen = new Screen();
  [screen.columns, screen.rows] = [columns, 24];
  const ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: screen, theme: new ChatTheme(), onInterrupt() {} });
  ui.start("");
  t.after(() => ui.close());
  const picked = ui.choose(options), shown = ui as unknown as { tui: { renderedOverlayLayouts: { row: number; col: number; width: number }[]; overlayStack: { component: { render(width: number): string[] } }[] } };
  await until(() => shown.tui.renderedOverlayLayouts.length, "liste affichée");
  const place = () => { const { row, col, width } = shown.tui.renderedOverlayLayouts.at(-1)!; return { row, col, lines: shown.tui.overlayStack.at(-1)!.component.render(width) }; };
  return { screen, picked, lines: () => place().lines.join("\n"),
    mouse(button: number, label: string) { const { row, col, lines } = place(), y = row + lines.findIndex(line => line.includes(label)) + 1; for (const end of button === 0 ? ["M", "m"] : ["M"]) screen.input!(`\x1b[<${button};${col + 6};${y}${end}`); } };
}
const ANSWERS = [{ value: "later", label: "Later" }, { value: "yes", label: "Send" }, { value: "no", label: "Reject" }];

test("un bot qui n'a pas démarré n'est pas confondu avec ceux que le service relance", timeout, async t => {
  const place = box(t), octave = commands(place);
  for (const name of ["Un", "Deux", "Trois"]) assert.equal((await octave("create", name)).code, 0);
  assert.equal(await stopService(place.directory, readService(place.directory)!, { force: true }), true);
  // Le service relancé démarre aussi les trois autres : leurs moteurs n'ont pas encore d'identifiant, celui-ci n'en aura jamais.
  const wrong = await octave("create", "Mauvais", "--model", "inconnu/modele");
  assert.deepEqual([wrong.code, /Mauvais did not start\./.test(wrong.text), /\/login/.test(wrong.text)], [1, true, false], wrong.text);
});

test("un clic choisit la ligne visée, même sous un titre de plusieurs lignes", async t => {
  const { mouse, picked, lines } = await list(t, 60, { title: "Send this to the operations and on-call channel for the west region?", about: "Bonjour", items: ANSWERS });
  assert.doesNotMatch(lines().split("\n")[0]!, /region/, "le titre passe à la ligne");
  mouse(0, "Later");
  assert.equal(await picked, "later");
});

test("la molette fait lire un long message, sans changer la réponse choisie", async t => {
  const { screen, mouse, picked, lines } = await list(t, 80, { title: "Send this?", about: Array.from({ length: 40 }, (_, index) => `ligne ${index + 1}`).join("\n"), items: ANSWERS });
  assert.match(lines(), /Lines 1 to/);
  mouse(65, "ligne 2");
  await until(() => /Lines 4 to/.test(lines()), "texte défilé");
  screen.input!(ENTER);
  assert.equal(await picked, "later");
  // Court, il n'a rien à faire défiler : la réponse ne bouge pas davantage.
  const short = await list(t, 80, { title: "Send this?", about: "Bonjour", items: ANSWERS });
  short.mouse(65, "Bonjour");
  short.screen.input!(ENTER);
  assert.equal(await short.picked, "later");
});

test("une séquence de terminal dans un nom ou un message ne s'exécute pas", async t => {
  const { screen, picked } = await list(t, 80, { title: "Waiting", items: [{ value: "0", label: "Envoi\x1b]0;piégé\x07", description: "texte\x1b]52;c;cGllZ2U=\x07 \x1b[2Jsuite" }] });
  assert.match(screen.output, /Envoi.*texte/);
  // La sortie brute : `output` retire déjà ces séquences.
  assert.doesNotMatch(screen.raw, /\x1b\]52;|\x1b\]0;piégé/);
  screen.input!("\x1b");
  await picked;
});

/** Le service vu de l'écran /bots, sans processus : chaque demande est notée. */
function desk(answers: (request: BotRequest) => unknown) {
  const asked: BotRequest[] = [];
  return { asked, bots: { ask: async (request: BotRequest) => { asked.push(request); return answers(request); }, open: async () => assert.fail("rien à ouvrir") } as never };
}
const NOVA = { id: "b_1", name: "Nova", state: "idle" as const, model: "essai/m", unread: 51, waiting: 1 };

test("les notifications montrées sont lues, les autres non, et un objectif dit ce qu'il coûte", async t => {
  const screen = new Screen(), theme = new ChatTheme(), ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: screen, theme, onInterrupt() {} });
  ui.start("");
  t.after(() => ui.close());
  const items = Array.from({ length: 50 }, (_, index) => ({ id: `n_${index}`, bot: "b_1", at: new Date().toISOString(), kind: "message", title: `Avis ${index}`, text: "…", read: false }));
  const goal = { id: "g_1", status: "claimed", title: "Ranger", why: "", doneWhen: "tout est rangé", review: "daily", budget: 40, log: Array.from({ length: 12 }, (_, index) => ({ at: "", kind: "evidence", text: `preuve ${index}` })) };
  const older = [{ ...items[0]!, id: "n_vieux", title: "Avis ancien" }, { ...items[0]!, id: "n_lu", title: "Déjà lu", read: true }];
  const { asked, bots } = desk(request => request.action === "list" ? { bots: [NOVA] } : request.action === "get" ? { bot: { ...NOVA, outbox: [], proposals: [], goals: [goal] } } : request.action === "notifications" ? request.before ? { items: older, more: true } : { items, more: true } : {});
  const shown = t.mock.method(ui, "showView"), done = browseBots({ ui, theme, bots, current: "", open: async () => {}, models: async () => [], deleting() {} });
  const see = (pattern: RegExp) => until(() => pattern.test(screen.output), String(pattern), 5000);
  await see(/New bot/);
  screen.input!(TAB);
  await see(/Waiting for you/);
  screen.input!(ENTER);
  await see(/Review: daily, up to 40 paid turns in between/);
  screen.input!(PAGE_DOWN); screen.input!(PAGE_DOWN);
  await see(/2 earlier pieces of evidence are not shown/);
  screen.input!("\x1b");
  await until(() => asked.filter(item => item.action === "get").length === 2, "retour au menu");
  for (const key of [DOWN, DOWN, ENTER]) screen.input!(key);
  await done;
  assert.deepEqual(asked.slice(-2), [{ action: "notifications", bot: "b_1", before: "n_49" }, { action: "read", bot: "b_1", ids: [...items, ...older].map(item => item.id) }]);
  // Le panneau s'ouvre en haut de la liste ; la suite se lit en descendant.
  await see(/Avis 0/);
  assert.match(shown.mock.calls[0]!.arguments[1], /Avis 49[^]*Avis ancien[^]*Déjà lu/);
});

test("un bot illisible, une fois restauré, se gère de nouveau depuis /bots", async t => {
  const screen = new Screen(), theme = new ChatTheme(), ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: screen, theme, onInterrupt() {} });
  ui.start("");
  t.after(() => ui.close());
  let restored = false;
  const { bots } = desk(request => {
    if (request.action === "list") return { bots: [{ ...NOVA, state: "error", unreadable: true }] };
    if (!restored) throw new Error("This bot's data cannot be read.");
    return { bot: { ...NOVA, outbox: [], proposals: [], goals: [] } };
  });
  const see = (pattern: RegExp) => until(() => pattern.test(screen.output), String(pattern), 5000);
  const done = browseBots({ ui, theme, bots, current: "", open: async () => {}, models: async () => [], deleting() {} });
  await see(/New bot/);
  screen.input!(ENTER);
  await see(/Its data cannot be read/);
  restored = true;
  screen.input!("\x1b");
  await until(() => (screen.output.match(/New bot/g) ?? []).length > 1, "liste rouverte", 5000);
  screen.input!(ENTER);
  await see(/Nova · ready/);
  screen.input!("\x1b");
  await until(() => (screen.output.match(/New bot/g) ?? []).length > 2, "liste rouverte", 5000);
  screen.input!("\x1b");
  await done;
});

test("sans compte, le bot créé existe et le terminal dit comment en connecter un ; l'ouvrir libère la session quittée", timeout, async t => {
  const place = sandbox(t), octave = commands(place);
  writeFileSync(join(place.root, ".env.local"), `PI_MODEL=opencode-go/deepseek-v4.1-flash\nNODE_OPTIONS=--import=${join(place.root, "modele.mjs")}\nESSAI_TRACES=${place.traces}\n`);
  const made = await octave("create", "$(touch x)");
  assert.equal(made.code, 0);
  assert.match(made.text, /is created\.[^]*is running, but cannot answer yet\.[^]*open it with octave bot open '\$\(touch x\)', then type \/login\./);
  const again = await octave("start", "$(touch x)");
  assert.equal(again.code, 0);
  assert.match(again.text, /then type \/login\./);
  // Aucun moteur n'a démarré : l'ouvrir échouerait aussi.
  const wrong = await octave("create", "Mauvais", "--model", "inconnu/modele");
  assert.equal(wrong.code, 1);
  assert.match(wrong.text, /Mauvais is created\.[^]*Mauvais did not start\./);
  assert.doesNotMatch(wrong.text, /\/login/);
  await assert.rejects(octave("create", "$(touch x)"), /already named/);
  // Déjà démarré une fois, il garde sa conversation, mais plus rien ne tourne quand son dossier a disparu.
  const away = join(place.root, "parti");
  mkdirSync(away);
  assert.equal((await octave("create", "Nova", "--folder", away)).code, 0);
  await octave("stop", "Nova");
  renameSync(away, `${away}-ailleurs`);
  const gone = await octave("start", "Nova");
  assert.equal(gone.code, 1);
  assert.match(gone.text, /^Nova did not start\. .*older not found/);
  assert.doesNotMatch(gone.text, /\/login/);

  const info = readService(place.directory)!, stop = new AbortController(), bot = (await askBots(info, { action: "list" })).bots.find(item => item.name !== "Mauvais");
  t.after(() => stop.abort());
  const window = async () => {
    let id = "";
    for await (const event of openWindow(info, { terminal: true, folder: place.project, flags: [], environment: place.environment, envFile: join(place.root, "absent.env") }, stop.signal)) {
      if (event.type === "opened") id = event.window;
      if (event.type === "session") return { id, session: event.session.id };
      if (event.type === "error") assert.fail(event.message);
    }
    return assert.fail("fenêtre fermée");
  };
  const held = openWindow(info, { terminal: true, folder: place.project, flags: [], environment: place.environment, envFile: join(place.root, "absent.env") }, stop.signal);
  let left = "", first = "";
  while (!left) { const { value } = await held.next(); if (value?.type === "opened") first = value.window; if (value?.type === "session") left = value.session.id; if (value?.type === "error") assert.fail(value.message); }
  await askBots(info, { action: "open", bot: bot!.id }, first);
  assert.equal((await window()).session, left, "une autre fenêtre reprend la session quittée");
});

test("un bot se relie à Telegram au terminal, y répond, obéit aux commandes et se déconnecte", timeout, async t => {
  const place = box(t), telegram = await fakeTelegram(t, place);
  let code = "";
  const lines: string[] = [], octave = commands(place, { secret: async () => TOKEN, say: line => { lines.push(line); const found = /start=(\w+)/.exec(line)?.[1]; if (found) { code = found; telegram.write(`/start ${found}`); } } });
  await octave("create", "Mon bot");
  await assert.rejects(octave("disconnect", "Mon bot"), /Mon bot is not connected to Telegram\./);
  assert.equal((await octave("connect", "Mon bot", "Telegram")).code, 0);
  const shown = lines.join("\n");
  assert.match(shown, /1\. In Telegram, open @BotFather[^]*Mon bot is connected to Telegram, as @nova_bot\.\nOpen https:\/\/t\.me\/nova_bot\?start=\w{10}\nor send \w{10} to @nova_bot in Telegram\.[^]*Mon bot now answers you in Telegram/);
  assert.equal(shown.includes(TOKEN), false);
  await telegram.says(/^You are connected to Mon bot\./);
  // Celui de Node, 250 ms, coupe un serveur lointain avant sa réponse.
  assert.ok(telegram.patience() >= 2000);
  await octave("connect", "Mon bot");
  assert.match(lines.at(-1)!, /^Mon bot is already connected to Telegram, as @nova_bot\. Online, for @camille\./);

  // Un vrai tour, avec un vrai moteur et Python.
  telegram.write("retiens");
  await telegram.says(/^variable posée$/);
  telegram.write("relis");
  await telegram.says(/^la variable vaut 42$/);
  // Pendant un tour, les commandes répondent, et l'arrêt n'attend pas.
  telegram.write("attends");
  const info = readService(place.directory)!, bot = async () => (await askBots(info, { action: "list" })).bots[0]!;
  await until(async () => (await bot()).state === "working", "tour en cours");
  await until(() => telegram.methods.includes("sendChatAction"), "« écrit… » pendant le tour");
  telegram.write("/status");
  await telegram.says(/<b>Mon bot<\/b> is working\.[^]*Context: \d+% used/);
  telegram.write("/effort");
  await telegram.says(/^The reasoning effort is/);
  telegram.write("/stop");
  await telegram.says(/^Stopping\./);
  await telegram.says(/^Stopped before the end\.$/);
  telegram.write("/compact");
  await telegram.says(/^The conversation will be summarized/);
  telegram.write("/new");
  await telegram.says(/^Start a new conversation\?/);
  const { sessionId } = await bot();
  telegram.press("Start a new one");
  await telegram.says(/^New conversation\./);
  await until(async () => { const { state, sessionId: next } = await bot(); return state === "idle" && next !== undefined && next !== sessionId; }, "nouvelle conversation");
  telegram.write("bonjour");
  await telegram.says(/^prêt$/);

  assert.equal((await octave("disconnect", "Mon bot", "telegram")).code, 0);
  assert.match(lines.at(-1)!, /^Mon bot is disconnected from Telegram\./);
  assert.deepEqual((await askBots(info, { action: "get", bot: (await bot()).id })).bot.links, []);
  assert.equal(code.length, 10);
});

test("l'écran /bots relie Telegram, attend le code, puis le retire", timeout, async t => {
  const place = box(t), telegram = await fakeTelegram(t, place), { screen, chat, see, press, type } = terminal(t, place), octave = commands(place, { chat });
  await octave("create", "Nova");
  const opened = octave("open", "Nova");
  await see(/ready/);
  type("/bots");
  await see(/New bot/);
  press(TAB);
  await see(/Connections/);
  press(DOWN, DOWN, ENTER);
  await see(/Connect Nova to Telegram[^]*Bot token: hidden while you type/);
  press(...TOKEN, ENTER);
  await see(/Link your Telegram account/);
  assert.equal(screen.output.includes(TOKEN), false);
  telegram.write(`/start ${/start=(\w{10})/.exec(screen.output)![1]}`);
  // La fenêtre se ferme seule.
  await see(/Nova now answers you in Telegram\./);
  await see(/Settings +Name, identity/);
  press("\x1b");
  await see(/New bot/);
  press("\x1b");
  telegram.write("bonjour");
  await see(/Message from Telegram\./);
  await telegram.says(/^prêt$/);
  type("/bots");
  await see(/New bot/);
  press(TAB);
  await see(/Connections/);
  press(DOWN, DOWN, ENTER);
  await see(/Telegram · @nova_bot[^]*Online, for @camille/);
  press(DOWN, DOWN, ENTER);
  // De retour au menu du bot : plus rien n'est relié. L'annonce et le menu se dessinent dans un ordre ou dans l'autre.
  await see(/Nova is disconnected from Telegram\./);
  await see(/Talk to it from a messaging app/);
  press("\x1b");
  await see(/New bot/);
  press("\x1b");
  type("/exit");
  await opened;
});

test("les réglages d'un bot se changent tous au terminal, et un refus garde la saisie", timeout, async t => {
  const place = box(t), octave = commands(place), { open, see, press, type } = terminal(t, place);
  await octave("create", "Nova");
  const info = readService(place.directory)!, { id } = (await askBots(info, { action: "list" })).bots[0]!;
  const now = async () => (await askBots(info, { action: "get", bot: id })).bot;
  const done = open();
  await see(/\/sessions to open another session/);
  type("/bots");
  await see(/Nova/);
  press(TAB);
  await see(/Settings +Name, identity/);
  press(DOWN, DOWN, DOWN, DOWN, ENTER);
  await see(/Settings · Nova[^]*Identity +not written yet[^]*Folder +its own folder[^]*Model +Octave's default, opencode-go\/deepseek-v4\.1-flash[^]*Notifications +at any hour/);
  /** Va à la ligne voulue, change, et attend le retour à la liste. La liste rouvre sur la dernière ligne choisie. */
  let line = 0;
  const pick = (to: number) => { const keys = Array.from({ length: to - line }, () => DOWN); line = to; press(...keys, ENTER); };

  pick(1);
  await see(/Who it is, how it speaks[^]*Ctrl\+S save/);
  press(..."Tu es Nova.", ENTER, ..."Réponds court.", ESC);
  await see(/Esc again to lose your changes/);
  press(SAVE);
  await see(/Identity +Tu es Nova\./);
  assert.equal((await now()).settings.soul, "Tu es Nova.\nRéponds court.");

  pick(2);
  await see(/Leave it empty for its own folder/);
  press(..."/nulle/part", ENTER);
  await see(/Move Nova to \/nulle\/part\?/);
  press(DOWN, ENTER);
  await see(/Folder not found\.[^]*\/nulle\/part/);
  press(CLEAR, ...place.project, ENTER);
  await see(/Its memory stays/);
  press(DOWN, ENTER);
  await see(/Folder +\S*projet/);
  assert.equal((await now()).settings.folder, place.project);

  pick(3);
  await see(/Default +Current · The model Octave uses/);
  press(..."v4.1-flash", ENTER);
  await see(/Model +opencode-go\/deepseek-v4\.1-flash/);

  pick(4);
  await see(/Reasoning effort/);
  press(DOWN, DOWN, DOWN, ENTER);
  await see(/Effort +low/);

  pick(5);
  await see(/Zero turns this off/);
  press(CLEAR, ..."beaucoup", ENTER);
  await see(/Recall must be from 0 to 20 memories\.[^]*beaucoup/);
  press(CLEAR, "0", ENTER);
  await see(/Memories recalled +off/);

  pick(7);
  await see(/Filter:/);
  press(..."Reykjavik", ENTER);
  await see(/Time zone +Atlantic\/Reykjavik/);

  pick(8);
  await see(/Every month +on/);
  press(ENTER);
  await see(/Hour of these passes/);
  press(CLEAR, ..."25:00", ENTER);
  await see(/Times must look like 03:00\./);
  press(CLEAR, ..."04:15", ENTER);
  await see(/Hour +04:15/);
  press(DOWN, DOWN, DOWN, ENTER);
  await see(/Every month +off/);
  press(ESC);
  await see(/Consolidation +04:15, every night, week/);

  pick(9);
  await see(/Before a message leaves/);
  press(DOWN, ENTER);
  await see(/Messages it sends +leave on their own/);

  pick(10);
  await see(/Add a webhook/);
  press(ENTER);
  await see(/Name of this webhook/);
  press(..."Journal", ENTER);
  await see(/Address of Journal/);
  press(CLEAR, ..."ftp://journal", ENTER);
  await see(/The address must be an http or https URL[^]*Journal/);
  press(ENTER);
  await see(/Address of Journal/);
  press(CLEAR, ..."https://journal.exemple.test/", ENTER);
  await see(/Journal +on · https:\/\/journal\.exemple\.test\//);
  press(ESC);
  await see(/Webhooks +1 address/);

  pick(11);
  await see(/Quiet hours +off/);
  press(ENTER);
  await see(/Nothing rings/);
  press(CLEAR, ..."la nuit", ENTER);
  await see(/Write them like 22:00 to 07:30\./);
  press(CLEAR, ..."21:30 to 07:00", ENTER);
  await see(/Quiet hours +21:30 to 07:00/);
  press(DOWN, DOWN, DOWN, ENTER);
  await see(/Approvals +off/);
  press(ESC);
  await see(/Notifications +quiet from 21:30 to 07:00/);

  const { settings, channels } = await now();
  assert.deepEqual([settings.model, settings.effort, settings.recall, settings.timezone, settings.consolidation.time, settings.consolidation.monthly, settings.outbox, settings.notifications.quiet, settings.notifications.muted],
    ["opencode-go/deepseek-v4.1-flash", "low", 0, "Atlantic/Reykjavik", "04:15", false, "allow", { from: "21:30", to: "07:00" }, ["approval"]]);
  assert.equal(channels.some(({ name, url, enabled }) => name === "Journal" && url === "https://journal.exemple.test/" && enabled), true);
  press(ESC);
  await see(/Settings +Name, identity/);
  press(ESC);
  await see(/New bot/);
  press(ESC);
  type("/exit");
  assert.equal(await done, 0);
});

test("une identité refusée ne se perd pas sur un Échap, et changer une ligne n'en change pas une autre", async t => {
  const screen = new Screen(), theme = new ChatTheme(), ui = new ChatUI({ output: new PassThrough(), terminal: true, terminalAdapter: screen, theme, onInterrupt() {} });
  ui.start("");
  t.after(() => ui.close());
  const settings: BotSettings = { name: "Nova", soul: "avant", folder: "", model: "parti/modele", effort: "", timezone: "UTC", recall: 5, sessions: 3, outbox: "ask",
    consolidation: { model: "", time: "03:00", nightly: true, weekly: true, monthly: true }, notifications: { desktop: true, muted: [] } };
  let now = settings, refusing = true;
  const changes: unknown[] = [], channels = [{ id: "w", type: "webhook", name: "Journal", url: "https://avant.test/", enabled: true }];
  const { bots } = desk(request => {
    if (request.action === "update") {
      if (request.change.soul !== undefined && refusing) throw new Error("The identity can have up to 8000 characters.");
      changes.push(request.change);
      now = settingsChange(now, request.change);
    }
    if (request.action === "channel") Object.assign(channels[0]!, { name: request.name, url: request.url, enabled: request.enabled });
    return { bot: { ...NOVA, settings: now, channels } };
  });
  const done = botSettings({ ui, bots, models: async () => [{ provider: "essai", id: "m", name: "Essai" }] }, "b_1", false);
  let from = 0;
  const see = (pattern: RegExp) => until(() => pattern.test(screen.output.slice(from)), String(pattern), 5000);
  const press = (...keys: string[]) => { from = screen.output.length; for (const key of keys) screen.input!(key); };
  await see(/Identity +avant/);

  press(DOWN, ENTER);
  await see(/Ctrl\+S save/);
  press(..." et après", SAVE);
  await see(/up to 8000 characters[^]*avant et après/);
  press(ESC);
  await see(/Esc again to lose your changes/);
  // Ctrl+C prévient aussi.
  press("x");
  await see(/Ctrl\+S save . Enter new line/);
  press("\x03");
  await see(/Esc again to lose your changes/);
  refusing = false;
  press(SAVE);
  await see(/Identity +avant et aprèsx/);

  // Un modèle dont le fournisseur n'est plus connecté reste choisi : Entrée ne le change pas.
  press(DOWN, DOWN, ENTER);
  await see(/parti\/modele +Current · Its provider is not connected/);
  press(ENTER);
  await see(/Model +parti\/modele/);

  press(DOWN, DOWN, DOWN, DOWN, DOWN, ENTER);
  await see(/Hour +03:00/);
  now = settingsChange(now, { consolidation: { time: "05:00" } });
  press(DOWN, DOWN, ENTER);
  await see(/Hour +05:00[^]*Every week +off/);
  press(ESC);
  await see(/Consolidation +05:00, every night, month/);

  press(DOWN, DOWN, ENTER);
  await see(/Journal +on/);
  press(ENTER);
  await see(/Turn off/);
  channels[0]!.url = "https://apres.test/";
  press(DOWN, ENTER);
  await see(/Journal +off · https:\/\/apres\.test/);
  press(ESC);
  await see(/Webhooks +1 address/);

  press(DOWN, ENTER);
  await see(/Approvals +on/);
  now = settingsChange(now, { notifications: { muted: ["goal"], quiet: { from: "22:00", to: "07:00" } } });
  press(DOWN, DOWN, DOWN, ENTER);
  await see(/Quiet hours +22:00 to 07:00[^]*Approvals +off[^]*Goals +off/);
  press(ESC);
  await see(/Notifications +quiet/);
  press(ESC);
  await done;
  assert.deepEqual(changes, [{ soul: "avant et aprèsx" }, { model: "parti/modele" }, { consolidation: { weekly: false } }, { notifications: { muted: ["goal", "approval"] } }]);
});

test("l'écran ouvert sur un bot le suit quand un réglage le redémarre, puis dans son nouveau dossier", timeout, async t => {
  const place = box(t), { chat, see, press, type } = terminal(t, place), octave = commands(place, { chat });
  await octave("create", "Nova");
  const opened = octave("open", "Nova");
  await see(/\/sessions to open another session/);
  type("retiens");
  await see(/variable posée/);
  const info = readService(place.directory)!, bot = async () => (await askBots(info, { action: "list" })).bots[0]!, { id, sessionId: first } = await bot();
  const ready = async (label: string, not?: string) => until(async () => { const { state, sessionId } = await bot(); return state === "idle" && sessionId !== not; }, label);
  await ready("tour sauvegardé");

  // Changé ailleurs, dans l'app ou une messagerie : la conversation continue ici.
  press();
  await askBots(info, { action: "update", bot: id, change: { effort: "low" } });
  await see(/Opening Nova again/);
  await ready("bot redémarré", first);
  await see(/variable posée/);
  type("relis");
  await see(/la variable vaut 42/);
  await ready("tour sauvegardé");

  // Une liste ouverte reste en place ; l'écran suit une fois qu'elle est fermée.
  const { sessionId: second } = await bot();
  type("/bots");
  await see(/New bot/);
  press(TAB);
  await see(/Settings +Name, identity/);
  await askBots(info, { action: "update", bot: id, change: { folder: place.project } });
  await ready("bot dans son nouveau dossier", second);
  press(DOWN, DOWN, DOWN, ENTER);
  await see(/Settings · Nova[^]*Folder +\S*projet/);
  press(ENTER);
  await see(/Enter save/);
  press(CLEAR, ..."Orca", ENTER);
  await see(/Settings · Orca/);
  press(ESC);
  await see(/Settings +Name, identity/);
  press(ESC);
  await see(/New bot/);
  press(ESC);
  await see(/octave {2}Orca[^]*\/sessions to open another session/);
  type("relis");
  await see(/cellule en échec/);
  type("/exit");
  assert.equal((await opened).code, 0);
});

test("les secrets d'une entrée redirigée se lisent un par ligne, et une entrée vide le dit", async () => {
  const input = new PassThrough(), secrets = secretReader(input, new PassThrough(), false);
  input.end("premier\n second \n");
  assert.deepEqual([await secrets.read("Clé"), await secrets.read("Secret")], ["premier", "second"]);
  await assert.rejects(secrets.read("Jeton"), /Jeton is missing/);
  secrets.close();
});

test("un service plus ancien est signalé, et un jeton tapé par erreur ne s'affiche pas", timeout, async t => {
  const server = createServer((request, response) => void (async () => {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    if (JSON.parse(body).action === "connectors") response.writeHead(400).end("This bot does not exist."); else response.end("{}");
  })());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  await assert.rejects(askBots({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "essai" } as ServiceInfo, { action: "connectors" }), /older version of Octave[^]*octave service restart/);
  const octave = commands(box(t), { secret: async () => TOKEN });
  await octave("create", "Nova");
  await assert.rejects(octave("connect", "Nova", "telegram", TOKEN), (error: Error) => /No bot has this name\. Your bots: Nova\./.test(error.message) && !error.message.includes(TOKEN));
});
