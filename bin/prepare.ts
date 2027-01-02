// Préparation d'Octave après `npm ci`, lancée par scripts/install.sh et `octave update` : moteur de VM, Python du projet,
// fenêtre de bureau, Gondolin et Chromium seulement s'ils manquent, la page toujours, puis un bilan. `octave doctor` lance ce script avec
// --bilan : le bilan seul, sans rien installer. Code de sortie 1 si un élément exigé manque.
// Lancé en processus séparé après une mise à jour : c'est le code tout juste récupéré qui décide quoi préparer.
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dependenciesReady, packagedApp } from "../desktop/state.mjs";
import type { PackagedState } from "../desktop/state.mjs";
import { bundleOf, installAgain, sandboxOf } from "./bundle.ts";
import { pageState } from "./page.ts";
import { createsUserOwnedFiles, projectPython } from "../src/infra/platform.ts";
import { discoveryEnabled } from "../src/discovery-config.ts";
import type { PageState } from "./page.ts";
import { recordInstallation, PYTHON_STAMP, findInPath, npmFor, pythonRecipe, run, shellQuote, withNode } from "./update.ts";
// Type seulement : le module importe des paquets de node_modules, chargé plus bas une fois les dépendances vérifiées.
import type { SandboxCheck } from "../src/infra/gondolin-setup.ts";

/** Moteur de VM de Gondolin sur Mac Apple Silicon : dépendance facultative de Gondolin, que npm peut sauter sans erreur. */
export const RUNNER = "@earendil-works/gondolin-krun-runner-darwin-arm64";

/** Options qui laissent de côté un élément : il n'est ni préparé ni exigé par le bilan. */
export const SKIP_OPTIONS = ["--sans-gondolin", "--sans-chromium", "--sans-bureau"] as const;

