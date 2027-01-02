// Une version téléchargée (bin/bundle.ts) suit les versions publiées ; une copie Git suit main, comme ci-dessous.
// `octave update` : avance rapide de main sur sa branche amont, puis dépendances, et bin/prepare.ts (ce qui manque, puis bilan).
// Les refus sont décidés par les codes de sortie de git, jamais par ses messages. Les fichiers non suivis, ignorés compris
// (.env.local), ne sont jamais touchés : git refuse lui-même une avance rapide qui en écraserait un.
import { bundleOf, discardStages, downloaded, INCOMPLETE, installAgain, placeRuntime, REFUSED } from "./bundle.ts";
import { createsUserOwnedFiles, gitExecutable } from "../src/infra/platform.ts";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

/** Refus expliqué : rien n'a été modifié, le message dit quoi faire. */
export class UpdateRefusal extends Error {}

/** Mise à jour faite, mais le bilan qui la suit signale un élément manquant : il dit déjà quoi faire. */
export class UpdateIncomplete extends Error {}

/** Étapes lourdes, remplaçables dans les tests. Elles tournent après l'avance rapide, en processus séparés : elles lisent les fichiers à jour. */
export interface UpdateSteps {
  dependencies(): void;
  /** bin/prepare.ts avec ces options : ce qui manque, puis le bilan. Rend son code de sortie. */
  prepare(skip: readonly string[]): number;
  /** Dit si un service d'arrière-plan de l'ancienne version tourne encore. Il n'est jamais arrêté ici. */
  service(): void;
}

export interface UpdateOptions {
  home: string;
  say: (line: string) => void;
  node?: string;
  environment?: NodeJS.ProcessEnv;
  /** --sans-gondolin, --sans-chromium, --sans-bureau : passées à bin/prepare.ts. */
  skip?: readonly string[];
  steps?: Partial<UpdateSteps>;
  /** Bureau : réexaminer la copie et ne fusionner que le commit confirmé. */
  plan?: UpdatePlan;
}

/** Tampon écrit par scripts/setup-python.ts dans le `.venv` qu'il vient de créer : l'empreinte de la recette qui l'a fait. */
export const PYTHON_STAMP = ".venv/.octave-recipe";

/** Empreinte de la recette de Python, comparée au tampon du `.venv` : une recette changée est appliquée, même après une mise à jour interrompue. */
export function pythonRecipe(home: string): string {
  try { return createHash("sha256").update(readFileSync(join(home, "scripts/setup-python.ts"))).digest("hex"); } catch { return ""; }
}

const short = (commit: string) => commit.slice(0, 7);

/** Chemin à recopier tel quel dans un terminal. */
export function shellQuote(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}

/** Environnement de npm et de ses scripts : le dossier de ce Node d'abord, pour qu'ils tournent sous le même Node (nvm hors du PATH). */
export function withNode(node: string, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...environment, PATH: [dirname(node), environment.PATH].filter(Boolean).join(delimiter) };
}

/**
 * Environnement du chat et du lanceur : le dossier de ce Node en dernier recours, après le PATH reçu. Un Node du projet
 * (nvm use) passe avant pour les commandes de l'agent ; sans Node dans le PATH (application lancée hors terminal),
 * les outils `#!/usr/bin/env node` comme playwright-cli trouvent celui-ci. Sans PATH, le repli système est gardé.
 */
export function withNodeFallback(node: string, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const path = environment.PATH ?? "/usr/local/bin:/usr/bin:/bin", folder = dirname(node);
  return { ...environment, PATH: path.split(delimiter).includes(folder) ? path : [path, folder].filter(Boolean).join(delimiter) };
}

/** Premier exécutable de ce nom dans ce PATH, ou undefined. */
export function findInPath(name: string, path: string | undefined): string | undefined {
  for (const folder of (path ?? "").split(delimiter).filter(Boolean)) {
    const path = join(folder, process.platform === "win32" ? `${name}.exe` : name);
    try { accessSync(path, constants.X_OK); return path; } catch { /* Absent de ce dossier. */ }
  }
  return undefined;
}

/** Le npm livré avec ce Node, sinon celui du PATH. */
export function npmFor(node: string, options: { cwd: string; env: NodeJS.ProcessEnv }) {
  // npm.cmd exigerait cmd.exe (nouvelle interprétation des arguments). Utiliser directement le CLI de ce Node.
  const cli = join(dirname(node), "node_modules/npm/bin/npm-cli.js");
  const beside = join(dirname(node), "npm");
  return (args: string[], failure: string) => process.platform === "win32"
    ? run(node, [cli, ...args], options, failure)
    : run(existsSync(beside) ? beside : "npm", args, options, failure);
}

