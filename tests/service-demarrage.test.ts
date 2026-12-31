// Démarrage avec la machine sous Linux : l'unité systemd et la réouverture des sessions. systemd est toujours simulé et son
// dossier jetable : rien n'atteint le vrai. Le faux lance le vrai service, comme le ferait l'unité.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runServiceCommand } from "../bin/service.ts";
import { UNIT, enableUnit, unitCommand, unitLauncher, unitPath, unitState, unitText } from "../gui/server/boot-unit.ts";
import type { BootUnits } from "../gui/server/boot-unit.ts";
import { reopenEnvironment } from "../gui/server/launch.ts";
import { ensureService, logPath, openSessionsPath, readOpenSessions, readService, serviceStatus, stopService, stopSession, writeOpenSessions } from "../gui/server/service-client.ts";
import type { OpenSession } from "../gui/server/service-client.ts";
import { terminal } from "./fixtures/service-terminal.ts";
import { alive, family, gone, openPage, post, release, running, sandbox, timeout, until } from "./fixtures/service.ts";
import type { Box } from "./fixtures/service.ts";

/** systemd simulé : `start` lance le service comme l'unité, et `enable` pose le même lien que le vrai. */
function machine(box: Box, { linger = true, refuse = "", times = Infinity } = {}) {
  const calls: string[] = [], directory = join(box.root, "systemd"), wanted = join(directory, "default.target.wants");
  const entry = join(box.root, "unite.mjs"), log = join(box.directory, "service.log");
  writeFileSync(entry, readFileSync(join(box.root, "service.mjs"), "utf8").replace("runService({", "runService({ reopen: true,"));
  let child: ChildProcess | undefined;
  const state = { lingering: false, broken: false };
  const units: BootUnits = { directory, user: "octave", lingering: () => state.lingering, async run(tool, args) {
    const verb = tool === "loginctl" ? args[0]! : args[1]!, done = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    calls.push([tool, ...args].join(" "));
    if (refuse === "tout") return { status: null, stdout: "", stderr: "" };
    if (verb === refuse && times-- > 0) return { status: 1, stdout: "", stderr: `Failed to ${verb}: refused\n` };
    if (verb === "enable-linger") { if (!linger) return { status: 1, stdout: "", stderr: "Access denied\n" }; state.lingering = true; }
    else if (verb === "disable-linger") state.lingering = false;
    else if (verb === "enable") { mkdirSync(wanted, { recursive: true }); writeFileSync(join(wanted, UNIT), ""); }
    else if (verb === "disable") rmSync(join(wanted, UNIT));
    else if (verb === "start") {
      // Un vrai `start` attend la fin de l'arrêt en cours.
      if (child) await until(() => !alive(child!.pid!), "ancien service sorti");
      const errors = openSync(log, "a", 0o600);
      child = spawn(process.execPath, state.broken ? ["-e", "process.exit(1)"] : [entry], { cwd: box.directory, env: box.environment, detached: true, stdio: ["ignore", "ignore", errors] });
      closeSync(errors);
      child.unref();
    } else if (verb === "show") {
      if (args.includes("--property=MainPID")) return done(`${child && alive(child.pid!) ? child.pid : 0}\n`);
      return done(child?.exitCode === null && child.signalCode === null ? "active\n" : child?.exitCode === 0 ? "inactive\n" : "failed\n");
    }
    return done();
  } };
  const command = unitCommand({ home: box.root, node: "/n/node", environment: box.environment, directory: box.directory });
  /** `octave service …`, au besoin depuis une autre copie d'Octave ou un autre Node. */
  const octave = (...args: string[]) => octaveFrom({}, ...args);
  const octaveFrom = async ({ home = box.root, node = "/n/node" }, ...args: string[]) => {
    const lines: string[] = [];
    const code = await runServiceCommand(args, { home, node, environment: box.environment, directory: box.directory, release: release(box, "v1"),
      entry: join(box.root, "service.mjs"), say: line => lines.push(line), units });
    return { code, text: lines.join("\n") };
  };
  return { units, calls, command, octave, octaveFrom, log, state,
    /** Ce que fait la machine à son démarrage. */
    boot: () => ensureService({ directory: box.directory, environment: box.environment, launch: unitLauncher(units, command)! }),
    /** Arrêt de la machine : systemd prévient le seul service. Une coupure de courant tue tout. */
    async down(signal: "SIGTERM" | "SIGKILL") {
      const rows = family(readService(box.directory)!.pid);
      for (const { pid } of signal === "SIGKILL" ? rows : rows.slice(0, 1)) process.kill(pid, signal);
      await gone(rows);
    } };
}
const sessions = async (box: Box) => (await serviceStatus(readService(box.directory)))!.sessions;
/** Toutes les sessions rouvertes ont dit leur identifiant. */
const reopened = async (box: Box, count: number) => { await until(async () => (await sessions(box)).filter(item => item.id).length === count, `${count} sessions rouvertes`); return sessions(box); };
const linux = { ...timeout, skip: process.platform === "win32" && "macOS et Linux" };

