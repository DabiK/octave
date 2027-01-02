// Met en place une version téléchargée et déjà vérifiée : à l'installation (scripts/get.sh, scripts/get.ps1) et à chaque `octave update`.
// C'est toujours la nouvelle version qui s'installe elle-même, avec son propre Node.
//   <root>/app                 Octave. .venv, .harness-state et .env.local y restent d'une version à l'autre.
//   <root>/runtime/<id>        Node et uv, hors de app : sous Windows, un programme en marche bloque son dossier.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BUNDLE, bundleOf, INCOMPLETE, KEPT, move, placeRuntime, REFUSED, RUNTIME_NAME } from "./bundle.ts";
import { findInPath, lockUpdate, shellQuote, UpdateRefusal, withNode } from "./update.ts";

const windows = process.platform === "win32";
const ASIDE = ".harness-state/previous";
const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
/** Un fichier encore ouvert (service, antivirus) reste jusqu'à la prochaine mise à jour : rien n'en dépend. */
const discard = (path: string) => { try { rmSync(path, { recursive: true, force: true, maxRetries: 3 }); } catch { /* La prochaine fois. */ } };

/** Le dossier est-il à nous ? Une copie Git ou les fichiers de quelqu'un d'autre ne sont jamais remplacés. */
export function checkDestination(app: string): void {
  if (!present(app)) return;
  if (present(join(app, ".git"))) throw new UpdateRefusal(`${app} is a Git checkout of Octave. Update it with octave update, or choose another folder with OCTAVE_INSTALL_DIR.`);
  if (!bundleOf(app) && !present(join(app, ASIDE)) && readdirSync(app).some(name => !KEPT.has(name)))
    throw new UpdateRefusal(`${app} already exists and was not created by this installer. Choose another folder with OCTAVE_INSTALL_DIR. Nothing was replaced.`);
}

/** Remplace les fichiers de la version précédente, et seulement eux. Au premier échec, tout revient à sa place. */
export function replaceApp(app: string, fresh: string): void {
  const next = bundleOf(fresh);
  if (!next) throw new Error("The downloaded version is incomplete.");
  checkDestination(app);
  const moved: [string, string][] = [], root = join(app, ASIDE);
  mkdirSync(root, { recursive: true });
  for (const name of readdirSync(root)) discard(join(root, name));
  // Un nom neuf : un reste encore ouvert de la fois d'avant ne gêne pas.
  const aside = join(root, `${process.pid}-${Date.now()}`);
  mkdirSync(aside);
  const step = (from: string, to: string) => { move(from, to); moved.push([from, to]); };
  // L'identité part en premier et revient en dernier : interrompu au milieu, le dossier ne se fait pas passer pour complet.
  const first = (names: string[]) => names.toSorted((a, b) => Number(b === BUNDLE) - Number(a === BUNDLE));
  try {
    for (const name of first([...new Set([...bundleOf(app)?.entries ?? [], ...next.entries])])) if (present(join(app, name))) step(join(app, name), join(aside, name));
    for (const name of first(next.entries).toReversed()) step(join(fresh, name), join(app, name));
  } catch {
    for (const [from, to] of moved.toReversed()) move(to, from);
    discard(root);
    throw new UpdateRefusal("Octave is still running, so its files could not be replaced. Nothing changed. Close its windows, run octave service stop, then try again.");
  }
  keepSandbox(aside, app);
  discard(root);
}

/**
 * Linux : là où le système refuse l'isolation aux comptes ordinaires, la personne a donné ce programme d'Electron à root. Le même
 * fichier, à l'octet près, est repris tel quel de l'ancienne version : elle n'a pas à le refaire à chaque mise à jour.
 */
