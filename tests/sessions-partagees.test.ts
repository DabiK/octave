// Les sessions du terminal et celles de l'app sont les mêmes. Vrais processus (service, moteurs, Python), modèle simulé : le terminal
// est l'écran d'`octave`, et la fenêtre fait ce que fait la page.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { TestContext } from "node:test";
import { Screen } from "./fixtures/terminal.ts";
import { family, gone, http, openPage, post, release, running, sandbox, timeout, until } from "./fixtures/service.ts";
import type { Box } from "./fixtures/service.ts";
import { runChat } from "../bin/chat.ts";
import type { ChatOptions } from "../bin/chat.ts";
import { openWindow, readService, serviceStatus, stopSession } from "../gui/server/service-client.ts";
import type { LauncherHome } from "../gui/server/launch.ts";
import { runEngineTui } from "../src/engine/tui-client.ts";

type Page = Awaited<ReturnType<typeof openPage>>;
const DOWN = "\x1b[B", TAB = "\t", ENTER = "\r", ESC = "\x1b";

/** `octave` dans un terminal simulé, relié au vrai service. */
function terminal(t: TestContext, box: Box, extra: Partial<ChatOptions> = {}) {
  const screen = new Screen(), signals = new EventEmitter(), said: string[] = [], questions: string[] = [];
  let attached = 0;
  const done = runChat({ home: box.root, cwd: box.project, environment: box.environment, flags: [], directory: box.directory, entry: join(box.root, "service.mjs"), release: release(box, "v1"),
    say: line => said.push(line), async ask(question) { questions.push(question); return false; },
    tui: (engine, options) => { attached++; return runEngineTui(engine, { ...options, terminalAdapter: screen, input: new PassThrough(), signals }); }, ...extra });
  done.catch(() => { /* Rendu à l'essai qui l'attend. */ });
  t.after(async () => { signals.emit("SIGTERM"); await done.catch(() => {}); });
  let from = 0;
  return { screen, signals, said, questions, done, attached: () => attached,
    /** Attend un texte écrit depuis le dernier geste. */
    async see(pattern: RegExp) {
      try { await until(() => pattern.test(screen.output.slice(from)), "écran", 15_000); }
      catch { assert.fail(`${pattern} absent de l'écran : ${screen.output.slice(from).replace(/\s+/g, " ").slice(-1500)}`); }
    },
    shown: () => screen.output.slice(from),
    press(...keys: string[]) { from = screen.output.length; for (const key of keys) screen.input!(key); },
    type(line: string) { from = screen.output.length; screen.type(line); } };
}
const home = async (page: Page) => JSON.parse((await post(page.origin, "/api/home", { launcher: page.access.launcher })).body) as LauncherHome;
/** Ce que fait un clic sur une session de la barre latérale. */
async function openFromPage(page: Page, body: object) {
  const reply = await post(page.origin, "/api/start", { launcher: page.access.launcher, ...body });
  assert.equal(reply.status, 200, reply.body);
  return openPage((JSON.parse(reply.body) as { link: string }).link);
}
const sessions = async (box: Box) => (await serviceStatus(readService(box.directory)))!.sessions.filter(item => !item.closing);

test("une session du terminal se voit et se continue dans l'app, puis survit au terminal", timeout, async t => {
  const box = sandbox(t), client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  client.type("retiens");
  await client.see(/variable posée/);
  const id = (await sessions(box))[0]!.id!;

  const page = await openPage(await box.open().link()), listed = await home(page);
  assert.ok(listed.live.includes(id), "l'app la montre ouverte");
  assert.equal(listed.sessions.find(row => row.id === id)?.title, "retiens");
  const joined = await openFromPage(page, { folder: box.project, resume: id });
  assert.equal(joined.session, id, "le même moteur, pas une reprise");
  client.press();
  assert.match(await joined.turn("relis"), /la variable vaut 42/);
  await client.see(/la variable vaut 42/);

  client.type("/exit");
  assert.equal(await client.done, 0);
  assert.match(client.screen.output, /Session still running\. Come back with: octave --resume [0-9a-f]{8}\r\n$/);
  assert.ok(client.screen.output.includes(`--resume ${id.slice(0, 8)}`));
  assert.ok((await sessions(box)).some(item => item.id === id));
});