test("sous Linux, enable inscrit le service au démarrage par systemd et le lance ; disable ne l'arrête pas", linux, async t => {
  const box = sandbox(t), { units, calls, octave, command, state } = machine(box);
  assert.match((await octave()).text, /Start at boot: off\. Turn it on with octave service enable$/);
  assert.deepEqual(calls, [], "voir l'état ne parle pas à systemd");

  assert.match((await octave("enable")).text, /^Octave now starts with this machine and reopens the sessions that were open\. .*\nOctave runs in the background \(pid \d+\)\.$/);
  assert.deepEqual(calls.splice(0, 4), ["loginctl enable-linger octave", "systemctl --user daemon-reload", `systemctl --user enable ${UNIT}`, `systemctl --user start ${UNIT}`]);
  assert.equal(statSync(unitPath(units)).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(units.directory).sort(), ["default.target.wants", UNIT], "aucun fichier temporaire");
  const text = readFileSync(unitPath(units), "utf8");
  assert.ok(text.includes(`ExecStart="/n/node" "${box.root}/bin/service.ts" "--foreground"\n`), text);
  assert.match(text, /\nKillMode=mixed\n/, "les Python ne sont pas prévenus avant leur sauvegarde");
  assert.doesNotMatch(text, /Restart=|essai-sans-reseau|OPENCODE|PI_MODEL/, "ni relance forcée, ni clé, ni réglage de session");

  const { pid } = readService(box.directory)!;
  assert.match((await octave()).text, /Start at boot: on\. Turn it off with octave service disable$/);
  state.lingering = false;
  assert.match((await octave()).text, /Start at boot: on\..*\n.*stop when it logs out\. Run sudo loginctl enable-linger octave$/);
  state.lingering = true;
  assert.equal(unitState(units, { ...command, environment: { HARNESS_AUTH_DIR: "/autres/reglages" } }), "other", "d'autres réglages sont un autre service");

  assert.match((await octave("disable")).text, /no longer starts with this machine\. A running background service keeps running/);
  assert.equal(readService(box.directory)?.pid, pid);
  assert.match((await octave()).text, /Start at boot: off/);
  assert.match((await octave("disable")).text, /was not set to start/);
  assert.equal(unitLauncher(units, command), undefined, "le service repart alors détaché");
});

test("un service lancé avant enable est signalé, et restart le confie à systemd avec ses sessions", linux, async t => {
  const box = sandbox(t), { units, octave } = machine(box);
  const page = await openPage(await box.open().link()), before = readService(box.directory)!;
  await page.turn("retiens la valeur");
  assert.match((await octave("enable")).text, /started another way: a reboot would not reopen its sessions\. Run octave service restart once/);
  assert.equal(readService(box.directory)?.instance, before.instance, "enable ne ferme rien");
  assert.match((await octave()).text, /started another way/);
  assert.match((await octave("restart")).text, /runs in the background \(pid \d+\)\. It is reopening 1 session\.$/);
  assert.doesNotMatch((await octave()).text, /started another way/);
  assert.equal((await units.run("systemctl", ["--user", "show", UNIT, "--property=MainPID", "--value"])).stdout.trim(), String(readService(box.directory)!.pid));
  await reopened(box, 1);
  const after = await openPage(await box.open().link());
  assert.equal(await after.turn("relis la valeur"), "la variable vaut 42");
});