// Keep the on-disk installation choices compatible with earlier launchers.
const aliases = new Map([
  ["--skip-gondolin", "--sans-gondolin"], ["--skip-chromium", "--sans-chromium"], ["--skip-desktop", "--sans-bureau"],
  ["--report", "--bilan"], ["--remember", "--retenir"],
]);
export const internalOption = (option: string) => aliases.get(option) ?? option;
const publicOption = (option: string) => [...aliases].find(([, value]) => value === option)?.[0] ?? option;
const installer = process.platform === "win32" ? "scripts/install.ps1" : "scripts/install.sh";
/** Une version téléchargée n'a rien à reconstruire sur place : son installateur la repose entière. */
/** Une machine qui a téléchargé Octave n'a pas forcément npm : octave update refait ce qui manque, même sans nouvelle version. */
const script = (home: string, name: string) => bundleOf(home) ? "run octave update" : `run cd ${shellQuote(home)} && npm run ${name}`;
const reinstall = (home: string) => bundleOf(home) ? installAgain(home) : `rerun ${shellQuote(home)}/${installer}`;
export const SKIP_LIST = "--skip-gondolin, --skip-chromium and --skip-desktop";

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
  userOwned?: boolean;
  sandbox(): Promise<SandboxCheck[]>;
  firstSandbox?: { profile: string; environment: NodeJS.ProcessEnv; test(): Promise<boolean> };
  page(): PageState;
  chromium(): boolean;
  /** Fenêtre de bureau : dépendances de desktop/ avec le binaire d'Electron, et app « Octave » empaquetée (macOS). */
  desktop(): { dependencies: boolean; packaged: PackagedState };
  /** Ce que la personne doit autoriser elle-même pour que la fenêtre s'ouvre. */
  blockedWindow?(): string | undefined;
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
    ? "sudo apt install qemu-system-arm (Debian, Ubuntu) or sudo dnf install qemu-system-aarch64 (Fedora)"
    : "sudo apt install qemu-system-x86 (Debian, Ubuntu) or sudo dnf install qemu-system-x86 (Fedora)";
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
    platform: "Gondolin requires macOS or Linux on ARM64 or x86-64. Subagents cannot run in a microVM on this machine",
    project: script(home, "setup:python"),
    guest: script(home, "setup:gondolin"),
    image: script(home, "setup:gondolin"),
    // La commande que la préparation a tentée, pour la relancer et voir pourquoi elle échoue.
    vmm: krun ? bundleOf(home) ? reinstall(home) : `run cd ${where} && npm install --no-save --include=optional ${runner}`
      : `install QEMU manually using ${qemuCommand(probe.platform, probe.arch)}`,
    uv: bundleOf(home) ? reinstall(home) : "install uv (https://docs.astral.sh/uv/) and add its directory to PATH",
  };
  const lines: ReadinessLine[] = [];
  if (probe.platform === "win32" && probe.userOwned === false) lines.push({ label: "Private file ownership", state: "missing",
    action: "open a non-administrator PowerShell window that creates files owned by your account" });
  for (const check of checks) {
    const gondolin = GONDOLIN_IDS.has(check.id);
    if (gondolin && !supported) continue;
    const action = actions[check.id] ?? check.detail;
    if (check.id === "platform" && probe.platform === "win32") lines.push({ label: "Gondolin VM", state: "skipped",
      action: "unavailable on Windows. Local subagents run with your account permissions, without isolation" });
    else if (check.ok) lines.push({ label: check.label, state: "ready" });
    else if (check.id === "platform") lines.push({ label: check.label, state: "warning", action });
    else if (gondolin && !wanted.gondolin) lines.push({ label: check.label, state: "skipped", action: "--skip-gondolin" });
    else lines.push({ label: check.label, state: "missing", action });
  }
  // Une page périmée (sources changées depuis sa construction, après un changement de branche) n'empêche rien :
  // octave --gui la reconstruit au lancement.
  const page = "Web interface", state = probe.page();
  lines.push(state === "current" ? { label: page, state: "ready" }
    : state === "stale" && built ? { label: page, state: "missing", action: `the build failed. Run octave --gui to rebuild and see the error, then ${reinstall(home)}` }
    : state === "stale" ? { label: page, state: "warning", action: "outdated. Running octave --gui will rebuild it on startup" }
    : { label: page, state: "missing", action: bundleOf(home) ? reinstall(home) : `run octave --gui to build on startup, or ${reinstall(home)}` });
  // La fenêtre de bureau : nécessaire à octave --gui. L'app « Octave » attend ses dépendances : une
  // seule ligne à corriger quand elles manquent.
  const window = "Desktop window (Electron)", app = probe.platform === "win32" ? "Octave app (Octave.exe)" : "Octave app (name and icon in the Dock)", desktop = probe.desktop();
  if (!wanted.desktop) lines.push({ label: window, state: "skipped", action: "--skip-desktop" });
  else if (!desktop.dependencies) lines.push({ label: window, state: "missing",
    action: bundleOf(home) ? reinstall(home) : `run cd ${where} && npm --prefix desktop ci --include=dev && node desktop/node_modules/electron/install.js, or ${reinstall(home)}` });
  else {
    lines.push({ label: window, state: "ready" });
    const repack = bundleOf(home) ? reinstall(home) : `run cd ${where} && npm --prefix desktop run package`;
    if (desktop.packaged === "current") lines.push({ label: app, state: "ready" });
    else if (desktop.packaged !== "unsupported") lines.push(built ? { label: app, state: "missing", action: `packaging failed. To retry, ${repack}` }
      : { label: app, state: "warning",
        action: `${desktop.packaged === "stale" ? "outdated" : "missing"}. The development build opens as “Electron” in the Dock. To package the app, ${repack}` });
  }
  const chromium = "Chromium (web tests and agent browser)";
  if (probe.chromium()) lines.push({ label: chromium, state: "ready" });
  else if (!wanted.chromium) lines.push({ label: chromium, state: "skipped", action: "--skip-chromium" });
  else lines.push({ label: chromium, state: "missing", action: script(home, "setup:browser") });
  return lines;
}

const WORDS: Record<LineState, string> = { ready: "Ready", missing: "Missing", skipped: "Skipped", warning: "Warning" };

export function readinessFailed(lines: readonly ReadinessLine[]): boolean {
  return lines.some(line => line.state === "missing");
}

