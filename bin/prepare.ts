// Préparation d'Octave après `npm ci`, lancée par scripts/install.sh et `octave update` : moteur de VM, Python du projet,
// fenêtre de bureau, Gondolin et Chromium seulement s'ils manquent, la page toujours, puis un bilan. `octave doctor` lance ce script avec
// --bilan : le bilan seul, sans rien installer. Code de sortie 1 si un élément exigé manque.
// Lancé en processus séparé après une mise à jour : c'est le code tout juste récupéré qui décide quoi préparer.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dependenciesReady, packagedApp } from "../desktop/state.mjs";
import type { PackagedState } from "../desktop/state.mjs";
import { pageState } from "./page.ts";
import type { PageState } from "./page.ts";
import { PYTHON_STAMP, findInPath, pythonRecipe, shellQuote, withNode } from "./update.ts";
// Type seulement : le module importe des paquets de node_modules, chargé plus bas une fois les dépendances vérifiées.
import type { SandboxCheck } from "../src/infra/gondolin-setup.ts";

/** Moteur de VM de Gondolin sur Mac Apple Silicon : dépendance facultative de Gondolin, que npm peut sauter sans erreur. */
export const RUNNER = "@earendil-works/gondolin-krun-runner-darwin-arm64";

/** Options qui laissent de côté un élément : il n'est ni préparé ni exigé par le bilan. */
export const SKIP_OPTIONS = ["--sans-gondolin", "--sans-chromium", "--sans-bureau"] as const;

/** « --sans-gondolin, --sans-chromium et --sans-bureau » : les options de saut, pour un message. */
export const SKIP_LIST = `${SKIP_OPTIONS.slice(0, -1).join(", ")} et ${SKIP_OPTIONS.at(-1)}`;

export interface Wanted { gondolin: boolean; chromium: boolean; desktop: boolean }

export function wantedFrom(args: readonly string[]): Wanted {
  return { gondolin: !args.includes("--sans-gondolin"), chromium: !args.includes("--sans-chromium"), desktop: !args.includes("--sans-bureau") };
}

/** Options de saut de la dernière installation (`--retenir`) : `octave update` et `octave doctor` les suivent. */
export const CHOICES = ".harness-state/octave-install.json";

export function rememberedSkip(home: string): string[] {
  try {
    const skip: unknown = JSON.parse(readFileSync(join(home, CHOICES), "utf8")).skip;
    return Array.isArray(skip) ? skip.filter(option => (SKIP_OPTIONS as readonly unknown[]).includes(option)) : [];
  } catch { return []; }
}

export function rememberSkip(home: string, skip: readonly string[]): void {
  mkdirSync(dirname(join(home, CHOICES)), { recursive: true });
  writeFileSync(join(home, CHOICES), `${JSON.stringify({ skip })}\n`);
}

/** Ce que le bilan observe ; remplaçable dans les tests. `sandbox` donne les lignes de Réglages → Sandbox. */
export interface Probe {
  platform: string;
  arch: string;
  sandbox(): Promise<SandboxCheck[]>;
  page(): PageState;
  chromium(): boolean;
  /** Fenêtre de bureau : dépendances de desktop/ avec le binaire d'Electron, et app « Octave » empaquetée (macOS). */
  desktop(): { dependencies: boolean; packaged: PackagedState };
}

/** Étapes qui installent ; remplaçables dans les tests. Chacune lève une erreur qui dit ce qui a échoué. */
export interface PrepareSteps {
  reinstallRunner(): void;
  /** Le `.venv` d'Octave répond-il (Python et dill) ? */
  pythonReady(): boolean;
  python(): void;
  page(): void;
  gondolin(): void;
  browser(): void;
  /** `npm --prefix desktop ci`, puis le binaire d'Electron. */
  desktop(): void;
  /** L'app « Octave » de macOS, avec son nom et son icône (`npm --prefix desktop run package`). */
  packageApp(): void;
}

export type LineState = "ready" | "missing" | "skipped" | "warning";
export interface ReadinessLine { label: string; state: LineState; action?: string }

const GONDOLIN_IDS = new Set(["guest", "image", "vmm"]);

/** QEMU à installer soi-même : Homebrew sur macOS (Mac Intel), sinon le paquet de l'architecture sous Debian et Ubuntu, puis Fedora. */
function qemuCommand(platform: string, arch: string): string {
  if (platform === "darwin") return "brew install qemu";
  return arch === "arm64"
    ? "sudo apt install qemu-system-arm (Debian, Ubuntu) ou sudo dnf install qemu-system-aarch64 (Fedora)"
    : "sudo apt install qemu-system-x86 (Debian, Ubuntu) ou sudo dnf install qemu-system-x86 (Fedora)";
}

