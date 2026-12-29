import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseMoveArgs, parseOctaveArgs, runOctave, UsageError } from "../bin/octave.ts";
import type { Launch } from "../bin/octave.ts";
import { readOrigin } from "../src/move/project.ts";
import { REPLY, checkHost } from "../src/move/ssh.ts";
import { loadResume } from "../src/session-resume.ts";
import { readService, serviceStatus, stopSession } from "../gui/server/service-client.ts";
import { limit, reply, saved, server, sessions, simple, start } from "./fixtures/serveur.ts";
import { openPage, sandbox } from "./fixtures/service.ts";

test("une session part sur le serveur avec l'état exact du dépôt, sa conversation et ses variables", limit, async t => {
  const box = server(t), { project, remote, hub, git } = box;
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  writeFileSync(join(project, ".gitignore"), "node_modules/\n.env\n.harness-state/\n");
  for (const name of ["a.txt", "b.txt", "c.txt", "d.txt"]) writeFileSync(join(project, name), `${name} un\n`);
  git(project, "add", "-A"); git(project, "commit", "-qm", "Premier");
  git(project, "init", "-q", "--bare", hub);
  git(project, "remote", "add", "origin", "https://jeton-prive@github.exemple/moi/projet.git");
  git(project, "push", "-q", hub, "main"); git(project, "fetch", "-q", hub, "main:refs/remotes/origin/main");
  git(project, "config", "branch.travail.remote", "origin"); git(project, "config", "branch.travail.merge", "refs/heads/travail");
  // Le serveur atteint « GitHub » par son propre accès.
  writeFileSync(join(remote, ".gitconfig"), `[url "file://${hub}"]\n\tinsteadOf = https://github.exemple/moi/projet.git\n`);
  git(project, "switch", "-qc", "travail", "--no-track");
  writeFileSync(join(project, "a.txt"), "a.txt deux\n"); git(project, "commit", "-qam", "Pas encore poussé");
  writeFileSync(join(project, "b.txt"), "b ajouté\n"); git(project, "add", "b.txt"); writeFileSync(join(project, "b.txt"), "b modifié ensuite\n");
  unlinkSync(join(project, "c.txt"));
  writeFileSync(join(project, "-nouveau é.txt"), "neuf\n"); symlinkSync("a.txt", join(project, "lien"));
  writeFileSync(join(project, "outil.sh"), "#!/bin/sh\n"); chmodSync(join(project, "outil.sh"), 0o755);
  writeFileSync(join(project, ".env"), "SECRET=1\n"); chmodSync(join(project, ".env"), 0o600);
  mkdirSync(join(project, "node_modules")); writeFileSync(join(project, "node_modules/x.js"), "x");
  const id = await saved(project), state = () => [git(project, "status", "--porcelain"), git(project, "count-objects", "-v"), readdirSync(sessions(project)).join()], before = state();

  const refused = await box.move([], [".env", "non"]);
  assert.equal(refused.code, 1);
  assert.deepEqual([box.steps(), box.received()], [["hello"], []], "rien ne part avant l'accord");
  for (const expected of [/Retiens le compteur/, /1 turn/, /1 variable/, /travail at [0-9a-f]{8}, cloned from github\.exemple\/moi\/projet, plus 1 commit not pushed yet/,
    /4 modified or new files .*outil\.sh/, /Deletions +1 file: c\.txt/, /Not sent unless you add them: \.env, node_modules\//, /1 other local branch/, /openai\/gpt-4\.1-mini is not connected/, /Added \.env/, /Nothing was moved/]) assert.match(refused.text, expected);
  assert.doesNotMatch(refused.text, /jeton-prive/);

  const { code, text } = await box.move(["--with", ".env", "--yes"]);
  assert.equal(code, 0, text);
  assert.match(text, new RegExp(`ssh -t serveur 'cd ${remote}/projet && ${remote}/.local/bin/octave --resume ${id.slice(0, 8)} --here'`));
  assert.deepEqual(box.received(), ["projet"], "aucun dossier provisoire ne reste");
  const there = join(remote, "projet"), same = (...args: string[]) => assert.equal(git(there, ...args), git(project, ...args), args.join(" "));
  for (const args of [["status", "--porcelain"], ["rev-parse", "HEAD"], ["symbolic-ref", "HEAD"], ["diff", "--cached"], ["diff"], ["log", "--format=%H %s"], ["config", "branch.travail.merge"]]) same(...args);
  assert.equal(readFileSync(join(there, "-nouveau é.txt"), "utf8"), "neuf\n");
  assert.deepEqual([statSync(join(there, "outil.sh")).mode & 0o777, statSync(join(there, ".env")).mode & 0o777], [0o755, 0o600]);
  assert.equal(existsSync(join(there, "node_modules")), false);
  assert.equal(git(there, "config", "remote.origin.url").trim(), "https://github.exemple/moi/projet.git", "le jeton de l'adresse reste ici");
  assert.equal(git(there, "log", "--all", "--format=%s").includes("Octave move"), false);
  assert.deepEqual(state(), before, "le dépôt de départ ne change pas");

  let seen = "";
  const next = await start(there, (model, context) => { seen = JSON.stringify(context.messages); return reply(model, "Suite"); }, { id, here: true });
  try {
    await next.session.runTurn("Où en étions-nous ?");
    assert.match(seen, /turquoise/);
    assert.match(seen, new RegExp(`moved from .{0,3}${project}.{0,3} to .{0,3}${there}`));
    assert.match(seen, /1 variables restored/);
    assert.doesNotMatch(seen, /was moved to serveur/);
  } finally { await next.close(); }
  assert.match((await loadResume(sessions(project), project)).warning ?? "", /was moved to serveur .*projet/, "une reprise ici rappelle le déplacement");
});

test("un serveur qui ne peut pas cloner reçoit tout le dépôt par SSH", limit, async t => {
  const box = await simple(t), { project, remote, git, id } = box;
  git(project, "remote", "add", "origin", "https://github.exemple/moi/prive.git");
  writeFileSync(join(remote, ".gitconfig"), `[url "file://${remote}/absent"]\n\tinsteadOf = https://github.exemple/moi/prive.git\n`);
  git(project, "switch", "-q", "--detach");
  const { code, text } = await box.move([id.slice(0, 6), "--to", join(box.home, "travaux/projet"), "--yes"]);
  assert.equal(code, 0, text);
  assert.match(text, /serveur could not clone it.*Sending the repository over SSH instead/);
  const there = join(remote, "travaux/projet");
  assert.deepEqual([git(there, "rev-parse", "HEAD"), git(there, "status", "--porcelain"), git(there, "config", "remote.origin.url")],
    [git(project, "rev-parse", "HEAD"), "", "https://github.exemple/moi/prive.git\n"], "un ~ développé ici désigne le dossier personnel du serveur");
  assert.throws(() => git(there, "symbolic-ref", "-q", "HEAD"), "un commit détaché le reste");
  assert.equal((await loadResume(sessions(there), there, id, undefined, true)).transcript.sessionId, id);
});

test("sans Git, tout le dossier part sauf ce qui dépend du système, et un nom déjà pris sur le serveur est évité", limit, async t => {
  const box = server(t), { project, remote } = box;
  mkdirSync(join(project, "vide"), { recursive: true }); mkdirSync(join(project, ".venv/bin"), { recursive: true }); mkdirSync(join(remote, "projet"));
  writeFileSync(join(project, "notes.txt"), "bonjour"); writeFileSync(join(project, ".venv/bin/python"), "binaire");
  const first = await saved(project), id = await saved(project, "compteur += 1", "Deuxième partie.", { id: first });
  assert.equal((await box.move(["--yes"])).code, 0);
  assert.deepEqual(box.received(), ["projet", "projet-2"]);
  const there = join(remote, "projet-2");
  assert.deepEqual(readdirSync(there).sort(), [".harness-state", "notes.txt", "vide"]);
  assert.deepEqual(readdirSync(sessions(there)).sort(), [first, id].sort(), "la lignée suit");
  assert.equal(existsSync(join(sessions(there), first, "resume")), false, "sans les anciennes variables, devenues inutiles");
  const base = await loadResume(sessions(there), there, id, undefined, true);
  assert.match(JSON.stringify(base.transcript.messages), /turquoise.*Deuxième partie/);
  await assert.rejects(box.move(["--to", "~/projet-2", "--yes"]), /already exists on the server/);
  assert.equal((await box.move(["--to", "projet", "--yes"])).code, 0, "un dossier vide peut servir");
  assert.equal(existsSync(join(remote, "projet/notes.txt")), true);
});

test("rien ne part si la session est ouverte, si Git est au milieu d'une fusion ou sans personne pour répondre", limit, async t => {
  const box = await simple(t), { project, git, id } = box;
  const asked = await box.move([]);
  assert.deepEqual([asked.code, /Add --yes/.test(asked.text), box.steps()], [1, true, ["hello"]]);
  await assert.rejects(box.move(["--with", "../ailleurs", "--yes"]), /not inside the project/);
  await assert.rejects(box.move(["--with", "absent.txt", "--yes"]), /does not exist/);
  await assert.rejects(box.move(["--with", ".harness-state", "--yes"]), /cannot be added/);
  git(project, "switch", "-qc", "autre"); writeFileSync(join(project, "a.txt"), "x\n"); git(project, "commit", "-qam", "x");
  git(project, "switch", "-q", "main"); writeFileSync(join(project, "a.txt"), "y\n"); git(project, "commit", "-qam", "y");
  assert.throws(() => git(project, "merge", "autre"));
  await assert.rejects(box.move(["--yes"]), /merge, rebase or similar Git operation is in progress/);
  git(project, "merge", "--abort");
  const open = await start(project, model => reply(model, "jamais"), { id });
  try { await assert.rejects(box.move([id, "--yes"]), /lineage already in use/); } finally { await open.close(); }
  const alone = await start(project, model => reply(model, "Bonjour"));
  try {
    await alone.session.runTurn("Bonjour");
    await assert.rejects(box.move(["--yes"]), /still open in a terminal\. Close it with \/exit/);
  } finally { await alone.close(); }
  assert.deepEqual([box.steps(), box.received()], [["hello"], []]);
});

test("un serveur sans Octave, ou trop ancien, est nommé sans jamais y lancer de demande au modèle", limit, async t => {
  const box = await simple(t), trace = join(box.parent, "ancien.txt");
  box.install(`#!/bin/sh\necho "$@" >>${JSON.stringify(trace)}\necho "Usage: octave [--gui]"\n`);
  await assert.rejects(box.move(["--yes"]), /too old to receive a session\. Run octave update there/);
  assert.equal(readFileSync(trace, "utf8"), "--help\n");
  // Celui-là sait recevoir, mais pas ouvrir la session avec la commande affichée ici à la fin.
  box.install(`#!/bin/sh\n[ "$1" = --help ] && { echo "octave move"; exit; }\ncat >/dev/null\necho '${REPLY}{"ok":{"protocol":1}}'\n`);
  await assert.rejects(box.move(["--yes"]), /Run octave update on both/);
  assert.deepEqual(box.received(), []);
  unlinkSync(join(box.remote, ".local/bin/octave"));
  await assert.rejects(box.move(["--yes"]), /Octave is not installed on serveur/);
});

test("octave move lit ses arguments, n'envoie jamais une faute au modèle et masque les accès de l'adresse du dépôt", t => {
  assert.deepEqual(parseOctaveArgs(["move", "vps", "2ec4d88b", "--to", "~/x", "--with", ".env", "--with", "data", "--yes"]).kind, "move");
  assert.deepEqual(parseMoveArgs(["vps", "2ec4d88b", "--to", "~/x", "--with", ".env", "--with", "data", "--yes"]), { host: "vps", session: "2ec4d88b", to: "~/x", with: [".env", "data"], yes: true });
  assert.deepEqual(parseOctaveArgs(["move the tests"]), { kind: "cli", args: ["move the tests"] });
  for (const args of [[], ["vps", "pas-un-id"], ["vps", "2ec4", "x"], ["vps", "--force"], ["vps", "--to"], ["vps", "--to", "a", "--to", "b"]]) assert.throws(() => parseOctaveArgs(["move", ...args]), UsageError, args.join(" "));
  // Sans ce fichier, Node l'écrirait dans les erreurs : après une coupure, ce serait la dernière ligne reçue, prise pour la cause.
  const launches: Launch[] = [], home = mkdtempSync(join(tmpdir(), "octave-cles-")), receive = ["--receive", "hello"];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const args of [["vps"], receive, receive]) {
    if (launches.length === 2) writeFileSync(join(home, ".env.local"), "");
    runOctave(["move", ...args], { home, node: "/n/node", environment: { PATH: "/usr/bin" }, say: () => {}, ensurePage: () => assert.fail(), update: () => assert.fail(), window: () => assert.fail(), terminal: true, handOver: launch => { launches.push(launch); } });
  }
  const script = join(home, "bin/move.ts");
  assert.deepEqual(launches.map(launch => launch.args), [[script, "vps"], [script, ...receive], [`--env-file-if-exists=${join(home, ".env.local")}`, script, ...receive]], "seul le serveur lit ses clés, s'il en a");
  for (const host of ["-oProxyCommand=x", "a b", "$(x)", ""]) assert.throws(() => checkHost(host), /not an SSH host/);
  assert.deepEqual(readOrigin("https://moi:jeton@github.com/x/y.git"), { url: "https://github.com/x/y.git", shown: "github.com/x/y", clonable: true });
  assert.deepEqual(readOrigin("git@github.com:x/y.git"), { url: "git@github.com:x/y.git", shown: "github.com/x/y", clonable: true });
  assert.equal(readOrigin("/Users/moi/depot.git").clonable, false);
});

test("une session gardée ouverte par Octave est fermée après accord, puis déplacée", { ...limit, timeout: 120_000 }, async t => {
  const box = server(t), open = sandbox(t), window = open.open(), page = await openPage(await window.link());
  assert.equal(await page.turn("retiens"), "variable posée");
  const go = (answers: string[]) => box.move([], answers, { cwd: open.project, service: open.directory });
  await assert.rejects(box.move(["--with", "absent.txt"], ["oui", "oui"], { cwd: open.project, service: open.directory }), /absent\.txt does not exist/);
  box.fail("avant", "hello");
  await assert.rejects(go(["oui", "oui"]), /connection to serveur was lost/);
  assert.equal((await serviceStatus(readService(open.directory)))!.sessions.length, 1, "une demande impossible ou un serveur injoignable ne ferme rien");
  const kept = await go(["non"]);
  assert.deepEqual([kept.code, kept.questions.length, box.steps()], [1, 1, ["hello", "hello"]]);
  assert.match(kept.questions[0]!, new RegExp(`Session ${page.session.slice(0, 8)} is open in Octave\\. Save and close it to continue\\?`));
  assert.equal((await serviceStatus(readService(open.directory)))!.sessions.length, 1, "un refus ne ferme rien");
  const moved = await go(["oui", "oui"]);
  assert.equal(moved.code, 0, moved.text);
  assert.match(moved.text, /1 variable\n/);
  const there = join(box.remote, "projet");
  assert.equal((await loadResume(sessions(there), there, page.session, undefined, true)).transcript.sessionId, page.session);
});

test("une session reprise dans Octave sans nouveau message est fermée après accord, puis sa source est déplacée", { ...limit, timeout: 120_000 }, async t => {
  const box = server(t), open = sandbox(t), first = open.open(), page = await openPage(await first.link());
  assert.equal(await page.turn("retiens"), "variable posée");
  await first.close();
  await stopSession(readService(open.directory)!, page.session, false);
  const resumed = await openPage(await open.open({ engine: ["--resume", page.session] }).link());
  assert.notEqual(resumed.session, page.session);
  const go = (answers: string[]) => box.move([], answers, { cwd: open.project, service: open.directory });
  const kept = await go(["non"]);
  assert.equal(kept.code, 1);
  assert.match(kept.questions[0]!, new RegExp(`Session ${resumed.session.slice(0, 8)} is open in Octave\\. Save and close it to continue\\?`));
  assert.equal((await serviceStatus(readService(open.directory)))!.sessions.length, 1, "un refus ne ferme rien");
  const moved = await go(["oui", "oui"]);
  assert.equal(moved.code, 0, moved.text);
  assert.match(moved.text, /1 variable\n/);
});

test("nommer une session continuée dans une autre encore ouverte ne ferme rien et ne laisse pas ses messages derrière", { ...limit, timeout: 120_000 }, async t => {
  const box = server(t), open = sandbox(t), first = open.open(), page = await openPage(await first.link());
  assert.equal(await page.turn("retiens"), "variable posée");
  await first.close();
  await stopSession(readService(open.directory)!, page.session, false);
  const next = await openPage(await open.open({ engine: ["--resume", page.session] }).link());
  assert.equal(await next.turn("relis"), "la variable vaut 42");
  await assert.rejects(box.move([page.session.slice(0, 8), "--yes"], undefined, { cwd: open.project, service: open.directory }),
    new RegExp(`Session ${page.session.slice(0, 8)} continues in session ${next.session.slice(0, 8)}, which is open in Octave\\. Move ${next.session.slice(0, 8)} instead, or close it first\\.`));
  assert.deepEqual((await serviceStatus(readService(open.directory)))!.sessions.map(item => item.id), [next.session]);
  assert.deepEqual(box.received(), []);
});

test("les commandes encore en marche sont nommées avant l'accord, puis à l'agent sur le serveur", limit, async t => {
  const box = server(t), { project, remote } = box;
  mkdirSync(project);
  const id = await saved(project, "serveur = await process.start('sleep 300 # npm run dev')\nfini = await process.start('true')\nawait fini.wait(timeout=10)\nawait bash('sleep 301 >/dev/null 2>&1 &')");
  const { code, text } = await box.move(["--yes"]);
  assert.equal(code, 0, text);
  assert.match(text, /Stopped with the session: sleep 300 # npm run dev, sleep 301 >\/dev\/null 2>&1 &\n/);
  const there = join(remote, "projet");
  let seen = "";
  const next = await start(there, (model, context) => { seen = JSON.stringify(context.messages); return reply(model, "Je les relance ?"); }, { id, here: true });
  try {
    await next.session.runTurn("Continue");
    assert.match(JSON.parse(`"${/Still running at the last save, now stopped[^\]]*\]/.exec(seen)?.[0] ?? ""}"`), /\["sleep 300 # npm run dev","sleep 301 >\/dev\/null 2>&1 &"\]/);
  } finally { await next.close(); }
  assert.deepEqual((await loadResume(sessions(there), there)).running, [], "une fois la session reprise, elles ne tournent plus");
});

test("le plan ne ment pas : un fichier ignoré, un dépôt imbriqué ou une modification cachée ne passe pas sans être dit", limit, async t => {
  const box = await simple(t), { project, remote, git } = box;
  for (const name of ["config", "masque.txt", "suppose.txt", "intact.txt"]) writeFileSync(join(project, name), "avant\n");
  git(project, "add", "-A"); git(project, "commit", "-qm", "Second");
  unlinkSync(join(project, "config")); mkdirSync(join(project, "config")); writeFileSync(join(project, "config/visible.txt"), "v"); writeFileSync(join(project, "config/secret.txt"), "s");
  git(project, "update-index", "--skip-worktree", "masque.txt"); git(project, "update-index", "--assume-unchanged", "suppose.txt", "intact.txt");
  for (const name of ["masque.txt", "suppose.txt"]) writeFileSync(join(project, name), "caché\n");
  mkdirSync(join(project, "autre")); git(join(project, "autre"), "init", "-q"); writeFileSync(join(project, "autre/.env"), "s");
  writeFileSync(join(project, "prevu.txt"), "p\n"); git(project, "add", "-N", "prevu.txt");
  const { code, text } = await box.move(["--yes"]);
  assert.equal(code, 0, text);
  assert.match(text, /4 modified or new files \([^)]*\): masque\.txt, prevu\.txt, suppose\.txt, config\/visible\.txt\n/);
  assert.match(text, /Not sent unless you add them: autre\/, config\/secret\.txt/);
  const there = join(remote, "projet");
  assert.deepEqual(readdirSync(there).sort(), [".git", ".gitignore", ".harness-state", "a.txt", "config", "intact.txt", "masque.txt", "prevu.txt", "suppose.txt"]);
  assert.deepEqual(readdirSync(join(there, "config")), ["visible.txt"]);
  assert.equal(readFileSync(join(there, "masque.txt"), "utf8") + readFileSync(join(there, "suppose.txt"), "utf8"), "caché\ncaché\n");
  assert.equal(git(there, "status", "--porcelain"), git(project, "status", "--porcelain").replace("?? autre/\n", ""), "les modifications cachées le restent, un ajout prévu aussi");
});

test("un dossier suivi devenu fichier ou lien arrive tel quel", limit, async t => {
  const box = await simple(t), { project, remote, git } = box;
  for (const name of ["un", "deux/fond"]) { mkdirSync(join(project, name), { recursive: true }); writeFileSync(join(project, name, "f.txt"), "f\n"); }
  git(project, "add", "-A"); git(project, "commit", "-qm", "Dossiers");
  rmSync(join(project, "un"), { recursive: true }); writeFileSync(join(project, "un"), "fichier\n");
  mkdirSync(join(box.home, "ailleurs/fond"), { recursive: true }); writeFileSync(join(box.home, "ailleurs/fond/f.txt"), "hors du projet");
  rmSync(join(project, "deux"), { recursive: true }); symlinkSync("../ailleurs", join(project, "deux"));
  const { code, text } = await box.move(["--yes"]);
  assert.equal(code, 0, text);
  const there = join(remote, "projet");
  assert.deepEqual([readFileSync(join(there, "un"), "utf8"), readlinkSync(join(there, "deux"))], ["fichier\n", "../ailleurs"]);
  assert.equal(git(there, "status", "--porcelain"), git(project, "status", "--porcelain"));
});

test("un dépôt sans commit et un serveur avec Git LFS arrivent dans le bon état", limit, async t => {
  const box = server(t), { project, remote, hub, git } = box;
  mkdirSync(project); git(project, "init", "-q", "-b", "main"); writeFileSync(join(project, "neuf.txt"), "n\n"); git(project, "add", "-A");
  const other = join(box.parent, "autre"); mkdirSync(other); git(other, "init", "-q", "-b", "main"); git(other, "commit", "-qm", "Distant", "--allow-empty"); git(other, "init", "-q", "--bare", hub); git(other, "push", "-q", hub, "main");
  git(project, "remote", "add", "origin", "https://github.exemple/moi/vide.git");
  // Un filtre LFS obligatoire dont les objets sont hors d'atteinte.
  writeFileSync(join(remote, ".gitconfig"), `[url "file://${hub}"]\n\tinsteadOf = https://github.exemple/moi/vide.git\n[filter "lfs"]\n\trequired = true\n\tsmudge = test -n \\"$GIT_LFS_SKIP_SMUDGE\\" && cat\n\tclean = cat\n`);
  await saved(project);
  assert.equal((await box.move(["--yes"])).code, 0);
  assert.equal(git(join(remote, "projet"), "status", "--porcelain", "-b", "--untracked-files=no"), "## No commits yet on main\nA  neuf.txt\n");
  writeFileSync(join(project, ".gitattributes"), "*.bin filter=lfs\n"); writeFileSync(join(project, "gros.bin"), "pointeur\n"); git(project, "add", ".gitattributes", "gros.bin"); git(project, "commit", "-qm", "LFS");
  const { code, text } = await box.move(["--yes"]);
  assert.equal(code, 0, text);
  assert.match(text, /Git LFS files are not moved/);
  // Un Git LFS installé pour tout le système, comme sur GitHub, a enregistré son propre pointeur.
  assert.equal(readFileSync(join(remote, "projet-2/gros.bin"), "utf8"), git(project, "show", "HEAD:gros.bin"));
});

test("une panne de Git n'est jamais prise pour un dossier sans Git, et sans Git les secrets évidents restent ici", limit, async t => {
  const box = await simple(t), { project, home, remote } = box;
  writeFileSync(join(home, ".gitconfig"), "[section cassée\n");
  await assert.rejects(box.move(["--yes"]), /Git could not read this project.*bad config/);
  assert.deepEqual([box.steps(), box.received()], [[], []]);
  unlinkSync(join(home, ".gitconfig"));
  const plain = join(home, "simple"), nested = join(plain, "outil");
  mkdirSync(nested, { recursive: true }); box.git(nested, "init", "-q"); box.git(plain, "init", "-q", "--bare", "miroir.git"); writeFileSync(join(nested, "x"), "x");
  for (const name of [".env", ".env.local", ".env.example", "notes.txt"]) writeFileSync(join(plain, name), name);
  await saved(plain);
  const { code, text } = await box.move(["--yes"], undefined, { cwd: plain });
  assert.equal(code, 0, text);
  assert.match(text, /2 files \([^)]*\): \.env\.example, notes\.txt\n/);
  assert.match(text, /Not sent unless you add them: \.env, \.env\.local, miroir\.git\/, outil\//);
  assert.deepEqual(readdirSync(join(remote, "simple")).sort(), [".env.example", ".harness-state", "notes.txt"]);
});

test("une modification que Git tient pour douteuse part, un secret nouveau reste et se voit toujours dans la liste", limit, async t => {
  const box = await simple(t), { project, remote, git } = box, noted = () => git(project, "diff", "--name-only");
  const removed = [...Array.from({ length: 13 }, (_, rank) => `d${rank + 10}.txt`), "vieux.pem"];
  for (const name of ["..notes", ...removed]) writeFileSync(join(project, name), "avant\n");
  git(project, "add", "-A"); git(project, "commit", "-qm", "Notes"); writeFileSync(join(project, "..notes"), "après\n");
  git(project, "remote", "add", "origin", "moi:JETON@exemple.fr:x.git");
  // Même taille, même seconde que l'index : seule la date de l'index dit à Git de relire le fichier.
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise(done => setTimeout(done, 1000 - Date.now() % 1000));
    writeFileSync(join(project, "a.txt"), "1.2\n"); git(project, "add", "a.txt"); writeFileSync(join(project, "a.txt"), "1.3\n");
    if (Math.floor(statSync(join(project, "a.txt")).ctimeMs / 1000) === Math.floor(statSync(join(project, ".git/index")).mtimeMs / 1000)) break;
  }
  assert.equal(noted(), "..notes\na.txt\n");
  for (const name of removed) unlinkSync(join(project, name));
  for (let rank = 10; rank < 30; rank++) writeFileSync(join(project, `n${rank}.txt`), "n");
  mkdirSync(join(project, "service")); writeFileSync(join(project, "service/.env"), "SECRET=1"); writeFileSync(join(project, "service/z.pem"), "clé");
  git(project, "add", "-f", "service/z.pem");
  git(project, "init", "-q", "--bare", "miroir.git"); git(project, "--git-dir=miroir.git", "config", "remote.origin.url", "https://jeton@exemple.fr/x");
  const { code, text } = await box.move(["--yes"]);
  assert.equal(code, 0, text);
  assert.match(text, /22 modified or new files \([^)]*\): \.\.notes, a\.txt, n10\.txt.* and 10 more\n/);
  assert.match(text, /Not sent unless you add them: service\/\.env, miroir\.git\/\n/);
  assert.match(text, /Deletions +14 files: vieux\.pem, d10\.txt/);
  assert.match(text, /Stays on this computer\n[^]*The address of origin/);
  assert.doesNotMatch(text, /JETON/);
  assert.match(text, /Staged +2 files: service\/z\.pem, a\.txt\n/);
  const there = join(remote, "projet");
  assert.deepEqual(["..notes", "a.txt", "service/z.pem"].map(name => readFileSync(join(there, name), "utf8")), ["après\n", "1.3\n", "clé"]);
  assert.deepEqual([existsSync(join(there, "service/.env")), existsSync(join(there, "miroir.git"))], [false, false]);
});

test("aucun accès placé dans l'adresse du dépôt ne part, même sous une forme qu'Octave ne sait pas lire", () => {
  for (const [value, url, clonable] of [["https://exemple.fr/x.git?private_token=JETON#JETON", "https://exemple.fr/x.git", true], ["moi:JETON@exemple.fr:x.git", "", false], ["github-travail:moi/x.git", "github-travail:moi/x.git", true],
    ["https://moi:JETON@exemple.fr:port/x.git", "", false], ["ext::ssh JETON@exemple.fr", "", false], ["../depot.git", "../depot.git", false]] as const) {
    const origin = readOrigin(value);
    assert.deepEqual([origin.url, origin.clonable, origin.shown.includes("JETON")], [url, clonable, false], value);
  }
});
