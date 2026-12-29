// Commande `octave service` : voir, lancer, arrêter, et démarrer à l'ouverture de session. launchctl est toujours simulé et
// l'agent écrit dans un dossier jetable : rien n'est chargé dans la vraie session de macOS.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LABEL, agentPath, agentPlist, disableAgent, enableAgent } from "../bin/login-agent.ts";
import type { LoginAgents } from "../bin/login-agent.ts";
import { UsageError, parseOctaveArgs, parseServiceArgs, runOctave } from "../bin/octave.ts";
import type { Launch } from "../bin/octave.ts";
import { previousServiceNote, runServiceCommand } from "../bin/service.ts";
import type { ServiceRuntime } from "../bin/service.ts";
import { readService, serviceStatus } from "../gui/server/service-client.ts";
import { family, gone, openPage, release, running, sandbox, services, timeout, until } from "./fixtures/service.ts";
import type { Box } from "./fixtures/service.ts";

/** launchd simulé : il retient ce qu'il reçoit, et répond comme le vrai quand l'agent n'est pas chargé. */
function fakeAgents(box: Box, refuse = false) {
  const calls: string[][] = [];
  let loaded = false;
  const agents: LoginAgents = { directory: join(box.root, "LaunchAgents"), uid: 501, launchctl(args) {
    calls.push(args);
    if (args[0] === "bootstrap") { if (refuse) return { status: 5, stderr: "Bootstrap failed: 5: Input/output error\n" }; loaded = true; return { status: 0, stderr: "" }; }
    const found = loaded;
    loaded = false;
    return found ? { status: 0, stderr: "" } : { status: 3, stderr: "Boot-out failed: 3: No such process\n" };
  } };
  return { agents, calls };
}

/** Lance une commande et rend son code et ses lignes. */
function commands(box: Box, extra: Partial<ServiceRuntime> = {}) {
  return async (...args: string[]) => {
    const lines: string[] = [];
    const code = await runServiceCommand(args, { home: box.root, node: "/n/node", environment: box.environment, directory: box.directory, release: release(box, "v1"),
      entry: join(box.root, "service.mjs"), say: line => lines.push(line), ...extra });
    return { code, text: lines.join("\n") };
  };
}

test("octave service n'est jamais envoyé au modèle comme une demande, et refuse ce qu'il ne connaît pas", () => {
  assert.deepEqual(parseOctaveArgs(["service"]), { kind: "service", args: [], action: "status" });
  assert.deepEqual(parseOctaveArgs(["service", "stop", "--force"]), { kind: "service", args: ["stop", "--force"], action: "stop" });
  assert.deepEqual(parseOctaveArgs(["service de messagerie : résume-le"]), { kind: "cli", args: ["service de messagerie : résume-le"] });
  assert.deepEqual(parseServiceArgs(["stop", "2ec4d88b"]), { action: "stop", force: false, session: "2ec4d88b" });
  for (const args of [["arrête"], ["stop", "2ec"], ["stop", "../x"], ["stop", "2ec4d88b", "2ec4d88c"], ["start", "--force"], ["status", "x"], ["stop", "--force", "--force"], ["kill", "2ec4d88b"], ["enable", "2ec4d88b"]])
    assert.throws(() => parseServiceArgs(args), UsageError, args.join(" "));
});

test("octave construit la page avant de lancer le service, et seulement là où l'app peut s'ouvrir", () => {
  const calls: string[] = [], launches: Launch[] = [];
  let window: "ready" | "headless" | "skipped" = "ready";
  const run = (...args: string[]) => runOctave(args, { home: "/o", node: "/n/node", environment: { PATH: "/usr/bin" }, say: () => {}, ensurePage: () => { calls.push("page"); },
    update: () => assert.fail(), terminal: true, window: () => window, handOver: launch => { calls.push("lancement"); launches.push(launch); } });
  for (const action of ["start", "restart"]) run("service", action);
  assert.deepEqual(calls.splice(0), ["page", "lancement", "page", "lancement"]);
  for (const args of [[], ["stop", "--force"], ["enable"], ["kill"]]) run("service", ...args);
  assert.deepEqual(calls, ["lancement", "lancement", "lancement", "lancement"]);
  assert.deepEqual([launches[3]!.file, launches[3]!.args], ["/n/node", ["/o/bin/service.ts", "stop", "--force"]]);
  calls.length = 0;
  for (window of ["headless", "skipped"] as const) run("service", "restart");
  assert.deepEqual(calls, ["lancement", "lancement"], "un serveur sans écran démarre le service sans rien construire");
});