test("le terminal liste une session de l'app, l'ouvre, la renomme, l'archive et la restaure", timeout, async t => {
  const box = sandbox(t), page = await openPage(await box.open().link());
  assert.equal(await page.turn("retiens"), "variable posée");
  const other = join(box.root, "autre");
  mkdirSync(other);
  const client = terminal(t, box, { cwd: other });
  await client.see(/\/sessions to open another session/);
  const [blank] = (await sessions(box)).filter(item => item.folder === other);

  client.type("/sessions");
  await client.see(/retiens.*open · projet/);
  client.press("retiens", ENTER);
  await client.see(/variable posée/);
  assert.equal(client.screen.stopped, false);
  // La session quittée était vierge : elle ne reste pas ouverte pour rien.
  await until(async () => !(await sessions(box)).some(item => item.id === blank!.id), "session vierge fermée");
  client.type("relis");
  await client.see(/la variable vaut 42/);
  await until(() => page.texts().some(text => text.includes("la variable vaut 42")), "la page suit le tour du terminal");

  client.type("/sessions");
  await client.see(/retiens.*Current/);
  client.press("retiens", TAB);
  await client.see(/Move to Trash/);
  client.press(ENTER);
  await client.see(/Rename the session/);
  client.press("\x15", "Compteur", ENTER);
  await client.see(/Compteur.*Current/);
  assert.equal((await home(page)).sessions.find(row => row.id === page.session)?.name, "Compteur");
  client.press("Compteur", TAB);
  await client.see(/Move to Trash/);
  client.press(DOWN, DOWN, ENTER);
  await client.see(/Archive and Trash.*1 session/);
  assert.deepEqual((await home(page)).archived?.map(row => row.name), ["Compteur"]);
  client.press("Archive", ENTER);
  await client.see(/Compteur.*archived/);
  client.press(ENTER);
  await client.see(/Restore and open/);
  client.press(DOWN, ENTER);
  await client.see(/Back to sessions/);
  assert.equal((await home(page)).archived, undefined);
  client.press(ESC);
});

test("le terminal crée une session, garde un message commencé, et ferme une session de l'app sans couper un tour", timeout, async t => {
  const box = sandbox(t), page = await openPage(await box.open().link());
  await page.turn("retiens");
  const client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  client.type("/new");
  await client.see(/already new/);
  client.type("bonjour");
  await client.see(/prêt/);
  const mine = (await sessions(box)).find(item => item.id !== page.session)!.id!;
  client.type("/new");
  await client.see(/\/sessions to open another session/);
  assert.equal((await sessions(box)).length, 3);
  assert.equal((await home(page)).live.length, 3, "l'app voit la nouvelle session sans rien demander au terminal");
  const fresh = (await sessions(box)).find(item => item.id !== page.session && item.id !== mine)!.id!;

  // Un message commencé attend dans sa session. Elle est vierge, mais ce qui y est écrit la garde ouverte.
  client.press("à finir");
  await client.see(/à finir/);
  client.press("\x07");
  await client.see(/Go to/);
  client.press("/sessions", ENTER);
  await client.see(/bonjour.*open/);
  client.press("bonjour", ENTER);
  await client.see(/prêt/);
  assert.ok((await sessions(box)).some(item => item.id === fresh));
  client.type("/sessions");
  await client.see(/New session.*open · projet/);
  client.press(fresh, ENTER);
  await client.see(/à finir/);
  client.press("\x15");

  await page.send("attends la fermeture");
  await until(() => running(box), "tour en cours");
  client.type("/sessions");
  await client.see(/retiens.*running/);
  client.press("retiens", TAB);
  await client.see(/Move to Trash/);
  client.press(DOWN, DOWN, ENTER);
  await client.see(/running a turn/);
  assert.equal(await running(box), true);
  writeFileSync(box.free, "");
  await until(() => !page.busy(), "tour fini");
  await until(async () => !await running(box), "session au repos");
  client.type("/sessions");
  await client.see(/retiens.*open/);
  client.press("retiens", TAB);
  await client.see(/Move to Trash/);
  client.press(DOWN, DOWN, ENTER);
  await until(async () => !(await sessions(box)).some(item => item.id === page.session), "session fermée");
  await client.see(/retiens +projet · /);
  // Sa sauvegarde se rouvre sur le dernier échange, sous le même titre, avec ses variables.
  client.press("retiens", ENTER);
  await client.see(/fini sans fenêtre/);
  assert.match(client.shown(), /octave {2}retiens/);
  client.type("relis");
  await client.see(/la variable vaut 42/);
});

