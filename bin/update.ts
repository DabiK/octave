// `octave update` : avance rapide de main sur sa branche amont, puis dépendances, Python si besoin, et page.
// Les refus sont décidés par les codes de sortie de git, jamais par ses messages. Les fichiers non suivis ne sont jamais touchés :
// git refuse lui-même une avance rapide qui en écraserait un.
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

/** Refus expliqué : rien n'a été modifié, le message dit quoi faire. */
export class UpdateRefusal extends Error {}

/** Étapes lourdes, remplaçables dans les tests. Elles tournent après l'avance rapide, en processus séparés : elles lisent les fichiers à jour. */
export interface UpdateSteps {
  dependencies(): void;
  /** Le `.venv` d'Octave répond-il (Python et dill) ? */
  pythonReady(): boolean;
  python(): void;
  page(): void;
}

export interface UpdateOptions {
  home: string;
  say: (line: string) => void;
  node?: string;
  environment?: NodeJS.ProcessEnv;
  steps?: Partial<UpdateSteps>;
}

const short = (commit: string) => commit.slice(0, 7);

/** Environnement des étapes : le dossier de ce Node d'abord, pour que npm et ses scripts trouvent le même Node (nvm hors du PATH). */
export function withNode(node: string, environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...environment, PATH: [dirname(node), environment.PATH].filter(Boolean).join(delimiter) };
}

function run(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, failure: string): void {
  const result = spawnSync(command, args, { ...options, stdio: "inherit" });
  if (result.error || result.status !== 0) throw new Error(`${failure} (${result.error?.message ?? `code ${result.status ?? result.signal}`}).`);
}

export function defaultSteps(home: string, node: string, environment: NodeJS.ProcessEnv): UpdateSteps {
  const env = withNode(node, environment);
  const npm = existsSync(join(dirname(node), "npm")) ? join(dirname(node), "npm") : "npm";
  return {
    dependencies: () => run(npm, ["ci", "--no-audit", "--no-fund"], { cwd: home, env }, "npm ci a échoué"),
    pythonReady: () => spawnSync(join(home, ".venv/bin/python"), ["-c", "import dill"], { stdio: "ignore" }).status === 0,
    python: () => run(node, [join(home, "scripts/setup-python.ts")], { cwd: home, env }, "La préparation de Python a échoué"),
    // bin/page.ts est relu sur disque : c'est la version tout juste récupérée qui construit la page.
    page: () => run(node, [join(home, "bin/page.ts")], { cwd: home, env }, "La construction de la page a échoué"),
  };
}

export function updateOctave(options: UpdateOptions): void {
  const { home, say } = options;
  const environment = options.environment ?? process.env, node = options.node ?? process.execPath;
  const steps = { ...defaultSteps(home, node, environment), ...options.steps };
  const git = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync("git", ["-C", home, ...args], { encoding: "utf8", env: environment, stdio: ["ignore", "pipe", "pipe"] });
  const out = (...args: string[]) => {
    const result = git(...args);
    if (result.error || result.status !== 0) throw new Error(`git ${args.join(" ")} a échoué : ${(result.stderr || result.error?.message || "").trim()}`);
    return result.stdout.trim();
  };

  const branch = git("symbolic-ref", "--short", "-q", "HEAD");
  if (branch.error) throw new Error("git introuvable : installez Git, puis relancez octave update.");
  if (branch.status !== 0) throw new UpdateRefusal(`octave update met à jour la branche main, mais ${home} n’est sur aucune branche (HEAD détachée). Revenez-y par git -C ${JSON.stringify(home)} switch main, puis relancez octave update.`);
  const name = branch.stdout.trim();
  if (name !== "main") throw new UpdateRefusal(`octave update met à jour la branche main, mais ${home} est sur « ${name} ». Revenez-y par git -C ${JSON.stringify(home)} switch main, puis relancez octave update.`);

  const changed = out("status", "--porcelain", "--untracked-files=no");
  if (changed) {
    const lines = changed.split("\n"), shown = lines.slice(0, 10).map(line => `  ${line}`);
    if (lines.length > shown.length) shown.push(`  … et ${lines.length - shown.length} autres`);
    throw new UpdateRefusal(`Fichiers suivis modifiés dans ${home} :\n${shown.join("\n")}\nValidez-les (git commit) ou mettez-les de côté (git stash), puis relancez octave update.`);
  }

  const upstream = git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}");
  if (upstream.status !== 0) throw new UpdateRefusal(`La branche main de ${home} ne suit aucune branche distante. Indiquez-la par git -C ${JSON.stringify(home)} branch --set-upstream-to=origin/main main, puis relancez octave update.`);
  const remote = upstream.stdout.trim();
  say(`Récupération de ${remote}…`);
  const fetched = git("fetch", "--quiet");
  if (fetched.status !== 0) throw new UpdateRefusal(`Récupération de ${remote} impossible : ${fetched.stderr.trim() || "erreur inconnue"}. Vérifiez le réseau, puis relancez octave update.`);

  const before = out("rev-parse", "HEAD"), target = out("rev-parse", "@{upstream}");
  const ancestor = (a: string, b: string) => git("merge-base", "--is-ancestor", a, b).status === 0;
  if (before === target) say(`Déjà à jour (${short(before)}).`);
  else if (ancestor(before, target)) {
    // Équivaut à git pull --ff-only, sans second échange réseau : la branche amont vient d'être récupérée.
    const merged = git("merge", "--ff-only", "--quiet", "@{upstream}");
    if (merged.status !== 0) throw new UpdateRefusal(`Git a refusé l’avance rapide :\n${merged.stderr.trim()}\nSi un fichier non suivi est en cause, déplacez-le vous-même, puis relancez octave update.`);
    say(`main avancée : ${short(before)} → ${short(target)}.`);
  } else if (ancestor(target, before)) say(`main a des commits locaux absents de ${remote} : rien à récupérer.`);
  else {
    const [ahead, behind] = out("rev-list", "--left-right", "--count", `HEAD...@{upstream}`).split(/\s+/);
    throw new UpdateRefusal(`main a divergé de ${remote} (${ahead} commit(s) local(aux), ${behind} distant(s)) : l’avance rapide est impossible. Intégrez-les vous-même, par exemple git -C ${JSON.stringify(home)} pull --rebase, puis relancez octave update.`);
  }
  const after = out("rev-parse", "HEAD");

  say("Dépendances (npm ci)…");
  steps.dependencies();
  // setup:python recrée le .venv : seulement s'il manque, ne répond plus, ou si sa recette a changé.
  const recipe = before !== after && out("diff", "--name-only", before, after, "--", "scripts/setup-python.ts") !== "";
  if (recipe || !steps.pythonReady()) {
    say("Python (npm run setup:python)…");
    steps.python();
  }
  steps.page();
  say(before === after ? "Octave est à jour." : `Octave est à jour : ${short(before)} → ${short(after)}.`);
}