/**
 * Bilan : les lignes de Réglages → Sandbox (`status()`), puis la page, la fenêtre de bureau et Chromium. Chaque élément absent dit quoi faire,
 * depuis un terminal. Sur une plateforme que Gondolin ne prend pas en charge, la seule ligne Gondolin est un avertissement.
 * `built` : la page vient d'être reconstruite ; encore périmée, c'est que sa construction a échoué.
 */
export async function readiness(home: string, wanted: Wanted, probe: Probe, built = false): Promise<ReadinessLine[]> {
  const where = shellQuote(home), checks = await probe.sandbox();
  const supported = checks.find(check => check.id === "platform")?.ok ?? false;
  const krun = probe.platform === "darwin" && probe.arch === "arm64";
  let runner: string = RUNNER;
  try { runner = `${RUNNER}@${runnerVersion(home)}`; } catch { /* Gondolin absent de node_modules : la version suivra le verrou. */ }
  const actions: Record<string, string> = {
    platform: "Gondolin demande macOS ou Linux sur ARM64 ou x86-64 : les sous-agents ne pourront pas tourner en micro-VM sur cette machine",
    project: `lancez cd ${where} && npm run setup:python`,
    guest: `lancez cd ${where} && npm run setup:gondolin`,
    image: `lancez cd ${where} && npm run setup:gondolin`,
    // La commande que la préparation a tentée, pour la relancer et voir pourquoi elle échoue.
    vmm: krun ? `lancez cd ${where} && npm install --no-save --include=optional ${runner}`
      : `installez QEMU vous-même : ${qemuCommand(probe.platform, probe.arch)}`,
    uv: "installez uv (https://docs.astral.sh/uv/) et ajoutez son dossier au PATH",
  };
  const lines: ReadinessLine[] = [];
  for (const check of checks) {
    const gondolin = GONDOLIN_IDS.has(check.id);
    if (gondolin && !supported) continue;
    const action = actions[check.id] ?? check.detail;
    if (check.ok) lines.push({ label: check.label, state: "ready" });
    else if (check.id === "platform") lines.push({ label: check.label, state: "warning", action });
    else if (gondolin && !wanted.gondolin) lines.push({ label: check.label, state: "skipped", action: "--sans-gondolin" });
    else lines.push({ label: check.label, state: "missing", action });
  }
  // Une page périmée (sources changées depuis sa construction, après un changement de branche) n'empêche rien :
  // octave --gui la reconstruit au lancement.
  const page = "Page de l'interface web", state = probe.page();
  lines.push(state === "current" ? { label: page, state: "ready" }
    : state === "stale" && built ? { label: page, state: "missing", action: `sa construction vient d'échouer : octave --gui la refait et montre l'erreur ; relancez ensuite ${where}/scripts/install.sh` }
    : state === "stale" ? { label: page, state: "warning", action: "périmée depuis sa construction ; octave --gui la reconstruit au lancement" }
    : { label: page, state: "missing", action: `octave --gui la construit au lancement, ou relancez ${where}/scripts/install.sh` });
  // La fenêtre de bureau : sans elle, octave --gui ouvre le navigateur. L'app « Octave » attend ses dépendances : une
  // seule ligne à corriger quand elles manquent.
  const window = "Fenêtre de bureau (Electron)", app = "App Octave (nom et icône dans le Dock)", desktop = probe.desktop();
  if (!wanted.desktop) lines.push({ label: window, state: "skipped", action: "--sans-bureau" });
  else if (!desktop.dependencies) lines.push({ label: window, state: "missing",
    action: `lancez cd ${where} && npm --prefix desktop ci --include=dev && node desktop/node_modules/electron/install.js, ou relancez ${where}/scripts/install.sh` });
  else {
    lines.push({ label: window, state: "ready" });
    const repack = `lancez cd ${where} && npm --prefix desktop run package`;
    if (desktop.packaged === "current") lines.push({ label: app, state: "ready" });
    else if (desktop.packaged !== "unsupported") lines.push(built ? { label: app, state: "missing", action: `son empaquetage vient d'échouer : ${repack}` }
      : { label: app, state: "warning",
        action: `${desktop.packaged === "stale" ? "périmée" : "absente"} : la fenêtre s'ouvre avec Electron de développement, nommé « Electron » dans le Dock ; ${repack}` });
  }
  const chromium = "Chromium (vérifications web, navigateur des agents)";
  if (probe.chromium()) lines.push({ label: chromium, state: "ready" });
  else if (!wanted.chromium) lines.push({ label: chromium, state: "skipped", action: "--sans-chromium" });
  else lines.push({ label: chromium, state: "missing", action: `lancez cd ${where} && npm run setup:browser` });
  return lines;
}