export function run(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, failure: string): void {
  const result = spawnSync(command, args, { ...options, stdio: "inherit" });
  if (result.error || result.status !== 0) throw new Error(`${failure} (${result.error?.message ?? `code ${result.status ?? result.signal}`}).`);
}

export function defaultSteps(home: string, node: string, environment: NodeJS.ProcessEnv): UpdateSteps {
  const env = withNode(node, environment), npm = npmFor(node, { cwd: home, env });
  return {
    // --include=optional : un omit=optional d'un npmrc sauterait le moteur de VM de Gondolin.
    dependencies: () => npm(["ci", "--no-audit", "--no-fund", "--include=optional", ...(process.platform === "win32" ? ["--include=dev"] : [])], "npm ci failed"),
    // bin/prepare.ts est relu sur disque : c'est la version tout juste récupérée qui décide quoi préparer.
    prepare: skip => {
      const result = spawnSync(node, [join(home, "bin/prepare.ts"), ...skip], { cwd: home, env, stdio: "inherit" });
      if (result.error) throw new Error(`Could not start bin/prepare.ts (${result.error.message}).`);
      return result.status ?? 1;
    },
    service: () => {
      const script = join(home, "bin/service.ts");
      // Une information, jamais un échec de la mise à jour.
      if (existsSync(script)) spawnSync(node, [script, "--after-update"], { cwd: home, env, stdio: ["ignore", "inherit", "ignore"], timeout: 15_000 });
    },
  };
}

export interface UpdatePlan { before: string; target: string; /** Version téléchargée : déjà extraite ici, avant la fermeture de la fenêtre. */ stage?: string }
const STAMP = ".harness-state/octave-version.json";
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const packageVersion = (home: string) => JSON.parse(readFileSync(join(home, "package.json"), "utf8")).version as string;

function requireUserOwnership(home: string) {
  if (!createsUserOwnedFiles(home)) throw new UpdateRefusal("Update refused. Use a non-administrator PowerShell window that creates files owned by your account.");
}

/** Le lanceur réserve la copie avant de fermer la fenêtre. La CLI utilise le même verrou, sans dépendre de node_modules. */
export function lockUpdate(home: string): () => void {
  requireUserOwnership(home);
  const file = join(home, ".harness-state/octave-update.lock");
  mkdirSync(dirname(file), { recursive: true });
  for (let first = true; ; first = false) {
    try { writeFileSync(file, `${process.pid}\n`, { flag: "wx" }); return () => unlinkSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!first || !abandoned(file)) throw new UpdateRefusal(`An Octave update is already in progress. If it was interrupted, remove ${file} after checking that it has stopped.`);
    }
  }
}

/** Ctrl+C, terminal fermé ou coupure : le processus nommé n'existe plus, son verrou est retiré. */
function abandoned(file: string): boolean {
  const aside = `${file}.${process.pid}`, owner = (path: string) => { try { return Number(readFileSync(path, "utf8")); } catch { return NaN; } }, pid = owner(file);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false; }
  try { renameSync(file, aside); } catch { return false; }
  // Une autre reprise a pu passer entre la lecture et le renommage : son verrou lui est rendu.
  if (owner(aside) !== pid) { renameSync(aside, file); return false; }
  unlinkSync(aside);
  return true;
}

function revision(home: string): string | undefined {
  const bundle = bundleOf(home);
  if (bundle) return bundle.commit;
  if (!existsSync(join(home, ".git"))) return undefined;
  const head = spawnSync(gitExecutable(), ["-C", home, "rev-parse", "--verify", "HEAD"], { cwd: home, encoding: "utf8" }).stdout?.trim();
  return head && commitId.test(head) ? head : undefined;
}

/** Seule une préparation réussie fait foi, même si Git a avancé avant un échec de npm ci. */
export function recordInstallation(home: string): void {
  const head = revision(home);
  if (!head) return;
  mkdirSync(dirname(join(home, STAMP)), { recursive: true });
  writeFileSync(join(home, STAMP), JSON.stringify({ commit: head, version: packageVersion(home) }));
}

export function installationVersion(home: string) {
  const head = revision(home);
  let installed: string | undefined, version = packageVersion(home);
  try {
    const stamp = JSON.parse(readFileSync(join(home, STAMP), "utf8"));
    if (typeof stamp?.version === "string" && typeof stamp.commit === "string" && commitId.test(stamp.commit)) {
      installed = stamp.commit;
      version = stamp.version;
    }
  } catch { /* Installation antérieure au tampon ou copie de développement. */ }
  const dirty = !!head && !bundleOf(home) && spawnSync(gitExecutable(), ["-C", home, "status", "--porcelain", "--untracked-files=no"], { cwd: home, encoding: "utf8" }).stdout !== "";
  return { version, installed, head, dirty, ...(bundleOf(home) ? { release: true } : {}) };
}