const sandboxOf = (app: string) => join(app, `desktop/out/Octave-linux-${process.arch}/chrome-sandbox`);
function keepSandbox(aside: string, app: string) {
  const old = sandboxOf(aside), fresh = sandboxOf(app);
  try { if (statSync(old).uid === 0 && statSync(fresh).uid !== 0 && readFileSync(old).equals(readFileSync(fresh))) renameOver(old, fresh); } catch { /* Autre système, ou illisible : sandboxNote le dira. */ }
}
const renameOver = (from: string, to: string) => { rmSync(to); move(from, to); };
/** Ce qui manque pour ouvrir la fenêtre là où AppArmor restreint les espaces de noms (Ubuntu depuis 23.10). */
export function sandboxNote(app: string, restricted = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"): string | undefined {
  const file = sandboxOf(app);
  try { if (readFileSync(restricted, "utf8").trim() !== "1" || statSync(file).uid === 0) return; } catch { return; }
  return `This system keeps the app window from opening until you allow its sandbox once:\n  sudo chown root ${shellQuote(file)} && sudo chmod 4755 ${shellQuote(file)}`;
}

const MARKER = "octave-harness-command";
/** Le Node est relu à chaque lancement : une mise à jour n'a pas à toucher cette commande. La fenêtre de bureau y lit OCTAVE_HOME. */
export function launcherText(app: string): string {
  return `#!/bin/sh
# ${MARKER}: generated by the Octave installer. Run it again instead of editing this file.
OCTAVE_HOME='${app.replaceAll("'", "'\\''")}'
OCTAVE_NODE="\${OCTAVE_HOME%/*}/runtime/$(cat "$OCTAVE_HOME/octave-runtime" 2>/dev/null)/bin/node"
export OCTAVE_HOME OCTAVE_NODE
if [ ! -x "$OCTAVE_NODE" ] || [ ! -f "$OCTAVE_HOME/bin/octave.ts" ]; then
  echo "octave: this installation is incomplete ($OCTAVE_HOME). Run the Octave installer again." >&2
  exit 1
fi
exec "$OCTAVE_NODE" "$OCTAVE_HOME/bin/octave.ts" "$@"
`;
}

/** Jamais de remplacement d'un octave étranger (GNU Octave a ce nom), ni sans accord de celui d'une autre copie encore là. */
export function checkLauncher(path: string, app: string, force = false): void {
  if (!present(path)) return;
  const text = lstatSync(path).isFile() ? readFileSync(path, "utf8") : "";
  if (!text.includes(MARKER)) throw new UpdateRefusal(`${path} exists and was not written by Octave (GNU Octave also uses this name). Set OCTAVE_BIN_DIR to another folder, or remove that file yourself.`);
  const other = /^OCTAVE_HOME='(.*)'$/m.exec(text)?.[1]?.replaceAll("'\\''", "'");
  if (!force && other && other !== app && existsSync(join(other, "bin/octave.ts")))
    throw new UpdateRefusal(`${path} launches another copy of Octave (${other}). Add --force to use the new one, or set OCTAVE_BIN_DIR to another folder.`);
}

export interface InstallOptions { root: string; /** Dossier extrait : app/ et, s'il n'est pas déjà rangé, runtime/. */ stage: string; say(line: string): void; environment: NodeJS.ProcessEnv;
  update?: boolean; force?: boolean; skip?: readonly string[]; /** Remplacé dans les tests. */ prepare?(app: string, node: string, args: string[]): number }