test("un refus de systemd ne change rien et dit quoi faire", async t => {
  const box = sandbox(t);
  const files = (units: BootUnits) => existsSync(units.directory) ? readdirSync(units.directory) : [];
  const denied = machine(box, { linger: false });
  await assert.rejects(denied.octave("enable"), /not allowed to keep programs running after it logs out\. Run sudo loginctl enable-linger octave, then octave service enable again\. Nothing was changed/);
  const absent = machine(box, { refuse: "tout" });
  await assert.rejects(absent.octave("enable"), /requires systemd, which was not found here/);
  for (const refuse of ["daemon-reload", "enable"]) {
    const { units, octave, state } = machine(box, { refuse });
    await assert.rejects(octave("enable"), new RegExp(`systemd refused the startup unit: Failed to ${refuse}: refused\\. Nothing was changed\\. Check systemctl --user status, then run octave service enable again`));
    assert.deepEqual(files(units), []);
    assert.equal(state.lingering, false, "le droit accordé par la commande est rendu");
  }
  // Le systemd du compte vient de démarrer avec ce droit : ses premiers refus passent.
  const slow = machine(box, { refuse: "daemon-reload", times: 2 });
  await enableUnit(slow.units, slow.command);
  assert.equal(unitState(slow.units, slow.command), "on");
  rmSync(slow.units.directory, { recursive: true });
  const { units, command } = machine(box, { refuse: "enable" });
  mkdirSync(units.directory, { recursive: true });
  const previous = unitText({ ...command, program: ["/ancien/node"] });
  writeFileSync(unitPath(units), previous);
  await assert.rejects(enableUnit(units, command), /refused/);
  assert.equal(readFileSync(unitPath(units), "utf8"), previous, "l'unité précédente est rendue");
  writeFileSync(unitPath(units), "[Service]\nExecStart=/usr/bin/autre\n");
  await assert.rejects(enableUnit(units, command), /was not written by Octave/);
  assert.equal(readFileSync(unitPath(units), "utf8"), "[Service]\nExecStart=/usr/bin/autre\n");
});

test("un service qui ne démarre pas par son unité donne sa raison au lieu d'attendre une minute", linux, async t => {
  const box = sandbox(t), { octave, boot, state } = machine(box);
  await octave("enable");
  await octave("stop");
  state.broken = true;
  await assert.rejects(boot(), /The background service stopped while starting\. See .*service\.log/);
});

const awkward = { program: [process.execPath, "/a b/100%/$HOME/\"x\"/c\\d.ts", "--foreground"], environment: { HARNESS_AUTH_DIR: "/r %h $x" }, log: "/l 5%/service.log" };
test("les chemins sont protégés dans l'unité", () => {
  const text = unitText(awkward);
  assert.ok(text.includes(String.raw`ExecStart="${process.execPath}" "/a b/100%%/$$HOME/\"x\"/c\\d.ts" "--foreground"`), text);
  assert.ok(text.includes(`Environment="HARNESS_AUTH_DIR=/r %%h $x"\n`) && text.includes("StandardError=append:/l 5%%/service.log\n"), text);
});

const analyze = process.platform === "linux" && spawnSync("systemd-analyze", ["--version"]).status === 0;
test("systemd accepte l'unité", { skip: !analyze && "systemd-analyze de Linux" }, t => {
  const box = sandbox(t), path = join(box.root, UNIT);
  writeFileSync(path, unitText({ ...awkward, log: join(box.root, "service.log") }));
  const { status, stdout, stderr } = spawnSync("systemd-analyze", ["--user", "--man=no", "verify", path], { encoding: "utf8", env: { ...process.env, XDG_RUNTIME_DIR: box.root } });
  assert.equal(status, 0, stdout + stderr);
  assert.doesNotMatch(stdout + stderr, /octave\.service/);
});