test("les commandes lancent, montrent et arrêtent le service", timeout, async t => {
  const box = sandbox(t), octave = commands(box);
  assert.match((await octave()).text, /^Octave is not running in the background\. It starts with octave, with the app/);
  assert.equal((await octave("stop")).text, "Octave is not running in the background.");
  const started = await octave("start"), { pid } = readService(box.directory)!;
  assert.deepEqual(started, { code: 0, text: `Octave runs in the background (pid ${pid}).` });
  assert.match((await octave("start")).text, /already runs in the background/);
  assert.equal(services(box).length, 1);

  const window = box.open(), page = await openPage(await window.link()), id = page.session.slice(0, 8);
  await page.send("attends la fermeture");
  await until(() => running(box), "tour en cours");
  const status = (await octave("status")).text;
  assert.match(status, new RegExp(`\\(pid ${pid}\\) since .*\\n  Version   current\\n  Windows   1\\n  Sessions  1, 1 running a turn\\n    ${id}  running  ${box.project.replace(homedir(), "~")}`));
  assert.ok(!status.includes(readService(box.directory)!.token));
  for (const args of [["stop"], ["restart"], ["stop", id]]) {
    const refused = await octave(...args);
    assert.equal(refused.code, 1);
    assert.match(refused.text, /Nothing was stopped\. A session is running a turn\. .*--force/);
  }
  assert.equal(await running(box), true);
  await assert.rejects(octave("stop", "abcd1234"), /No open session starts with abcd1234/);
  assert.match((await octave("stop", id, "--force")).text, new RegExp(`Session ${id} \\(projet\\) is saved and closed`));
  assert.deepEqual((await serviceStatus(readService(box.directory)))!.sessions, []);

  const rows = family(pid);
  assert.match((await octave("restart")).text, /Octave runs in the background \(pid \d+\)\.$/);
  await gone(rows);
  assert.match((await octave("stop")).text, /Octave no longer runs in the background\.$/);
  assert.equal((await octave("kill")).text, "Octave is not running in the background.");
  await octave("start");
  assert.match((await octave("kill")).text, /resume from their last save/);
  assert.equal(readService(box.directory), undefined);
});

test("un service de l'ancienne version est signalé après octave update, jamais arrêté", timeout, async t => {
  const box = sandbox(t), octave = commands(box), later = { home: box.root, directory: box.directory, release: release(box, "v2") };
  assert.equal(await previousServiceNote(later), undefined, "aucun service");
  await octave("start");
  assert.equal(await previousServiceNote({ ...later, release: release(box, "v1") }), undefined, "même version");
  assert.match((await previousServiceNote(later))!, /still runs the previous version of Octave\. It has 0 open sessions\. Run octave service restart/);
  const updated = commands(box, { release: release(box, "v2") });
  assert.match((await updated()).text, /Version   previous\. Run octave service restart/);
  assert.match((await updated("start")).text, /already runs[^]*octave service restart/);
  assert.match((await commands(box, { release: { home: "/autre", fingerprint: "v1" } })()).text, /Version   another copy/);
  assert.equal(services(box).length, 1);
});

test("le démarrage à l'ouverture de session ne se pose que sur demande, lance la commande courte et se retire aussi simplement", async t => {
  const box = sandbox(t), { agents, calls } = fakeAgents(box), octave = commands(box, { agents });
  assert.match((await octave()).text, /Start at login: off\. Turn it on with octave service enable$/);
  assert.deepEqual(calls, [], "voir l'état ne parle pas à launchd");
  assert.match((await octave("enable")).text, /now starts in the background at login/);
  const path = agentPath(agents);
  assert.deepEqual(calls.splice(0), [["bootout", `gui/501/${LABEL}`], ["bootstrap", "gui/501", path]]);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(agents.directory), [`${LABEL}.plist`], "aucun fichier temporaire");
  const plist = readFileSync(path, "utf8");
  assert.ok(plist.includes(`<string>/n/node</string>\n    <string>${box.root}/bin/octave.ts</string>\n    <string>service</string>\n    <string>start</string>`), plist);
  assert.doesNotMatch(plist, /KeepAlive|essai-sans-reseau|OPENCODE|PI_MODEL/, "ni relance forcée, ni clé, ni réglage de session");
  assert.match(plist, /<key>AbandonProcessGroup<\/key>\n  <true\/>/);
  assert.match((await octave()).text, /Start at login: on\./);
  assert.match((await commands(box, { agents, node: "/autre/node" })()).text, /Start at login: on, for another copy/);
  assert.equal((await octave("enable")).code, 0, "relancée, elle remplace l'agent");
  assert.match((await octave("disable")).text, /no longer starts at login\. A running background service keeps running/);
  assert.deepEqual(readdirSync(agents.directory), []);
  assert.match((await octave("disable")).text, /was not set to start at login/);
  assert.equal(services(box).length, 0, "ni enable ni disable ne lancent de service ici");
  await assert.rejects(commands(box)("enable"), /only available on macOS/);
});

test("un agent refusé par macOS ne laisse aucun fichier, et ses chemins sont protégés dans le plist", t => {
  const box = sandbox(t), { agents } = fakeAgents(box, true), command = { program: ["/a & b/<node>", "x"], environment: { HARNESS_AUTH_DIR: "/r & s" }, log: "/l" };
  assert.throws(() => enableAgent(agents, command), /macOS refused the login item: Bootstrap failed: 5/);
  assert.deepEqual(readdirSync(agents.directory), []);
  assert.equal(disableAgent(agents), false);
  const plist = agentPlist(command);
  assert.ok(plist.includes("<string>/a &amp; b/&lt;node&gt;</string>") && plist.includes("<key>HARNESS_AUTH_DIR</key>\n    <string>/r &amp; s</string>"), plist);
});

test("macOS lit le plist de l'agent", { skip: process.platform !== "darwin" && "plutil de macOS" }, async t => {
  const box = sandbox(t), { execFileSync } = await import("node:child_process"), path = join(box.root, "agent.plist");
  mkdirSync(box.root, { recursive: true });
  writeFileSync(path, agentPlist({ program: ["/a & b/node", "/o/bin/octave.ts", "service", "start"], environment: {}, log: "/l" }));
  const read = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" }));
  assert.deepEqual(read, { Label: LABEL, ProgramArguments: ["/a & b/node", "/o/bin/octave.ts", "service", "start"], RunAtLoad: true, AbandonProcessGroup: true, ProcessType: "Interactive", StandardErrorPath: "/l" });
});