/** Rend 0, ou INCOMPLETE si le bilan signale un manque, Octave étant déjà en place. */
export function installRelease({ root, stage, say, environment, update = false, force = false, skip = [], prepare }: InstallOptions): number {
  const app = join(root, "app"), fresh = join(stage, "app"), bundle = bundleOf(fresh);
  if (!bundle) throw new Error("The downloaded version is incomplete.");
  // Sous Windows, scripts/get.ps1 écrit la commande : PowerShell seul connaît l'encodage que cmd.exe attend.
  const launcher = update || windows ? undefined : join(resolve(environment.OCTAVE_BIN_DIR?.trim() || join(environment.HOME ?? "", ".local/bin")), "octave");
  checkDestination(app);
  if (launcher) checkLauncher(launcher, app, force);
  // Avant le verrou, qui part de ce dossier pour vérifier à qui appartiendront les fichiers.
  mkdirSync(app, { recursive: true });
  // À la mise à jour, `octave update` ou la fenêtre tient déjà le verrou.
  const unlock = update ? undefined : lockUpdate(app);
  let node;
  try {
    node = placeRuntime(stage, app, bundle);
    replaceApp(app, fresh);
    if (launcher) {
      mkdirSync(dirname(launcher), { recursive: true });
      writeFileSync(`${launcher}.new`, launcherText(app), { mode: 0o755 });
      move(`${launcher}.new`, launcher);
    }
  } finally { unlock?.(); }
  say(`Octave ${bundle.version} is in ${app}.`);
  const args = [...(update ? [] : ["--retenir"]), ...skip];
  const code = prepare ? prepare(app, node, args) : spawnSync(node, [join(app, "bin/prepare.ts"), ...args], { cwd: app, env: withNode(node, environment), stdio: "inherit" }).status ?? 1;
  // Les outils d'avant, sauf ceux de ce processus et de celui qui l'a lancé : ils partiront à la prochaine mise à jour.
  const busy = [process.execPath, environment.OCTAVE_NODE ?? ""].map(path => resolve(path)), tools = join(root, "runtime");
  for (const name of readdirSync(tools)) if (RUNTIME_NAME.test(name) && name !== bundle.runtime && !busy.some(path => path.startsWith(join(tools, name)))) discard(join(tools, name));
  // Un téléchargement interrompu (terminal fermé) laisse son dossier ; celui d'une autre installation en cours est récent.
  for (const name of readdirSync(root)) if (name.startsWith(".stage-") && Date.now() - statSync(join(root, name)).mtimeMs > 24 * 3600_000) discard(join(root, name));
  const note = skip.includes("--sans-bureau") ? undefined : sandboxNote(app);
  if (note) say(note);
  const first = launcher && findInPath("octave", environment.PATH);
  if (first && first !== launcher) say(`Another octave command comes first on PATH: ${first}. Run ${shellQuote(launcher)}, or put ${shellQuote(dirname(launcher))} first in PATH.`);
  else if (launcher && !first) say(`Add this line to ~/.zshrc or ~/.bashrc, then open a new terminal:\n  export PATH=${shellQuote(dirname(launcher))}:"$PATH"`);
  return code === 0 ? 0 : INCOMPLETE;
}

/** La micro-VM demande QEMU hors des Mac Apple Silicon. Une première installation ne doit pas échouer pour une option. */
export function defaultSkip(platform: string, arch: string, path: string | undefined): string[] {
  if (platform === "darwin" && arch === "arm64") return [];
  return platform !== "win32" && findInPath(`qemu-system-${arch === "arm64" ? "aarch64" : "x86_64"}`, path) ? [] : ["--sans-gondolin"];
}

if (import.meta.main) {
  const args = process.argv.slice(2), flags = new Set<string>(), values = new Map<string, string>(), skip: string[] = [];
  const names: Record<string, string> = { "--skip-gondolin": "--sans-gondolin", "--skip-chromium": "--sans-chromium", "--skip-desktop": "--sans-bureau" };
  // Ctrl+C arrête la préparation en cours, jamais un remplacement à moitié fait ni le rangement qui suit.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {});
  try {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (names[arg] || Object.values(names).includes(arg)) skip.push(names[arg] ?? arg);
      else if (arg === "--force" || arg === "--update") flags.add(arg);
      else if (["--root", "--stage"].includes(arg) && args[i + 1]) values.set(arg, args[++i]!);
      else throw new UpdateRefusal(`Unknown option "${arg}". Use --skip-gondolin, --skip-chromium, --skip-desktop or --force.`);
    }
    const root = values.get("--root"), stage = values.get("--stage"), update = flags.has("--update");
    if (!root || !stage) throw new UpdateRefusal("Use scripts/get.sh or scripts/get.ps1 to install Octave.");
    if (!update && !skip.includes("--sans-gondolin") && defaultSkip(process.platform, process.arch, process.env.PATH).length) {
      skip.push("--sans-gondolin");
      if (!windows) console.log("QEMU is not installed, so the micro-VM for subagents is left out. Install QEMU and run this installer again to add it.");
    }
    process.exitCode = installRelease({ root: resolve(root), stage: resolve(stage), say: line => console.log(line), environment: process.env, update, force: flags.has("--force"), skip });
  } catch (error) {
    console.error(`[error] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof UpdateRefusal ? REFUSED : 1;
  }
}