for (const [name, signal] of [["un redémarrage", "SIGTERM"], ["une coupure de courant", "SIGKILL"]] as const)
  test(`après ${name}, les sessions ouvertes reviennent avec leurs variables, et octave retrouve celle du dossier`, linux, async t => {
    const box = sandbox(t), { octave, boot, down, log } = machine(box), other = join(box.root, "autre");
    mkdirSync(other);
    await octave("enable");
    const page = await openPage(await box.open({ env: { OCTAVE_WIDGETS: "off", ESSAI_SECRET: "valeur-du-projet" } }).link()), closed = await openPage(await box.open({ cwd: other }).link());
    await page.turn("retiens la valeur");
    await closed.turn("bonjour");
    await stopSession(readService(box.directory)!, closed.session, false);
    // Une session où rien n'a été dit n'a rien à rouvrir.
    await openPage(await box.open({ cwd: other }).link());
    assert.equal(readOpenSessions(box.directory).length, 2);
    const list = join(box.directory, "open-sessions.json"), text = readFileSync(list, "utf8");
    assert.equal(statSync(list).mode & 0o777, 0o600);
    assert.doesNotMatch(text, /essai-sans-reseau|API_KEY|valeur-du-projet|PI_MODEL/, "ni clé, ni variable du projet");

    await down(signal);
    await boot();
    const [session, ...rest] = await reopened(box, 1);
    assert.deepEqual([session!.folder, rest], [box.project, []], "ni la session fermée, ni la session vierge");
    assert.match(readFileSync(log, "utf8"), /not reopened: nothing was saved/);
    // La fenêtre rejoint cette session : elle n'en crée pas d'autre.
    const back = await openPage(await box.open().link());
    assert.equal(back.session, session!.id);
    assert.equal(await back.turn("relis la valeur"), "la variable vaut 42");
    assert.equal(box.engines().filter(item => item.args.includes(page.session) && item.args.includes("--resume")).length, 1, "un seul moteur a repris la session");

    // Rouverte deux fois sans un mot de plus, elle revient encore, par la session qu'elle continue.
    await down("SIGTERM");
    await boot();
    await reopened(box, 1);
    await down("SIGTERM");
    await boot();
    await reopened(box, 1);
    const again = await openPage(await box.open().link());
    assert.equal(await again.turn("relis la valeur"), "la variable vaut 42");

    // Un arrêt demandé, lui, ne laisse rien à rouvrir.
    assert.match((await octave("stop")).text, /Your sessions are saved/);
    assert.equal(existsSync(list), false);
    await boot();
    assert.deepEqual(await sessions(box), []);
  });

test("un octave lancé pendant la réouverture rejoint la session au lieu d'en créer une", linux, async t => {
  const box = sandbox(t), { octave, boot, down } = machine(box);
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("retiens la valeur");
  await down("SIGTERM");
  const [link] = await Promise.all([box.open({ engine: ["--resume", page.session] }).link().catch(() => undefined), boot()]);
  const [session, ...rest] = await reopened(box, 1);
  assert.deepEqual(rest, []);
  assert.equal((await openPage(link ?? await box.open().link())).session, session!.id);
});

test("une session qui ne peut plus s'ouvrir est laissée de côté sans empêcher le service de démarrer", linux, async t => {
  const box = sandbox(t), { octave, boot, down, log } = machine(box), moved = join(box.root, "deplace"), list = join(box.directory, "open-sessions.json");
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("bonjour");
  await down("SIGTERM");
  renameSync(box.project, moved);
  await boot();
  assert.deepEqual(await sessions(box), []);
  assert.match(readFileSync(log, "utf8"), new RegExp(`session ${page.session} not reopened: its folder is missing\\n`));
  await octave("stop");
  for (const text of ["{abîmé", JSON.stringify({ version: 1, sessions: [null, { id: "../x", folder: "/", root: "/", envFile: "/", environment: {} }] })]) {
    writeFileSync(list, text);
    assert.deepEqual(readOpenSessions(box.directory), []);
  }
  await boot();
  assert.deepEqual(await sessions(box), []);
  assert.match(readFileSync(log, "utf8"), /the list of open sessions is unreadable: none reopened/);
});

test("un rangement abîmé ou un moteur qui refuse n'arrêtent pas le service, et son journal nomme la session", linux, async t => {
  const box = sandbox(t), { octave, boot, down, log } = machine(box), collections = join(box.root, "auth", "session-collections.json");
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("bonjour");
  await down("SIGTERM");
  const list = readFileSync(openSessionsPath(box.directory), "utf8");
  // Écrit à moitié avant une coupure de courant.
  writeFileSync(collections, "");
  await boot();
  assert.deepEqual(await sessions(box), []);
  assert.match(readFileSync(log, "utf8"), new RegExp(`session ${page.session} not reopened: \\S`));
  await down("SIGTERM");

  rmSync(collections);
  // Un moteur qui refuse de démarrer, ici pour un réglage inconnu.
  writeOpenSessions(box.directory, JSON.parse(list).sessions.map((item: OpenSession) => ({ ...item, environment: { ...item.environment, OCTAVE_CHILD_SANDBOX: "inconnu" } })));
  await boot();
  await until(() => new RegExp(`engine principal stopped resuming=${page.session} code=1`).test(readFileSync(log, "utf8")), "refus du moteur au journal");
  assert.deepEqual(await sessions(box), []);
});