const WORDS: Record<LineState, string> = { ready: "Prêt", missing: "Manquant", skipped: "Sauté", warning: "Attention" };

export function readinessFailed(lines: readonly ReadinessLine[]): boolean {
  return lines.some(line => line.state === "missing");
}

export function formatReadiness(lines: readonly ReadinessLine[]): string {
  // Colonne fixe : d'un bilan à l'autre, les libellés restent alignés.
  const width = Math.max(...Object.values(WORDS).map(word => word.length));
  const body = lines.map(line => `  ${WORDS[line.state].padEnd(width)}  ${line.label}${line.action ? ` : ${line.action}` : ""}`);
  const missing = lines.filter(line => line.state === "missing").length;
  const end = missing > 0 ? `Il manque ${missing} élément${missing > 1 ? "s" : ""} : suivez les indications ci-dessus, puis vérifiez avec octave doctor.`
    : lines.every(line => line.state === "ready") ? "Tout est prêt." : "Tout ce qui est exigé est prêt.";
  return ["Bilan d'Octave :", ...body, end].join("\n");
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Prépare ce qui manque et reconstruit la page, dans l'ordre où chaque étape en a besoin, puis rend le bilan. Une étape
 * qui échoue est signalée et n'arrête pas les suivantes : le bilan dit ensuite tout ce qui manque.
 */
export async function prepareOctave(home: string, wanted: Wanted, steps: PrepareSteps, probe: Probe, say: (line: string) => void): Promise<ReadinessLine[]> {
  const attempt = (name: string, step: () => void) => {
    try { step(); } catch (error) { say(`Échec : ${name} : ${message(error)}`); }
  };
  const ready = async (id: string) => (await probe.sandbox()).find(check => check.id === id)?.ok ?? false;
  const supported = await ready("platform");

  // npm peut sauter une dépendance facultative sans erreur : le moteur de VM est réinstallé, puis vérifié de nouveau.
  if (wanted.gondolin && probe.platform === "darwin" && probe.arch === "arm64" && !await ready("vmm")) {
    say(`Moteur de VM absent : réinstallation de ${RUNNER}…`);
    attempt("Moteur de VM", () => steps.reinstallRunner());
    if (!await ready("vmm")) say(`Le moteur de VM manque toujours après la réinstallation de ${RUNNER}.`);
  }

  // setup:python recrée le .venv : seulement s'il ne répond plus, ou si la recette n'est plus celle de son tampon.
  let stamp = "";
  try { stamp = readFileSync(join(home, PYTHON_STAMP), "utf8").trim(); } catch { /* .venv d'avant le tampon, ou absent. */ }
  if (!steps.pythonReady() || stamp !== pythonRecipe(home)) {
    say("Python (npm run setup:python)…");
    attempt("Python", () => steps.python());
  }

  attempt("Page", () => steps.page());

  // La fenêtre de bureau, après la page qu'elle sert : ses dépendances et le binaire d'Electron, puis l'app « Octave »
  // quand desktop/ a changé depuis son empaquetage. Rien n'est refait de ce qui est prêt.
  if (wanted.desktop) {
    if (!probe.desktop().dependencies) {
      say("Fenêtre de bureau (npm --prefix desktop ci, binaire d'Electron)…");
      attempt("Fenêtre de bureau", () => steps.desktop());
    }
    const desktop = probe.desktop();
    if (desktop.dependencies && (desktop.packaged === "absent" || desktop.packaged === "stale")) {
      say("App Octave (npm --prefix desktop run package)…");
      attempt("App Octave", () => steps.packageApp());
    }
  }

  // Python Linux invité et image Alpine : rien n'est refait quand Réglages → Sandbox les dit prêts.
  if (wanted.gondolin && supported) {
    const checks = await probe.sandbox();
    if (checks.some(check => (check.id === "guest" || check.id === "image") && !check.ok)) {
      say("Gondolin (npm run setup:gondolin)…");
      attempt("Gondolin", () => steps.gondolin());
    }
  }

  // Le Chromium attendu par la version installée de Playwright : une nouvelle révision est un dossier encore absent.
  if (wanted.chromium && !probe.chromium()) {
    say("Chromium (npm run setup:browser)…");
    attempt("Chromium", () => steps.browser());
  }
  return readiness(home, wanted, probe, true);
}

function run(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, failure: string): void {
  const result = spawnSync(command, args, { ...options, stdio: "inherit" });
  if (result.error || result.status !== 0) throw new Error(`${failure} (${result.error?.message ?? `code ${result.status ?? result.signal}`}).`);
}

/** Version du moteur de VM que Gondolin attend : dans son manifeste installé, sinon dans le verrou npm. */
export function runnerVersion(home: string): string {
  const read = (file: string): unknown => { try { return JSON.parse(readFileSync(join(home, file), "utf8")); } catch { return undefined; } };
  const gondolin = read("node_modules/@earendil-works/gondolin/package.json") as { optionalDependencies?: Record<string, unknown> } | undefined;
  const lock = read("package-lock.json") as { packages?: Record<string, { version?: unknown }> } | undefined;
  const version = gondolin?.optionalDependencies?.[RUNNER] ?? lock?.packages?.[`node_modules/${RUNNER}`]?.version;
  if (typeof version !== "string") throw new Error(`version de ${RUNNER} introuvable : relancez npm ci`);
  return version;
}

/** Le Chromium que Playwright attend est-il installé, dans le dossier où `npm run setup:browser` le met ? */
export function chromiumReady(home: string, node: string, environment: NodeJS.ProcessEnv): boolean {
  const browsers = join(home, ".harness-state/browsers"), module = join(home, "node_modules/playwright/index.mjs");
  if (!existsSync(module)) return false;
  // Node séparé : Playwright lit PLAYWRIGHT_BROWSERS_PATH une fois, à son chargement.
  const script = `const { chromium } = await import(${JSON.stringify(pathToFileURL(module).href)}); process.stdout.write(chromium.executablePath());`;
  const result = spawnSync(node, ["--input-type=module", "-e", script], { cwd: home, encoding: "utf8",
    env: { ...environment, PLAYWRIGHT_BROWSERS_PATH: browsers }, stdio: ["ignore", "pipe", "ignore"] });
  const executable = result.status === 0 ? result.stdout.trim() : "";
  const inside = relative(browsers, executable);
  if (!executable || !isAbsolute(executable) || inside.startsWith("..") || isAbsolute(inside)) return false;
  // Un téléchargement interrompu laisse un dossier sans ce marqueur, que Playwright refait.
  return existsSync(executable) && existsSync(join(browsers, inside.split(sep)[0]!, "INSTALLATION_COMPLETE"));
}

export function defaultPrepareSteps(home: string, node: string, environment: NodeJS.ProcessEnv): PrepareSteps {
  const env = withNode(node, environment);
  const npm = existsSync(join(dirname(node), "npm")) ? join(dirname(node), "npm") : "npm";
  const options = { cwd: home, env };
  return {
    reinstallRunner: () => {
      // --no-save : ni package.json ni le verrou. S'ils changent quand même, ils sont remis tels quels : un fichier suivi
      // modifié ferait refuser chaque octave update suivant.
      const kept = ["package.json", "package-lock.json"].map(file => ({ file, content: readFileSync(join(home, file)) }));
      try {
        run(npm, ["install", "--no-save", "--include=optional", "--no-audit", "--no-fund", `${RUNNER}@${runnerVersion(home)}`], options,
          `npm install ${RUNNER} a échoué`);
      } finally {
        for (const { file, content } of kept) if (!readFileSync(join(home, file)).equals(content)) writeFileSync(join(home, file), content);
      }
    },
    // -I : ni le dossier courant ni PYTHON* ne décident de quel dill est importé.
    pythonReady: () => spawnSync(join(home, ".venv/bin/python"), ["-I", "-c", "import dill"], { cwd: home, stdio: "ignore" }).status === 0,
    python: () => {
      // setup:python passe par uv : son absence se dit ici plutôt que par un « spawnSync uv ENOENT ».
      if (!findInPath("uv", env.PATH)) throw new Error("uv introuvable dans le PATH : installez-le (https://docs.astral.sh/uv/) ou ajoutez son dossier au PATH, puis relancez");
      run(node, [join(home, "scripts/setup-python.ts")], options, "La préparation de Python a échoué");
    },
    page: () => run(node, [join(home, "bin/page.ts"), "--force"], options, "La construction de la page a échoué"),
    gondolin: () => run(npm, ["run", "--silent", "setup:gondolin"], options, "npm run setup:gondolin a échoué"),
    browser: () => run(npm, ["run", "--silent", "setup:browser"], options, "npm run setup:browser a échoué"),
    desktop: () => {
      // --include=dev : Electron est une dépendance de développement, qu'un NODE_ENV=production écarterait.
      run(npm, ["--prefix", "desktop", "ci", "--no-audit", "--no-fund", "--include=dev"], options, "npm --prefix desktop ci a échoué");
      // npm ci pose le paquet electron sans son binaire, qu'il télécharge à son premier require : ici plutôt qu'au premier octave --gui.
      run(node, [join(home, "desktop/node_modules/electron/install.js")], options, "Le téléchargement d'Electron a échoué");
    },
    packageApp: () => run(node, [join(home, "desktop/package.mjs")], options, "L'empaquetage de l'app Octave a échoué"),
  };
}

export async function defaultProbe(home: string, node: string, environment: NodeJS.ProcessEnv): Promise<Probe> {
  const { createGondolinSetup } = await import("../src/infra/gondolin-setup.ts");
  const setup = createGondolinSetup();
  return { platform: process.platform, arch: process.arch, sandbox: () => setup.status(), page: () => pageState(home),
    chromium: () => chromiumReady(home, node, environment),
    desktop: () => ({ dependencies: dependenciesReady(join(home, "desktop")), packaged: packagedApp(join(home, "desktop")).state }) };
}

const usage = `Usage : node bin/prepare.ts [--bilan] [--retenir] [--sans-gondolin] [--sans-chromium] [--sans-bureau]
  --bilan          Afficher le bilan sans rien installer (octave doctor)
  --retenir        Retenir ces options de saut pour octave update et octave doctor (scripts/install.sh)
  --sans-gondolin  Ne pas préparer la micro-VM Gondolin (moteur de VM, Python Linux invité, image Alpine)
  --sans-chromium  Ne pas installer le Chromium de Playwright
  --sans-bureau    Ne pas installer la fenêtre de bureau (Electron, app Octave) : octave --gui ouvre le navigateur`;

/** Ce que le script lance et observe ; remplaçable dans les tests. */
export interface PrepareRun {
  /** Message à afficher quand les dépendances manquent, sinon undefined. */
  missing(): string | undefined;
  probe(): Promise<Probe>;
  steps(): PrepareSteps;
  say(line: string): void;
  error(line: string): void;
}

/**
 * Le script : options, puis préparation et bilan, ou bilan seul avec --bilan. Les options de saut retenues à l'installation
 * s'ajoutent à celles données ; --retenir les remplace par celles données. Rend le code de sortie.
 */
export async function runPrepare(args: readonly string[], home: string, run: PrepareRun): Promise<number> {
  const known: readonly string[] = ["--bilan", "--retenir", ...SKIP_OPTIONS];
  const unknown = args.find(arg => !known.includes(arg));
  if (unknown !== undefined) { run.error(`[erreur] option inconnue « ${unknown} ».\n${usage}`); return 2; }
  const missing = run.missing();
  if (missing) { run.error(missing); return 1; }
  const given = args.filter(arg => (SKIP_OPTIONS as readonly string[]).includes(arg)), remember = args.includes("--retenir");
  if (remember) rememberSkip(home, given);
  const kept = remember ? [] : rememberedSkip(home), skip = [...new Set([...kept, ...given])];
  if (kept.length > 0) run.say(`Options retenues à l'installation : ${kept.join(" ")}. Relancez ${shellQuote(home)}/scripts/install.sh sans elles pour les retirer.`);
  const wanted = wantedFrom(skip), probe = await run.probe();
  const lines = args.includes("--bilan") ? await readiness(home, wanted, probe) : await prepareOctave(home, wanted, run.steps(), probe, run.say);
  run.say(formatReadiness(lines));
  return readinessFailed(lines) ? 1 : 0;
}

// Chemins réels : Node résout les liens symboliques dans import.meta.url, pas dans argv.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  try {
    process.exitCode = await runPrepare(process.argv.slice(2), home, {
      // Après une installation --offline sans dépendances : le bilan ne peut pas charger Gondolin.
      missing: () => existsSync(join(home, "node_modules")) ? undefined
        : `Dépendances absentes (${join(home, "node_modules")}) : relancez ${shellQuote(home)}/scripts/install.sh.`,
      probe: () => defaultProbe(home, process.execPath, process.env),
      steps: () => defaultPrepareSteps(home, process.execPath, process.env),
      say: line => console.log(line),
      error: line => console.error(line),
    });
  } catch (error) {
    console.error(`[erreur] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