export function formatReadiness(lines: readonly ReadinessLine[]): string {
  // Colonne fixe : d'un bilan à l'autre, les libellés restent alignés.
  const width = Math.max(...Object.values(WORDS).map(word => word.length));
  const body = lines.map(line => `  ${WORDS[line.state].padEnd(width)}  ${line.label}${line.action ? `: ${line.action}` : ""}`);
  const missing = lines.filter(line => line.state === "missing").length;
  const end = missing > 0 ? `${missing} missing component${missing > 1 ? "s" : ""}. Follow the instructions above, then run octave doctor.`
    : lines.every(line => line.state === "ready") ? "Everything is ready." : "All required components are ready.";
  return ["Octave status:", ...body, end].join("\n");
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Prépare ce qui manque et reconstruit la page, dans l'ordre où chaque étape en a besoin, puis rend le bilan. Une étape
 * qui échoue est signalée et n'arrête pas les suivantes : le bilan dit ensuite tout ce qui manque.
 */
export async function prepareOctave(home: string, wanted: Wanted, steps: PrepareSteps, probe: Probe, say: (line: string) => void): Promise<ReadinessLine[]> {
  const attempt = (name: string, step: () => void) => {
    try { step(); return true; } catch (error) { say(`${name} failed: ${message(error)}`); return false; }
  };
  const ready = async (id: string) => (await probe.sandbox()).find(check => check.id === id)?.ok ?? false;
  const supported = await ready("platform");

  // npm peut sauter une dépendance facultative sans erreur : le moteur de VM est réinstallé, puis vérifié de nouveau.
  if (wanted.gondolin && probe.platform === "darwin" && probe.arch === "arm64" && !await ready("vmm")) {
    say(`VM runtime missing. Reinstalling ${RUNNER}…`);
    attempt("VM runtime", () => steps.reinstallRunner());
    if (!await ready("vmm")) say(`VM runtime still missing after reinstalling ${RUNNER}.`);
  }

  // setup:python recrée le .venv : seulement s'il ne répond plus, ou si la recette n'est plus celle de son tampon.
  let stamp = "", pythonFailed = false;
  try { stamp = readFileSync(join(home, PYTHON_STAMP), "utf8").trim(); } catch { /* .venv d'avant le tampon, ou absent. */ }
  if (!steps.pythonReady() || stamp !== pythonRecipe(home)) {
    say("Python (npm run setup:python)…");
    pythonFailed = !attempt("Python", () => steps.python());
  }

  attempt("Page", () => steps.page());

  // La fenêtre de bureau, après la page qu'elle sert : ses dépendances et le binaire d'Electron, puis l'app « Octave »
  // quand desktop/ a changé depuis son empaquetage. Rien n'est refait de ce qui est prêt.
  if (wanted.desktop) {
    if (!probe.desktop().dependencies) {
      say("Desktop window (npm --prefix desktop ci, Electron binary)…");
      attempt("Desktop window", () => steps.desktop());
    }
    const desktop = probe.desktop();
    if (desktop.dependencies && (desktop.packaged === "absent" || desktop.packaged === "stale")) {
      say("Octave app (npm --prefix desktop run package)…");
      attempt("Octave app", () => steps.packageApp());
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
  const lines = await readiness(home, wanted, probe, true);
  // Un ancien .venv qui répond encore ne valide pas une nouvelle recette qui vient d’échouer.
  if (pythonFailed) lines.push({ label: "Python setup", state: "missing", action: script(home, "setup:python") });
  return lines;
}

/** Version du moteur de VM que Gondolin attend : dans son manifeste installé, sinon dans le verrou npm. */
export function runnerVersion(home: string): string {
  const read = (file: string): unknown => { try { return JSON.parse(readFileSync(join(home, file), "utf8")); } catch { return undefined; } };
  const gondolin = read("node_modules/@earendil-works/gondolin/package.json") as { optionalDependencies?: Record<string, unknown> } | undefined;
  const lock = read("package-lock.json") as { packages?: Record<string, { version?: unknown }> } | undefined;
  const version = gondolin?.optionalDependencies?.[RUNNER] ?? lock?.packages?.[`node_modules/${RUNNER}`]?.version;
  if (typeof version !== "string") throw new Error(`could not find the version of ${RUNNER}. Rerun npm ci`);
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
  const options = { cwd: home, env }, npm = npmFor(node, options);
  return {
    reinstallRunner: () => {
      // --no-save : ni package.json ni le verrou. S'ils changent quand même, ils sont remis tels quels : un fichier suivi
      // modifié ferait refuser chaque octave update suivant.
      const kept = ["package.json", "package-lock.json"].map(file => ({ file, content: readFileSync(join(home, file)) }));
      try {
        npm(["install", "--no-save", "--include=optional", "--no-audit", "--no-fund", `${RUNNER}@${runnerVersion(home)}`],
          `npm install ${RUNNER} failed`);
      } finally {
        for (const { file, content } of kept) if (!readFileSync(join(home, file)).equals(content)) writeFileSync(join(home, file), content);
      }
    },
    // -I : ni le dossier courant ni PYTHON* ne décident de quel dill est importé. Au passage, les sources qu'une mise à jour a changées sont recompilées.
    pythonReady: () => spawnSync(projectPython(home), ["-I", "-c", "import compileall; compileall.compile_dir('python', quiet=2); import dill"], { cwd: home, stdio: "ignore" }).status === 0,
    python: () => {
      // setup:python passe par uv : son absence se dit ici plutôt que par un « spawnSync uv ENOENT ».
      if (!findInPath("uv", env.PATH)) throw new Error("uv not found in PATH. Install it (https://docs.astral.sh/uv/) or add its directory to PATH and try again");
      run(node, [join(home, "scripts/setup-python.ts")], options, "Python setup failed");
    },
    page: () => {
      // Livrée construite, sans les outils pour la refaire.
      if (!bundleOf(home)) run(node, [join(home, "bin/page.ts"), "--force"], options, "Web page build failed");
      else if (pageState(home) !== "current") throw new Error("the web page of this version is damaged. Run the Octave installer again");
    },
    gondolin: () => npm(["run", "--silent", "setup:gondolin"], "npm run setup:gondolin failed"),
    browser: () => npm(["run", "--silent", "setup:browser"], "npm run setup:browser failed"),
    desktop: () => {
      if (bundleOf(home)) throw new Error("the app of this version is damaged. Run the Octave installer again");
      // --include=dev : Electron est une dépendance de développement, qu'un NODE_ENV=production écarterait.
      npm(["--prefix", "desktop", "ci", "--no-audit", "--no-fund", "--include=dev"], "npm --prefix desktop ci failed");
      // npm ci pose le paquet electron sans son binaire, qu'il télécharge à son premier require : ici plutôt qu'au premier octave --gui.
      run(node, [join(home, "desktop/node_modules/electron/install.js")], options, "Electron download failed");
    },
    packageApp: () => run(node, [join(home, "desktop/package.mjs")], options, "Could not package the Octave app"),
  };
}

/** Ce qui manque pour ouvrir la fenêtre livrée là où AppArmor restreint les espaces de noms (Ubuntu depuis 23.10). Un nouvel Electron le redemande. */
export function sandboxNote(app: string, restricted = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"): string | undefined {
  const file = sandboxOf(app);
  let allowed;
  try { if (readFileSync(restricted, "utf8").trim() !== "1") return; allowed = statSync(file).uid === 0; } catch { return; }
  // L'isolation de Chromium relance le programme par une ligne qu'elle coupe aux espaces.
  if (/\s/.test(file)) return `This system cannot open the app window from a folder with a space in its path (${app}). To use the window, install Octave in another folder with OCTAVE_INSTALL_DIR.`;
  if (allowed) return;
  return `This system keeps the app window from opening until you allow its sandbox once:\n  sudo chown root ${shellQuote(file)} && sudo chmod 4755 ${shellQuote(file)}`;
}

export async function defaultProbe(home: string, node: string, environment: NodeJS.ProcessEnv): Promise<Probe> {
  const { createGondolinSetup } = await import("../src/infra/gondolin-setup.ts");
  const setup = createGondolinSetup();
  const userOwned = createsUserOwnedFiles(home);
  return { platform: process.platform, arch: process.arch, userOwned, sandbox: () => setup.status(), page: () => pageState(home),
    firstSandbox: { profile: join(homedir(), ".harness"), environment, test: async () => (await setup.test("gondolin", new AbortController().signal)).ok },
    chromium: () => chromiumReady(home, node, environment), blockedWindow: () => sandboxNote(home),
    desktop: () => {
      const packaged = packagedApp(join(home, "desktop")).state;
      // Une version téléchargée n'apporte que l'app, pas l'Electron de développement.
      return { dependencies: bundleOf(home) ? packaged === "current" : dependenciesReady(join(home, "desktop")), packaged };
    } };
}

const usage = `Usage: node bin/prepare.ts [--report] [--remember] [--skip-gondolin] [--skip-chromium] [--skip-desktop]
  --report          Show status without installing anything (octave doctor)
  --remember        Save skip options for octave update and octave doctor (scripts/install.sh)
  --skip-gondolin  Skip the Gondolin microVM (VM runtime, guest Linux Python, Alpine image)
  --skip-chromium  Skip Playwright Chromium
  --skip-desktop    Install terminal-only Octave without the Electron window`;

/** Ce que le script lance et observe ; remplaçable dans les tests. */
export interface PrepareRun {
  /** Message à afficher quand les dépendances manquent, sinon undefined. */
  missing(): string | undefined;
  probe(): Promise<Probe>;
  steps(): PrepareSteps;
  say(line: string): void;
  error(line: string): void;
}

/** Seulement à l’installation standard, pas dans doctor, update ou au démarrage. Un profil déjà présent,
 * même sans préférence de sandbox, reste intact. Ne pas deviner les choix d’un fichier d’environnement. */
async function firstSandbox(home: string, probe: Probe, say: (line: string) => void) {
  if (probe.platform !== "darwin" || !probe.firstSandbox) return;
  const { profile, environment, test } = probe.firstSandbox;
  if (environment.OCTAVE_CHILD_SANDBOX !== undefined || environment.OCTAVE_INSTALL_OFFLINE || environment.OCTAVE_ENV_FILE
      || environment.HARNESS_AUTH_DIR || existsSync(join(home, ".env.local")) || existsSync(profile)) return;
  say("Testing Gondolin for subagents on this Mac. The main agent runs locally…");
  try {
    if (await test()) {
      // Création exclusive : une autre installation ou un premier démarrage a pu nous devancer pendant le test.
      mkdirSync(profile, { mode: 0o700 });
      writeFileSync(join(profile, "preferences.json"), JSON.stringify({ childSandbox: "gondolin" }), { flag: "wx", mode: 0o600 });
      say("Gondolin verified and selected for subagents. The main agent still runs locally.");
      return;
    }
  } catch { /* Le test et la sélection restent facultatifs ; ne pas divulguer le détail d’une erreur système. */ }
  say("Gondolin was not selected by the installer. Check subagent permissions and retry in Settings → Sandbox.");
}

/**
 * Le script : options, puis préparation et bilan, ou bilan seul avec --bilan. Les options de saut retenues à l'installation
 * s'ajoutent à celles données ; --retenir les remplace par celles données. Rend le code de sortie.
 */
export async function runPrepare(args: readonly string[], home: string, run: PrepareRun): Promise<number> {
  args = args.map(internalOption);
  const known: readonly string[] = ["--bilan", "--retenir", ...SKIP_OPTIONS];
  const unknown = args.find(arg => !known.includes(arg));
  if (unknown !== undefined) { run.error(`[error] unknown option "${unknown}".\n${usage}`); return 2; }
  const missing = run.missing();
  if (missing) { run.error(missing); return 1; }
  const given = args.filter(arg => (SKIP_OPTIONS as readonly string[]).includes(arg)), remember = args.includes("--retenir");
  if (remember) rememberSkip(home, given);
  const kept = remember ? [] : rememberedSkip(home), skip = [...new Set([...kept, ...given])];
  if (kept.length > 0) run.say(`Saved installation options: ${kept.map(publicOption).join(" ")}. To clear them, ${reinstall(home)} without those options.`);
  const wanted = wantedFrom(skip), probe = await run.probe();
  const lines = args.includes("--bilan") ? await readiness(home, wanted, probe) : await prepareOctave(home, wanted, run.steps(), probe, run.say);
  if (args.includes("--bilan")) {
    // The saved choice does not imply Ollama is running. Doctor never contacts the model.
    const how = (name: string) => bundleOf(home) ? "open Settings → Discover in the app" : `run cd ${shellQuote(home)} && npm run ${name}:discovery`;
    run.say(discoveryEnabled(home)
      ? `Discover is enabled for new sessions. Ollama availability is unchecked. To disable it, ${how("disable")}.`
      : `Discover is off. To enable it with local Ollama (~622 MB model if missing), ${how("setup")}.`);
  }
  run.say(formatReadiness(lines));
  const note = wanted.desktop ? probe.blockedWindow?.() : undefined;
  if (note) run.say(note);
  if (readinessFailed(lines)) return 1;
  if (!args.includes("--bilan")) {
    if (remember && wanted.gondolin) await firstSandbox(home, probe, run.say);
    recordInstallation(home);
  }
  return 0;
}

// Chemins réels : Node résout les liens symboliques dans import.meta.url, pas dans argv.
if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const home = dirname(import.meta.dirname);
  try {
    process.exitCode = await runPrepare(process.argv.slice(2), home, {
      // Après une installation --offline sans dépendances, ou un npm ci interrompu (npm écrit ce fichier en finissant) : le bilan ne peut pas charger Gondolin.
      missing: () => existsSync(join(home, "node_modules/.package-lock.json")) ? undefined
        : `Missing dependencies (${join(home, "node_modules")}). ${reinstall(home).replace(/^r/, "R")}.`,
      probe: () => defaultProbe(home, process.execPath, process.env),
      steps: () => defaultPrepareSteps(home, process.execPath, process.env),
      say: line => console.log(line),
      error: line => console.error(line),
    });
  } catch (error) {
    console.error(`[error] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