test("arrêter un service déjà tombé renonce à ses sessions ; le relancer les rouvre", linux, async t => {
  const box = sandbox(t), { octave, down } = machine(box);
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("bonjour");
  await down("SIGKILL");
  assert.match((await octave("restart")).text, /It is reopening 1 session\.$/);
  await reopened(box, 1);
  for (const action of ["stop", "kill"]) {
    const list = readFileSync(openSessionsPath(box.directory), "utf8");
    if (readService(box.directory)) await down("SIGKILL");
    assert.equal((await octave(action)).text, "Octave is not running in the background. It will not reopen the sessions it had.");
    assert.equal(existsSync(openSessionsPath(box.directory)), false);
    assert.equal((await octave(action)).text, "Octave is not running in the background.");
    writeFileSync(openSessionsPath(box.directory), list);
  }
});

test("un arrêt demandé pendant une relance renonce aux sessions ; une mise à jour depuis la fenêtre les laisse", linux, async t => {
  const box = sandbox(t), { octave, boot, down } = machine(box);
  await octave("enable");
  // Une seule copie, en fin de tour, et assez de temps pour elle : la session rouverte garde ces réglages.
  const page = await openPage(await box.open({ env: { OCTAVE_CHECKPOINT_EVERY: "100", OCTAVE_SNAPSHOT_TIMEOUT: "120" } }).link());
  await page.turn("retiens la valeur");
  await down("SIGTERM");
  await boot();
  await reopened(box, 1);
  await stopService(box.directory, readService(box.directory)!, { unused: "fenetre-qui-met-a-jour" });
  assert.equal(readOpenSessions(box.directory).length, 1, "le service suivant les rouvrira");
  await boot();
  await reopened(box, 1);

  const again = await openPage(await box.open().link()), service = readService(box.directory)!, rows = family(service.pid);
  await again.send("freine la sauvegarde");
  await until(async () => existsSync(box.copying) && !await running(box), "sauvegarde commencée");
  const restart = stopService(box.directory, service, { reopen: true });
  await until(async () => (await serviceStatus(service))!.stopping, "relance en cours");
  assert.equal(readOpenSessions(box.directory).length, 1);
  const stop = octave("stop");
  await until(() => !existsSync(openSessionsPath(box.directory)), "liste effacée");
  writeFileSync(box.free, "");
  assert.match((await stop).text, /no longer runs in the background/);
  assert.equal(await restart, true);
  await gone(rows);
  await boot();
  assert.deepEqual(await sessions(box), []);
});

test("un bot revient avec le service, une seule fois, et n'est pas une session à rouvrir", linux, async t => {
  const box = sandbox(t), { octave, boot, down, log } = machine(box);
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("retiens la valeur");
  const made = await post(page.origin, "/api/bots", { launcher: page.access.launcher, action: "create", settings: { name: "Nova", model: "opencode-go/deepseek-v4.1-flash" } });
  assert.equal(made.status, 200, made.body);
  const both = async () => { await until(async () => (await sessions(box)).filter(item => item.id).length === 2, "la session et le bot"); return sessions(box); };
  const bot = (await both()).find(item => item.bot)!;
  assert.deepEqual(readOpenSessions(box.directory).map(item => item.id), [page.session]);
  assert.notEqual(bot.id, page.session);
  for (const again of [async () => { await down("SIGKILL"); await boot(); }, async () => assert.match((await octave("restart")).text, /It is reopening 1 session\.$/)]) {
    await again();
    const back = await both();
    assert.deepEqual(back.map(item => item.bot === true).sort(), [false, true]);
    assert.deepEqual(readOpenSessions(box.directory).map(item => item.folder), [box.project]);
  }
  assert.doesNotMatch(readFileSync(log, "utf8"), new RegExp(`session ${bot.id} `));
});