test("l'app suit ce que fait le terminal, ferme sa session au repos, et le terminal rend la main", timeout, async t => {
  const box = sandbox(t), client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  const page = await openPage(await box.open().link());
  const changes = async () => { const reply = await post(page.origin, "/api/changes", { launcher: page.access.launcher }); assert.equal(reply.status, 200, reply.body); return reply.body; };
  const close = (session: string) => post(page.origin, "/api/close", { launcher: page.access.launcher, session });
  const id = (await sessions(box)).find(item => item.id !== page.session)!.id!, calm = await changes();
  assert.equal(await changes(), calm, "rien n'a bougé");
  client.type("attends la fermeture");
  await until(() => running(box), "tour en cours");
  assert.notEqual(await changes(), calm, "un tour du terminal se voit sans relire l'accueil");
  assert.deepEqual((await home(page)).running, [id]);
  const refused = await close(id);
  assert.deepEqual([refused.status, await running(box)], [422, true], refused.body);
  assert.match(refused.body, /running a turn/);
  assert.equal((await close("../x")).status, 400);
  assert.equal((await post(page.origin, "/api/close", { launcher: "faux", session: id })).status, 403);
  writeFileSync(box.free, "");
  await client.see(/fini sans fenêtre/);
  await until(async () => !await running(box), "session au repos");
  assert.equal((await close(id)).status, 200);
  assert.equal(await client.done, 0);
  assert.match(client.screen.output, new RegExp(`Session saved and closed\\. Come back with: octave --resume ${id.slice(0, 8)}\\r\\n$`));
  assert.ok(!(await home(page)).live.includes(id));

  const back = terminal(t, box, { flags: ["--resume", id.slice(0, 8)] });
  await back.see(/fini sans fenêtre/);
});

test("le service et le terminal marchent sans la page web ; l'app la prend quand elle est construite", timeout, async t => {
  const box = sandbox(t), index = join(box.root, "page/index.html"), built = "<!doctype html><html><head></head><body>Octave</body></html>";
  rmSync(index);
  const client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  client.type("retiens");
  await client.see(/variable posée/);
  const service = readService(box.directory)!;
  assert.deepEqual(client.said, [], "rien à dire avant l'écran");
  const early = box.open();
  assert.equal(await early.exited, 1);
  assert.match(early.output, /The interface has not been built/);
  assert.equal((await sessions(box)).length, 1, "la session du terminal reste, et l'échec n'en a pas laissé une de plus");

  writeFileSync(index, built);
  const id = (await sessions(box))[0]!.id!;
  const page = await openPage(await box.open({ release: { ...release(box, "v1"), page: "construite depuis" }, engine: ["--resume", id] }).link());
  assert.equal(page.session, id);
  assert.equal(readService(box.directory)!.instance, service.instance, "la page construite plus tard ne demande pas un autre service");
  // Lue, elle compte dans la version : le terminal, qui n'en a pas besoin, rejoint quand même.
  assert.match((await serviceStatus(service))!.release.page!, /^[0-9a-f]{64}$/);
  const again = terminal(t, box, { release: { ...release(box, "v1"), page: "encore une autre" } });
  await again.see(/\/sessions to open another session/);
  assert.deepEqual(again.questions, []);
});

