import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { SESSION_ID_PATTERN } from "./session-log.ts";

// Un Octave lancé depuis une cellule hérite des dossiers jetables de ce Python et peut lui survivre.
// Il reprend ceux du système avant qu'une branche, une reprise ou une micro-VM ne s'en serve.
const outer = process.env.PRIME_AGENT_INTERNAL_ORPHAN_PROCESS_JOURNAL;
if (outer) for (const name of ["TMPDIR", "TMP", "TEMP", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"])
  if (process.env[name]?.startsWith(dirname(outer) + sep)) delete process.env[name];

const marker = ".octave-runtime";

function ownedDirectory(path: string) {
  const stat = lstatSync(path);
  return stat.isDirectory() && (!process.getuid || stat.uid === process.getuid());
}

function scratch(prefix: string) {
  const path = mkdtempSync(prefix);
  try {
    writeFileSync(join(path, marker), "", { flag: "wx", mode: 0o600 });
    return path;
  } catch (error) { rmSync(path, { recursive: true, force: true }); throw error; }
}

/**
 * Efface les dossiers `<prefix><pid>-…` dont l'hôte est mort sans pouvoir le faire (SIGKILL, coupure).
 * Le PID est dans le nom, donc posé en même temps que le dossier. S'il a été réutilisé, le dossier attend la fin de cet
 * autre processus : l'erreur garde un dossier de trop, elle n'efface jamais celui d'une session vivante de cette machine.
 * Limite : un HOME partagé avec un conteneur ou une autre machine mélange des PID qui ne se voient pas entre eux.
 */
function removeOrphans(parent: string, prefix: string) {
  let names: string[];
  // Un ménage impossible ou incomplet n'empêche pas Python de démarrer : le reste attendra le lancement suivant.
  try { names = readdirSync(parent); } catch { return; }
  for (const name of names) {
    const pid = name.startsWith(prefix) && /^(\d+)-[a-zA-Z0-9]{6}$/.exec(name.slice(prefix.length))?.[1];
    if (!pid) continue;
    try { process.kill(Number(pid), 0); continue; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue; }
    const path = join(parent, name);
    try {
      if (ownedDirectory(path) && lstatSync(join(path, marker)).isFile()) rmSync(path, { recursive: true, force: true });
    }
    catch { /* Un autre Octave nettoie peut-être en même temps. */ }
  }
}

/** An explicit environment, not a copy of the provider/CLI host's environment. */
export function kernelEnvironment(pythonPath: string, binDir: string, source: NodeJS.ProcessEnv = process.env, sessionId?: string) {
  const home = source.HOME || (process.platform === "win32" ? source.USERPROFILE : undefined) || homedir();
  if (!isAbsolute(home)) throw new Error("Python: HOME must be an absolute path.");
  // Creating a private child also verifies that the effective HOME is writable.
  // Pas dans le dossier temporaire du système : il purge les fichiers inactifs, même ceux d'une session ouverte.
  const octave = join(home, ".octave"), runtime = join(octave, "runtime");
  mkdirSync(octave, { recursive: true, mode: 0o700 });
  // Un lien vers un répertoire externe ne permet pas d'en déduire la propriété du contenu.
  const local = ownedDirectory(octave);
  if (local) mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const managed = local && ownedDirectory(runtime);
  if (managed) removeOrphans(runtime, "");
  if (process.platform !== "win32") removeOrphans("/tmp", "octave-pw-");
  const directory = scratch(managed ? join(runtime, `${process.pid}-`) : join(home, ".harness-runtime-"));
  const journal = join(directory, "processes.jsonl");
  let shortDirectory: string | undefined;
  function removeDirectories() {
    if (shortDirectory) rmSync(shortDirectory, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
  }
  try {
    for (const name of ["tmp", "cache", "config", "data", "state"])
      mkdirSync(join(directory, name), { mode: 0o700 });
    const network = source.HARNESS_NETWORK_MODE ?? "unknown";
    if (!["unknown", "disabled", "restricted", "enabled"].includes(network)) throw new Error("Invalid HARNESS_NETWORK_MODE.");
    const shell = source.PRIME_AGENT_BASH_SHELL;
    if (shell && !isAbsolute(shell)) throw new Error("Python: the configured shell must be an absolute path.");
    // Le socket Unix de la CLI est limité à 103 octets, suffixe de Playwright inclus.
    if (process.platform !== "win32" && Buffer.byteLength(join(directory, "playwright")) > 60)
      shortDirectory = scratch(`/tmp/octave-pw-${process.pid}-`);
    const env: NodeJS.ProcessEnv = {
      PATH: binDir + delimiter + (source.PATH ?? (process.platform === "win32" ? `${source.SYSTEMROOT ?? source.SystemRoot}\\System32` : "/usr/local/bin:/usr/bin:/bin")),
      OCTAVE_PLAYWRIGHT_HOME: join(shortDirectory ?? directory, "playwright"),
      PLAYWRIGHT_CLI_SESSION: "octave-" + basename(directory).slice(-6),
      HOME: home,
      ...(process.platform === "win32" ? { USERPROFILE: home, SYSTEMROOT: source.SYSTEMROOT ?? source.SystemRoot } : {}),
      TMPDIR: join(directory, "tmp"), TMP: join(directory, "tmp"), TEMP: join(directory, "tmp"),
      XDG_CACHE_HOME: join(directory, "cache"), XDG_CONFIG_HOME: join(directory, "config"),
      XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"),
      PYTHONPATH: pythonPath, PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8",
      PIP_NO_INPUT: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1",
      HARNESS_NETWORK_MODE: network,
      ...(shell ? { PRIME_AGENT_BASH_SHELL: shell } : {}),
      PRIME_AGENT_INTERNAL_ORPHAN_PROCESS_JOURNAL: journal,
      PRIME_AGENT_KERNEL_OWNER_PID: String(process.pid),
      ...(sessionId && SESSION_ID_PATTERN.test(sessionId) ? { OCTAVE_SESSION_ID: sessionId } : {}),
    };
    return { env, async dispose(kernelPid?: number) {
      try {
        // The vendor journals each new process group before releasing its launch gate.
        // Reap only this kernel's still-active groups, after the kernel has exited.
        if (process.platform !== "win32" && kernelPid) {
          let contents = "";
          try { contents = readFileSync(journal, "utf8"); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
          const active = new Map<number, boolean>();
          for (const line of contents.split("\n")) {
            let row;
            try { row = JSON.parse(line); } catch { continue; } // partial final write
            if (row?.version === 1 && row.ownerPid === process.pid && row.kernelPid === kernelPid &&
                Number.isSafeInteger(row.pid) && row.pid > 1 && typeof row.active === "boolean") active.set(row.pid, row.active);
          }
          for (const [pid, live] of active) if (live) {
            try { process.kill(-pid, "SIGKILL"); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
          }
        }
      } finally {
        // Windows containment is the vendor's kill-on-close Job Object.
        // Asynchrone : un gros cache figeait tout le moteur. Le marqueur part en dernier, sinon le lancement suivant
        // ne reconnaîtrait plus un dossier dont l'hôte a été tué pendant l'effacement.
        for (const path of [shortDirectory, directory]) if (path) {
          for (const name of await readdir(path).catch(() => [])) if (name !== marker) await rm(join(path, name), { recursive: true, force: true });
          await rm(path, { recursive: true, force: true });
        }
      }
    } };
  } catch (error) {
    removeDirectories();
    throw error;
  }
}