test("la mise à jour par la fenêtre retrouve le journal sans relancer les sessions de l’unité", linux, async t => {
  const box = sandbox(t), { units, command, octave } = machine(box);
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("retiens la valeur");
  // Le lien de la fenêtre, avec un lanceur qui passe par l'unité : ce processus-ci tient le faux systemd.
  const asked = join(box.root, "demande"), window = join(box.root, "fenetre.mjs"), launching = new AbortController();
  writeFileSync(window, readFileSync(window, "utf8").replace("await runWindow(JSON.parse(process.argv[2]))",
    `await runWindow({ ...JSON.parse(process.argv[2]), launch: async () => { (await import("node:fs")).writeFileSync(${JSON.stringify(asked)}, ""); return undefined; } })`));
  writeFileSync(join(box.root, "version.json"), JSON.stringify(release(box, "v2")));
  const next = box.open({ release: release(box, "v2"), env: { OCTAVE_WINDOW_DIALOGS: "1" } }), question = await next.message("outdated");
  assert.deepEqual(question, { type: "outdated", sessions: 1, running: 0, windows: question.windows });
  next.child.send({ type: "answer", choice: "restart" });
  await until(() => existsSync(asked), "lancement demandé");
  const launched = unitLauncher(units, command)!(launching.signal), after = await openPage(await next.link());
  launching.abort();
  assert.equal(await launched, undefined);
  assert.equal(readService(box.directory)!.release.fingerprint, "v2");
  assert.equal(after.session, page.session);
  assert.deepEqual((await sessions(box)).map(item => item.waiting), [true], "seul le moteur d'attente est ouvert");
  const journal = await post(after.origin, "/api/journal", { launcher: after.access.launcher, session: after.session });
  const resumed = await post(after.origin, "/api/start", { launcher: after.access.launcher, folder: box.project, resume: page.session, continuation: JSON.parse(journal.body).continuation });
  assert.equal(resumed.status, 200);
  const live = await openPage(JSON.parse(resumed.body).link);
  assert.equal(await live.turn("relis la valeur"), "la variable vaut 42");
});

test("après un changement de Node ou de dossier, restart met l'unité à jour et rouvre les sessions", linux, async t => {
  const box = sandbox(t), { units, octave, octaveFrom } = machine(box), unit = () => readFileSync(unitPath(units), "utf8");
  await octave("enable");
  const page = await openPage(await box.open().link());
  await page.turn("retiens la valeur");
  assert.match((await octaveFrom({ node: "/n/node-25" })).text, /Start at boot: on, as set up before Octave or Node\.js changed\. Run octave service enable to update it$/);
  assert.match((await octaveFrom({ node: "/n/node-25" }, "restart")).text, /It is reopening 1 session\.$/);
  assert.match(unit(), /ExecStart="\/n\/node-25" /);
  await reopened(box, 1);
  // Le dossier d'Octave a déménagé : l'ancien n'existe plus.
  const moved = join(box.root, "100% $HOME");
  assert.match((await octaveFrom({ home: moved }, "restart")).text, /It is reopening 1 session\.$/);
  assert.ok(unit().includes(`"${box.root}/100%% $$HOME/bin/service.ts"`), unit());
  await reopened(box, 1);
  // Son fichier de clés a suivi : celui de la fenêtre n'existe plus, la session prend celui de l'Octave installé.
  const files = box.engines().filter(item => item.args.includes("--resume")).map(item => item.args.find(arg => arg.startsWith("--env-file-if-exists=")));
  assert.deepEqual(new Set(files), new Set([`--env-file-if-exists=${join(box.root, ".env.local")}`]));

  // Une autre copie, encore présente, garde son unité : restart ferme les sessions et le dit.
  mkdirSync(join(moved, "bin"), { recursive: true });
  writeFileSync(join(moved, "bin/service.ts"), "");
  const kept = unit();
  assert.match((await octave()).text, /Start at boot: on, for another copy of Octave/);
  assert.match((await octave("restart")).text, /\(pid \d+\)\. Your sessions are saved: open them again with \/sessions\.$/);
  assert.equal(unit(), kept);
});

test("une unité que systemd refuse de relire est rendue, et le lancement dit pourquoi", async t => {
  const box = sandbox(t), { units, command } = machine(box, { refuse: "daemon-reload" }), previous = unitText({ ...command, program: ["/ancien/node", ...command.program.slice(1)] });
  mkdirSync(box.directory, { mode: 0o700 });
  mkdirSync(join(units.directory, "default.target.wants"), { recursive: true });
  writeFileSync(join(units.directory, "default.target.wants", UNIT), "");
  writeFileSync(unitPath(units), previous);
  assert.match((await unitLauncher(units, command)!(new AbortController().signal))!, /systemd refused the startup unit: Failed to daemon-reload/);
  assert.equal(readFileSync(unitPath(units), "utf8"), previous);
});

test("le dossier du service, supprimé, est recréé avant le lancement : systemd n'ouvrirait pas le journal", linux, async t => {
  const box = sandbox(t), { octave, boot } = machine(box);
  await octave("enable");
  await octave("stop");
  rmSync(box.directory, { recursive: true });
  await boot();
  assert.equal(statSync(box.directory).mode & 0o777, 0o700);
  assert.match((await octave()).text, /^Octave runs in the background/);
});

