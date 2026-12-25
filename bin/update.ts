// `octave update` : avance rapide de main sur sa branche amont, puis dépendances, et bin/prepare.ts (ce qui manque, puis bilan).
// Les refus sont décidés par les codes de sortie de git, jamais par ses messages. Les fichiers non suivis, ignorés compris
// (.env.local), ne sont jamais touchés : git refuse lui-même une avance rapide qui en écraserait un.
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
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
    try { accessSync(join(folder, name), constants.X_OK); return join(folder, name); } catch { /* Absent de ce dossier. */ }
  }
  return undefined;
}

/** Le npm livré avec ce Node, sinon celui du PATH. */
export function npmFor(node: string): string {
  const beside = join(dirname(node), "npm");
  return existsSync(beside) ? beside : "npm";
}

export function run(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, failure: string): void {
  const result = spawnSync(command, args, { ...options, stdio: "inherit" });
  if (result.error || result.status !== 0) throw new Error(`${failure} (${result.error?.message ?? `code ${result.status ?? result.signal}`}).`);
}

export function defaultSteps(home: string, node: string, environment: NodeJS.ProcessEnv): UpdateSteps {
  const env = withNode(node, environment), npm = npmFor(node);
  return {
    // --include=optional : un omit=optional d'un npmrc sauterait le moteur de VM de Gondolin.
    dependencies: () => run(npm, ["ci", "--no-audit", "--no-fund", "--include=optional"], { cwd: home, env }, "npm ci failed"),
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

export function updateOctave(options: UpdateOptions): void {
  const { home, say } = options, where = shellQuote(home);
  const environment = options.environment ?? process.env, node = options.node ?? process.execPath;
  const steps = { ...defaultSteps(home, node, environment), ...options.steps };
  const git = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync("git", ["-C", home, ...args], { encoding: "utf8", env: environment, stdio: ["ignore", "pipe", "pipe"] });
  const out = (...args: string[]) => {
    const result = git(...args);
    if (result.error || result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
    return result.stdout.trim();
  };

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
  say(`Fetching ${remote}…`);
  const fetched = git("fetch", "--quiet");
  if (fetched.status !== 0) throw new UpdateRefusal(`Could not fetch ${remote}: ${fetched.stderr.trim() || "unknown error"}. Check your connection and rerun octave update.`);

  const before = out("rev-parse", "HEAD"), target = out("rev-parse", "@{upstream}");
  const ancestor = (a: string, b: string) => git("merge-base", "--is-ancestor", a, b).status === 0;
  if (before === target) say(`Already up to date (${short(before)}).`);
  else if (ancestor(before, target)) {
    // Équivaut à git pull --ff-only, sans second échange réseau : la branche amont vient d'être récupérée.
    // --no-overwrite-ignore : un fichier ignoré (.env.local et ses clés) bloque l'avance rapide au lieu d'être remplacé.
    const merged = git("merge", "--ff-only", "--no-overwrite-ignore", "--quiet", "@{upstream}");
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