/** Le bureau ne suit ni une branche de test ni le dépôt d'un autre projet. */
export function checkDesktopUpdate(options: UpdateOptions): UpdatePlan {
  requireUserOwnership(options.home);
  const bundle = bundleOf(options.home);
  if (bundle) return { before: bundle.commit, target: inScratch(options, folder => published(options, ["latest", folder]).commit!) };
  const { before, target } = inspectUpdate(options, true);
  return { before, target };
}

function inspectUpdate(options: UpdateOptions, desktop: boolean) {
  const { home, say } = options, where = shellQuote(home);
  const environment = options.environment ?? process.env;
  const git = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync(gitExecutable(), ["-C", home, ...args], { cwd: home, encoding: "utf8", env: environment, stdio: ["ignore", "pipe", "pipe"] });
  const out = (...args: string[]) => {
    const result = git(...args);
    if (result.error || result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
    return result.stdout.trim();
  };

  if (desktop && !existsSync(join(home, ".git"))) throw new UpdateRefusal("Updates require a Git checkout of Octave.");
  // Remplacement coupé en route, ou dossier copié sans son dépôt : jamais le Git d'un dossier parent.
  if (!existsSync(join(home, ".git"))) throw new UpdateRefusal(downloaded(home) ? `${home} is incomplete. To repair it, ${installAgain(home)}: it keeps your settings and keys.`
    : `${home} was copied without its Git repository, so it cannot be updated. Clone Octave again, or use its installer.`);
  const branch = git("symbolic-ref", "--short", "-q", "HEAD");
  if (branch.error) throw new Error("Git not found. Install Git and rerun octave update.");
  if (branch.status !== 0) throw new UpdateRefusal(`octave update requires main. ${home} has a detached HEAD. Run git -C ${where} switch main and rerun octave update.`);
  const name = branch.stdout.trim();
  if (name !== "main") throw new UpdateRefusal(`octave update requires main. ${home} is on branch "${name}". Run git -C ${where} switch main and rerun octave update.`);

  const changed = out("status", "--porcelain", "--untracked-files=no");
  if (changed) {
    const lines = changed.split("\n"), shown = lines.slice(0, 10).map(line => `  ${line}`);
    if (lines.length > shown.length) shown.push(`  … and ${lines.length - shown.length} more`);
    throw new UpdateRefusal(`Modified tracked files in ${home}:\n${shown.join("\n")}\nCommit (git commit) or stash (git stash) your changes, then rerun octave update.`);
  }

  const upstream = git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}");
  if (upstream.status !== 0) throw new UpdateRefusal(`The main branch in ${home} has no upstream. Run git -C ${where} branch --set-upstream-to=origin/main main and rerun octave update.`);
  const remote = upstream.stdout.trim();
  if (desktop) {
    const url = git("remote", "get-url", "origin").stdout?.trim() ?? "";
    if (remote !== "origin/main" || !/^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)DabiK\/octave(\.git)?\/?$/i.test(url))
      throw new UpdateRefusal("Updates require origin/main from github.com/DabiK/octave. Check the Octave installation's Git remote.");
  }
  if (!options.plan) {
    say(`Fetching ${remote}…`);
    const fetched = git("fetch", "--quiet", ...(desktop ? ["--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main"] : []));
    if (fetched.status !== 0) throw new UpdateRefusal(desktop ? "Could not fetch main from GitHub. Check your connection and Git access."
      : `Could not fetch ${remote}: ${fetched.stderr.trim() || "unknown error"}. Check your connection and rerun octave update.`);
  }
  const before = out("rev-parse", "HEAD"), target = options.plan?.target ?? out("rev-parse", "@{upstream}");
  if (options.plan && (options.plan.before !== before || !commitId.test(target)))
    throw new UpdateRefusal("The Octave checkout changed. Check for updates again.");
  const ancestor = (a: string, b: string) => git("merge-base", "--is-ancestor", a, b).status === 0;
  if (desktop && before !== target && !ancestor(before, target))
    throw new UpdateRefusal("Local main cannot fast-forward to GitHub main. Reconcile your changes first.");
  return { before, target, remote, git, out, ancestor };
}

export function updateOctave(options: UpdateOptions): void {
  // Le bureau tient déjà le verrou dans le processus qui attend le redémarrage.
  if (options.plan) requireUserOwnership(options.home);
  const unlock = options.plan ? undefined : lockUpdate(options.home);
  try { if (bundleOf(options.home)) applyRelease(options); else applyUpdate(options); } finally { unlock?.(); }
}

/** À côté de app, donc sur le même disque : la mise en place n'est qu'une suite de renommages. */
function inScratch<T>({ home }: UpdateOptions, work: (folder: string) => T): T {
  discardStages(dirname(home));
  const folder = mkdtempSync(join(dirname(home), ".stage-"));
  try { return work(folder); } finally { rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); }
}