test("octave propose de changer de version en rouvrant les sessions, et retrouve la sienne", linux, async t => {
  const box = sandbox(t), { units, command, octave } = machine(box), launch = unitLauncher.bind(undefined, units, command);
  await octave("enable");
  const first = terminal(t, box, { launch: launch() });
  await first.welcome();
  first.type("retiens");
  await first.see(/variable posée/);
  first.type("/exit");
  await first.done;
  // La réponse s'affiche avant la fin du tour : la question parlerait encore d'un travail à interrompre.
  await until(async () => !await running(box), "tour fini");
  writeFileSync(join(box.root, "version.json"), JSON.stringify(release(box, "v2")));
  const questions: string[] = [];
  const next = terminal(t, box, { launch: launch(), release: release(box, "v2"), async ask(question) { questions.push(question); return true; } });
  await next.see(/variable posée/);
  assert.deepEqual(questions, ["Switch to this version? This will save its sessions and reopen them."]);
  assert.equal(readService(box.directory)!.release.fingerprint, "v2");
  assert.equal((await units.run("systemctl", ["--user", "show", UNIT, "--property=MainPID", "--value"])).stdout.trim(), String(readService(box.directory)!.pid));
  next.type("relis");
  await next.see(/la variable vaut 42/);
  assert.equal((await sessions(box)).length, 1);
});

const octaveHome = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
test("la commande inscrite dans l'unité est le vrai service : même processus, sessions rouvertes", linux, async t => {
  const box = sandbox(t), command = unitCommand({ home: octaveHome, node: process.execPath, environment: box.environment, directory: box.directory });
  mkdirSync(box.directory, { mode: 0o700 });
  // Sans lui, la session rouverte lirait le `.env.local` du dépôt, et ses vraies clés.
  writeFileSync(join(box.root, "absent.env"), "");
  /** Comme systemd : le programme de l'unité, sans rien de l'environnement d'une fenêtre. */
  const start = async () => {
    const errors = openSync(command.log, "a", 0o600);
    const child = spawn(command.program[0]!, command.program.slice(1), { cwd: "/", detached: true, stdio: ["ignore", "ignore", errors],
      env: { HOME: box.root, PATH: process.env.PATH, OPENAI_API_KEY: "cle-de-l-hote", ...command.environment } });
    closeSync(errors);
    child.unref();
    await until(async () => (await serviceStatus(readService(box.directory)))?.pid === child.pid || child.exitCode !== null, "service de l'unité");
    assert.equal(child.exitCode, null, readFileSync(command.log, "utf8"));
    return child;
  };
  const service = await start(), client = terminal(t, box, { home: octaveHome, release: undefined, entry: undefined });
  await client.welcome();
  client.type("retiens");
  await client.see(/variable posée/);
  const { id } = (await sessions(box))[0]!;
  client.type("/exit");
  await client.done;
  const rows = family(service.pid!);
  service.kill("SIGTERM");
  await gone(rows);
  assert.deepEqual(readOpenSessions(box.directory).map(item => item.id), [id]);

  const again = await start();
  await reopened(box, 1);
  const engine = family(again.pid!).find(row => row.command.includes(`--resume ${id}`));
  assert.ok(engine?.command.includes(`--env-file-if-exists=${join(box.root, "absent.env")} `), `le moteur reprend la session, avec le fichier de clés de sa fenêtre : ${engine?.command}`);
  assert.match(readFileSync(logPath(box.directory), "utf8"), new RegExp(`session ${id} reopening`));
});

