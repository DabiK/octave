import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, sep, win32 } from "node:path";
import { ensurePrivateDirectory } from "./private-entry.ts";
import { SESSION_ID_PATTERN } from "./session-log.ts";

// Un Octave lancé depuis une cellule hérite des dossiers jetables de ce Python et peut lui survivre.
// Il reprend ceux du système avant qu'une branche, une reprise ou une micro-VM ne s'en serve.
const outer = process.env.PRIME_AGENT_INTERNAL_ORPHAN_PROCESS_JOURNAL;
if (outer) for (const name of ["TMPDIR", "TMP", "TEMP", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "APPDATA", "LOCALAPPDATA"])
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

function windowsAbsolute(path: string) {
  // win32.isAbsolute("\\foo") is true but still depends on the project's drive.
  return win32.isAbsolute(path) && win32.parse(path).root.length > 1;
}

/** No PATH or cwd lookup for the shell: System32\\bash.exe can also launch WSL. */
export function windowsKernelVariables(source: NodeJS.ProcessEnv, directory: string, home: string, binDir: string,
  isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true): NodeJS.ProcessEnv {
  // A copied ProcessEnv (including in a worker thread) is case sensitive even on Windows.
  const vars = Object.fromEntries(Object.entries(source).map(([key, value]) => [key.toUpperCase(), value]));
  const system = vars.SYSTEMROOT || "C:\\Windows";
  const programs = vars.PROGRAMW6432 || vars.PROGRAMFILES || "C:\\Program Files";
  const paths = [win32.join(programs, "Git", "bin", "bash.exe")];
  if (vars.LOCALAPPDATA) paths.push(win32.join(vars.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"));
  const shell = vars.PRIME_AGENT_BASH_SHELL || vars.OCTAVE_GIT_BASH || paths.find(path => windowsAbsolute(path) && isFile(path));
  if (!shell || !windowsAbsolute(shell) || !isFile(shell))
    throw new Error("Python: install Git for Windows or set OCTAVE_GIT_BASH to the absolute path of Git's bin\\bash.exe.");
  const git = win32.dirname(shell);
  const path = [binDir, ...(vars.PATH ?? "").split(";"), git, win32.join(git, "..", "usr", "bin"),
    win32.dirname(process.execPath), win32.join(system, "System32"), system];
  return {
    PATH: [...new Set(path.filter(windowsAbsolute))].join(";"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
    SystemRoot: system, WINDIR: system, COMSPEC: win32.join(system, "System32", "cmd.exe"),
    ProgramFiles: programs, ProgramData: vars.PROGRAMDATA, OS: "Windows_NT", NoDefaultCurrentDirectoryInExePath: "1",
    USERPROFILE: home, APPDATA: win32.join(directory, "config"), LOCALAPPDATA: win32.join(directory, "cache"),
    PRIME_AGENT_BASH_SHELL: shell, PRIME_AGENT_BASH_COMMAND_PREFIX: 'export PATH="/usr/bin:$PATH"',
    OCTAVE_PLAYWRIGHT_NODE: process.execPath, LANG: "C.UTF-8",
  };
}

/** An explicit environment, not a copy of the provider/CLI host's environment. */
export function kernelEnvironment(pythonPath: string, binDir: string, source: NodeJS.ProcessEnv = process.env, sessionId?: string) {
  const home = source.HOME || (process.platform === "win32" ? source.USERPROFILE : undefined) || homedir();
  if (process.platform === "win32" ? !windowsAbsolute(home) : !isAbsolute(home)) throw new Error("Python: HOME must be an absolute path.");
  // Creating a private child also verifies that the effective HOME is writable.
  // Pas dans le dossier temporaire du système : il purge les fichiers inactifs, même ceux d'une session ouverte.
  const octave = join(home, ".octave"), runtime = join(octave, "runtime");
  let managed: boolean;
  if (process.platform === "win32") {
    mkdirSync(home, { recursive: true });
    // A writable parent would let another account replace the private runtime.
    ensurePrivateDirectory(octave);
    ensurePrivateDirectory(runtime);
    managed = true;
  } else {
    mkdirSync(octave, { recursive: true, mode: 0o700 });
    // Un lien vers un répertoire externe ne permet pas d'en déduire la propriété du contenu.
    const local = ownedDirectory(octave);
    if (local) mkdirSync(runtime, { recursive: true, mode: 0o700 });
    managed = local && ownedDirectory(runtime);
  }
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
      ...(process.platform === "win32" ? windowsKernelVariables(source, directory, home, binDir)
        : { PATH: binDir + delimiter + (source.PATH ?? "/usr/local/bin:/usr/bin:/bin") }),
      OCTAVE_PLAYWRIGHT_HOME: join(shortDirectory ?? directory, "playwright"),
      PLAYWRIGHT_CLI_SESSION: "octave-" + basename(directory).slice(-6),
      HOME: home,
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
          // Windows can hold profile files open briefly after terminating the browser Job.
          const options = { recursive: true, force: true, maxRetries: process.platform === "win32" ? 5 : 0 };
          for (const name of await readdir(path).catch(() => [])) if (name !== marker) await rm(join(path, name), options);
          await rm(path, options);
        }
      }
    } };
  } catch (error) {
    removeDirectories();
    throw error;
  }
}