/** bin/release-download.ts répond une ligne : la version publiée, le dossier extrait, ou une phrase qui dit ce qui a échoué. */
function published({ home, node = process.execPath, environment = process.env }: UpdateOptions, args: string[]): { version?: string; commit?: string; stage?: string } {
  const result = spawnSync(node, [join(home, "bin/release-download.ts"), ...args], { cwd: home, env: environment, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  try {
    const reply = JSON.parse(result.stdout);
    if (typeof reply.error !== "string") return reply;
    throw new UpdateRefusal(reply.error);
  } catch (error) { throw error instanceof UpdateRefusal ? error : new UpdateRefusal("Could not check the Octave releases. Try again."); }
}

function applyRelease(options: UpdateOptions): void {
  const { home, say, environment = process.env, plan, skip = [] } = options, before = bundleOf(home)!.commit;
  if (plan && (plan.before !== before || !commitId.test(plan.target))) throw new UpdateRefusal("This Octave installation changed. Check for updates again.");
  const steps = { ...defaultSteps(home, options.node ?? process.execPath, environment), ...options.steps };
  const prepared = inScratch(options, folder => {
    const target = plan?.target ?? published(options, ["latest", folder]).commit!;
    if (target === before) { say(`Already up to date (${short(before)}).`); const code = steps.prepare(skip); steps.service(); return code; }
    if (!plan?.stage) say("Downloading the new version of Octave…");
    const stage = plan?.stage ?? published(options, ["fetch", target, folder]).stage!, fresh = bundleOf(join(stage, "app"));
    if (fresh?.commit !== target) throw new UpdateRefusal("The downloaded version is incomplete. Nothing was installed. Try again.");
    // La nouvelle version s'installe elle-même, avec son Node, et prévient le service.
    const result = spawnSync(placeRuntime(stage, home, fresh), [join(stage, "app/bin/install-release.ts"), "--update", "--root", dirname(home), "--stage", stage, ...skip], { cwd: dirname(home), env: environment, stdio: "inherit", windowsHide: true });
    if (result.status === REFUSED) throw new UpdateRefusal("The new version was not installed.");
    if (result.status !== 0 && result.status !== INCOMPLETE) throw new Error(`The new version could not be installed${result.error ? ` (${result.error.message})` : ""}. To repair it, ${installAgain(home)}: it keeps your settings and keys.`);
    return result.status;
  });
  const after = bundleOf(home)?.commit, done = after === before || !after ? "Octave is up to date" : `Octave is up to date: ${short(before)} → ${short(after)}`;
  if (prepared !== 0) throw new UpdateIncomplete(`${done}. The report shows a missing component. Follow the instructions above, then run octave doctor.`);
  say(`${done}.`);
}

function applyUpdate(options: UpdateOptions): void {
  const { home, say } = options, where = shellQuote(home);
  const { before, target, remote, git, out, ancestor } = inspectUpdate(options, !!options.plan);
  const steps = { ...defaultSteps(home, options.node ?? process.execPath, options.environment ?? process.env), ...options.steps };
  if (before === target) say(`Already up to date (${short(before)}).`);
  else if (ancestor(before, target)) {
    // Équivaut à git pull --ff-only, sans second échange réseau : la branche amont vient d'être récupérée.
    // --no-overwrite-ignore : un fichier ignoré (.env.local et ses clés) bloque l'avance rapide au lieu d'être remplacé.
    const merged = git("merge", "--ff-only", "--no-overwrite-ignore", "--quiet", target);
    if (merged.status !== 0) throw new UpdateRefusal(`Git refused to fast-forward:\n${merged.stderr.trim()}\nIf an untracked or ignored file is blocking the update, move it and rerun octave update.`);
    say(`Fast-forwarded main: ${short(before)} → ${short(target)}.`);
  } else if (ancestor(target, before)) say(`main is ahead of ${remote}. Nothing to pull.`);
  else {
    const [ahead, behind] = out("rev-list", "--left-right", "--count", "HEAD...@{upstream}").split(/\s+/);
    throw new UpdateRefusal(`main has diverged from ${remote} (${ahead} ahead, ${behind} behind). A fast-forward is impossible. Reconcile the branches, e.g. with git -C ${where} pull --rebase, then rerun octave update.`);
  }
  const after = out("rev-parse", "HEAD");

  say("Installing dependencies (npm ci)…");
  steps.dependencies();
  const done = before === after ? "Octave is up to date" : `Octave is up to date: ${short(before)} → ${short(after)}`;
  const prepared = steps.prepare(options.skip ?? []);
  steps.service();
  if (prepared !== 0) throw new UpdateIncomplete(`${done}. The report shows a missing component. Follow the instructions above, then run octave doctor.`);
  say(`${done}.`);
}