const commands = { ...timeout, skip: process.platform !== "linux" && "commandes réelles sous Linux, avec un faux systemctl" };
test("sous Linux, octave service et octave passent par le systemctl du compte", commands, async t => {
  const box = sandbox(t), tools = join(box.root, "outils"), calls = join(box.root, "appels"), main = join(box.root, "principal"), config = join(box.root, "config");
  mkdirSync(tools);
  writeFileSync(calls, "");
  // Le faux lance ce que dit l'unité, comme systemd. Le vrai n'est jamais dans ce PATH.
  writeFileSync(join(tools, "systemctl"), `#!${process.execPath}
const { appendFileSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const [, , , verb, ...rest] = process.argv, dir = ${JSON.stringify(join(config, "systemd/user"))}, unit = dir + "/${UNIT}", link = dir + "/default.target.wants/${UNIT}";
const pid = () => { try { const value = Number(readFileSync(${JSON.stringify(main)}, "utf8")); process.kill(value, 0); return value; } catch { return 0; } };
appendFileSync(${JSON.stringify(calls)}, [verb, process.env.XDG_RUNTIME_DIR].join(" ") + "\\n");
if (verb === "enable") { mkdirSync(dir + "/default.target.wants", { recursive: true }); symlinkSync(unit, link); }
if (verb === "show") console.log(rest.includes("--property=MainPID") ? pid() : pid() ? "active" : "failed");
if (verb === "start") {
  const text = readFileSync(unit, "utf8"), words = line => line.match(/"(?:[^"\\\\]|\\\\.)*"/g).map(JSON.parse), [node, ...args] = words(/^ExecStart=(.*)$/m.exec(text)[1]);
  const env = { HOME: process.env.HOME, PATH: "/usr/bin:/bin", ...Object.fromEntries(text.split("\\n").filter(line => line.startsWith("Environment=")).map(line => words(line)[0].split(/=(.*)/s).slice(0, 2))) };
  const child = require("node:child_process").spawn(node, args, { env, detached: true, stdio: ["ignore", "ignore", openSync(/^StandardError=append:(.*)$/m.exec(text)[1], "a")] });
  writeFileSync(${JSON.stringify(main)}, String(child.pid)); child.unref();
}
`, { mode: 0o755 });
  writeFileSync(join(tools, "loginctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  // Sans le faux modèle, ni la clé factice : un moteur la vérifierait auprès du vrai fournisseur.
  const { NODE_OPTIONS: _model, OPENCODE_GO_API_KEY: _key, ...environment } = box.environment;
  const run = (file: string, ...args: string[]) => spawnSync(process.execPath, [join(octaveHome, file), ...args], { cwd: box.project, encoding: "utf8", timeout: 60_000,
    input: "", env: { ...environment, PATH: `${tools}:/usr/bin:/bin`, XDG_CONFIG_HOME: config, XDG_RUNTIME_DIR: "/run/user/0-autre-compte" } });
  const verbs = () => { const seen = readFileSync(calls, "utf8").trim().split("\n"); writeFileSync(calls, ""); return seen; };

  const enabled = run("bin/service.ts", "enable");
  assert.match(enabled.stdout, /starts with this machine .*\nOctave runs in the background \(pid \d+\)\.\n$/, enabled.stderr);
  const seen = verbs();
  assert.deepEqual(seen.slice(0, 3).map(line => line.split(" ")[0]), ["daemon-reload", "enable", "start"]);
  assert.ok(seen.every(line => line.endsWith(` /run/user/${process.getuid!()}`)), "le systemd de ce compte, quel que soit l'environnement");
  assert.equal(String(readService(box.directory)!.pid), readFileSync(main, "utf8"));

  const rows = family(readService(box.directory)!.pid);
  assert.match(run("bin/service.ts", "stop").stdout, /no longer runs in the background/);
  await gone(rows);
  verbs();
  // Sans écran, ce terminal ne peut rien afficher. Le service, lui, est parti par l'unité.
  const chat = run("bin/chat.ts");
  assert.ok(verbs().some(line => line.startsWith("start ")), chat.stderr);
  assert.equal(String(readService(box.directory)?.pid), readFileSync(main, "utf8"));
});

test("un service détaché ne tient aucune liste et oublie celle d'un autre", linux, async t => {
  const box = sandbox(t), list = join(box.directory, "open-sessions.json");
  mkdirSync(box.directory, { mode: 0o700 });
  writeFileSync(list, JSON.stringify({ version: 1, sessions: [] }));
  const page = await openPage(await box.open().link());
  await page.turn("bonjour");
  assert.equal(existsSync(list), false);
  await stopService(box.directory, readService(box.directory)!, {});
  assert.equal(existsSync(list), false);
});

test("une session rouverte garde le PATH, la langue et les réglages d'Octave de sa fenêtre, jamais ses clés ni son modèle imposé", () => {
  assert.deepEqual(reopenEnvironment({ PATH: "/a", LANG: "fr_FR.UTF-8", LC_ALL: "C", OCTAVE_CHILD_SANDBOX: "gondolin", HARNESS_SESSION_LOG_DIR: "/j", PI_MODEL: "x/y",
    OPENAI_API_KEY: "k", OCTAVE_SERVICE_KEY: "k", HARNESS_TOKEN: "k", DATABASE_URL: "u", AWS_SECRET_ACCESS_KEY: "k", TZ: undefined }),
  { PATH: "/a", LANG: "fr_FR.UTF-8", LC_ALL: "C", OCTAVE_CHILD_SANDBOX: "gondolin", HARNESS_SESSION_LOG_DIR: "/j" });
});