test("changer de session ne perd ni un long collage, ni un message laissé dans une autre", timeout, async t => {
  const box = sandbox(t), other = join(box.root, "autre"), client = terminal(t, box);
  mkdirSync(other);
  await client.see(/\/sessions to open another session/);
  client.type("bonjour");
  await client.see(/prêt/);
  const id = (await sessions(box))[0]!.id!, log = Array.from({ length: 30 }, (_, line) => `ligne collée ${line}`).join("\n");
  client.press(`\x1b[200~${log}\x1b[201~`);
  await client.see(/\[paste #1 \+30 lines\]/);
  client.press("\x07");
  await client.see(/Go to/);
  client.press("/new", ENTER);
  await client.see(/\/sessions to open another session/);
  client.type("/sessions");
  await client.see(/bonjour.*open/);
  client.press("bonjour", ENTER);
  await client.see(/ligne collée 29/);
  assert.doesNotMatch(client.shown(), /\[paste #/, "le repère seul ne vaudrait rien dans une saisie neuve");

  // Laissé là, le collage n'existe que dans cet écran : le terminal le rend en partant, et dit où est la session quittée.
  client.press("\x07");
  await client.see(/Go to/);
  client.press("/new", ENTER);
  await client.see(/\/sessions to open another session/);
  client.type(`/new ${other}`);
  await client.see(/ready +autre/);
  client.type("retiens");
  await client.see(/variable posée/);
  const elsewhere = (await sessions(box)).find(item => item.folder === other)!.id!;
  assert.notEqual(elsewhere, id);
  client.type("/exit");
  assert.equal(await client.done, 0);
  const left = client.screen.output.slice(-3000);
  assert.ok(left.includes(`Come back with: octave --resume ${elsewhere.slice(0, 8)}, from ${other}\r\n`), left.slice(-600));
  assert.match(left, /Not sent in "bonjour":\r\nligne collée 0\r\n[^]*ligne collée 29\r\n$/);
});

test("le terminal referme en partant la session vierge qu'il a créée, jamais celle de l'app", timeout, async t => {
  const box = sandbox(t), client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  client.type("/exit");
  assert.equal(await client.done, 0);
  assert.doesNotMatch(client.screen.output, /Come back/, "rien à retrouver");
  await until(async () => !(await sessions(box)).length, "session vierge fermée");

  // La page peut y garder un message commencé, que le service ne voit pas.
  const window = box.open(), page = await openPage(await window.link());
  await window.close();
  // Tant que le service ne l'a pas vue partir, sa session n'est pas libre pour ce terminal.
  await until(async () => !(await serviceStatus(readService(box.directory)))!.windows, "fenêtre fermée");
  const joined = terminal(t, box);
  await joined.see(/\/sessions to open another session/);
  joined.type("/exit");
  assert.equal(await joined.done, 0);
  assert.match(joined.screen.output.slice(-120), new RegExp(`Session still running\\. Come back with: octave --resume ${page.session.slice(0, 8)}\r\n$`));
  assert.deepEqual((await sessions(box)).map(item => item.id), [page.session]);
});

test("une session reprise laisse place à une nouvelle, et reste à reprendre si rien n'y est dit", timeout, async t => {
  const box = sandbox(t), first = terminal(t, box);
  await first.see(/\/sessions to open another session/);
  first.type("retiens");
  await first.see(/variable posée/);
  await until(async () => !await running(box), "session au repos");
  const id = (await sessions(box))[0]!.id!, stop = (session: string) => stopSession(readService(box.directory)!, session, false);
  await stop(id);
  assert.equal(await first.done, 0);

  const resumed = terminal(t, box, { flags: ["--resume", id] });
  await resumed.see(/variable posée/);
  const current = (await sessions(box))[0]!.id!;
  await stop(current);
  assert.equal(await resumed.done, 0);
  assert.match(resumed.screen.output, new RegExp(`Session saved and closed\\. Come back with: octave --resume ${id.slice(0, 8)}\\r\\n$`));

  const again = terminal(t, box, { flags: ["--resume", id.slice(0, 8)] });
  await again.see(/variable posée/);
  again.type("/new");
  await again.see(/\/sessions to open another session/);
  assert.equal((await sessions(box)).length, 2);
});

test("après une mise à jour, le service sert encore la page de sa version", timeout, async t => {
  const box = sandbox(t), index = join(box.root, "page/index.html"), hash = (text: string) => createHash("sha256").update(text).digest("hex"), page = readFileSync(index, "utf8");
  const client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  client.type("retiens");
  await client.see(/variable posée/);
  writeFileSync(join(box.root, "version.json"), JSON.stringify(release(box, "v2")));
  writeFileSync(index, page.replace("Octave", "Suivante"));
  await openPage(await box.open({ release: release(box, "v1") }).link());
  assert.equal((await serviceStatus(readService(box.directory)))!.release.page, hash(page));

  // Démarré sans page, il n'en a pas de sa version : il le dit au lieu de servir celle d'une autre.
  const bare = sandbox(t), built = join(bare.root, "page/index.html");
  rmSync(built);
  await terminal(t, bare).see(/\/sessions to open another session/);
  writeFileSync(join(bare.root, "version.json"), JSON.stringify(release(bare, "v2")));
  writeFileSync(built, page);
  const window = bare.open({ release: release(bare, "v1") });
  assert.equal(await window.exited, 1);
  assert.match(window.output, /Octave was updated after its background service started without a page\. Run octave service restart/);
});

test("un code qui change sans cesse ne fait pas redémarrer le service sans fin", timeout, async t => {
  const box = sandbox(t), first = terminal(t, box);
  await first.see(/\/sessions to open another session/);
  first.type("/exit");
  assert.equal(await first.done, 0);
  await until(async () => !(await sessions(box)).length, "session vierge fermée");
  await until(async () => !(await serviceStatus(readService(box.directory)))!.windows, "fenêtre fermée");
  // Le service redémarre toujours en v1, l'écran attend toujours v2.
  const client = terminal(t, box, { release: release(box, "v2") });
  await assert.rejects(client.done, /still runs another version after three restarts/);
  assert.equal(client.said.filter(line => line === "Restarting the background service.").length, 3);
  assert.deepEqual(client.questions, []);
});

test("un projet déplacé reprend sa session dans l'écran partagé avec --resume id --here", timeout, async t => {
  const box = sandbox(t), first = terminal(t, box), moved = join(box.root, "ailleurs");
  await first.see(/\/sessions to open another session/);
  first.type("retiens");
  await first.see(/Turn · /);
  const id = (await sessions(box))[0]!.id!;
  first.type("/exit");
  assert.equal(await first.done, 0);
  await stopSession(readService(box.directory)!, id, false);
  renameSync(box.project, moved);
  const client = terminal(t, box, { cwd: moved, flags: ["--resume", id.slice(0, 8), "--here"] });
  await client.see(/variable posée/);
  client.type("relis");
  await client.see(/la variable vaut 42/);
  // Elle est au service, comme les autres : le terminal peut se fermer.
  client.type("/exit");
  assert.equal(await client.done, 0);
  assert.equal((await sessions(box))[0]!.folder, moved);
});

test("un service d'une autre version : le terminal le remplace s'il est vide, sinon demande et sauvegarde d'abord", timeout, async t => {
  const box = sandbox(t), v2 = () => writeFileSync(join(box.root, "version.json"), JSON.stringify(release(box, "v2")));
  const first = terminal(t, box);
  await first.see(/\/sessions to open another session/);
  first.type("retiens");
  await first.see(/variable posée/);
  const id = (await sessions(box))[0]!.id!, old = readService(box.directory)!;
  // Avant le bilan, le message suivant serait une consigne pour le tour qui finit, et reviendrait dans la saisie.
  await first.see(/Turn · /);
  // La question dit ce qui s'arrête : un accord donné sans le savoir n'en serait pas un.
  first.type("attends la fermeture");
  await until(() => running(box), "tour en cours");
  const busy = terminal(t, box, { release: release(box, "v2") });
  await assert.rejects(busy.done, /Nothing was changed/);
  assert.deepEqual(busy.questions, ["Switch to this version? This will interrupt the running work, save and close its sessions and close its windows."]);
  assert.equal(await running(box), true);
  writeFileSync(box.free, "");
  await first.see(/fini sans fenêtre/);
  await until(async () => !await running(box), "session au repos");
  first.type("/exit");
  await first.done;
  v2();
  const refused = terminal(t, box, { release: release(box, "v2") });
  await assert.rejects(refused.done, /Nothing was changed/);
  assert.match(refused.said.join("\n"), /still runs the previous version\. It has 1 open session and 0 open windows\./);
  assert.deepEqual(refused.questions, ["Switch to this version? This will save and close its sessions."]);
  assert.equal(refused.attached(), 0);
  assert.equal(readService(box.directory)!.instance, old.instance);

  const rows = family(old.pid), accepted = terminal(t, box, { release: release(box, "v2"), flags: ["--resume", id], ask: async () => true });
  await accepted.see(/fini sans fenêtre/);
  await gone(rows);
  accepted.type("relis");
  await accepted.see(/la variable vaut 42/);
  assert.equal(readService(box.directory)!.release.fingerprint, "v2");
});

test("le canal des sessions n'écoute qu'une fenêtre ouverte, et ne donne jamais le jeton d'un moteur", timeout, async t => {
  const box = sandbox(t), client = terminal(t, box);
  await client.see(/\/sessions to open another session/);
  const info = readService(box.directory)!, call = (path: string, body: object, headers = {}) =>
    http(new URL(path, info.url).href, { method: "POST", headers: { Authorization: `Bearer ${info.token}`, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  for (const path of ["/sessions", "/open", "/leave", "/rename", "/manage"]) {
    assert.equal((await call(path, { window: "inconnue", folder: box.project })).status, 404, path);
    assert.equal((await call(path, {}, { Origin: "http://127.0.0.1:1" })).status, 403, path);
    assert.equal((await call(path, {}, { Authorization: "Bearer faux" })).status, 401, path);
  }
  const abort = new AbortController();
  let window = "";
  const opened = (async () => { for await (const event of openWindow(info, { terminal: true, folder: box.project, flags: [], environment: box.environment, envFile: join(box.root, "absent.env") }, abort.signal)) {
    if (event.type === "opened") window = event.window;
    if (event.type === "session") return event;
  } })();
  const event = (await opened)!;
  assert.deepEqual(Object.keys(event.session).sort(), ["directory", "folder", "id"]);
  assert.equal(basename(event.session.directory), event.session.id);
  assert.ok(window);
  abort.abort();
});
