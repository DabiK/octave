import { gitExecutable } from "../../src/infra/platform.ts";
import { devNull } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await run(gitExecutable(), ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", ...args], {
      cwd, windowsHide: true, timeout: 5_000, maxBuffer: 1024 * 1024,
      env: {
        PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: devNull, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1",
      },
    });
    return stdout;
  } catch {
    // stderr peut contenir des chemins absolus ou des extraits du projet.
    throw new Error("Git information unavailable or too large to display.");
  }
}

// status et diff peuvent lancer des filtres locaux même sans diff externe.
// Ne lire que les noms des réglages, puis désactiver ces filtres pour cette commande.
async function inspect(root: string, ...args: string[]) {
  const keys = await git(root, "config", "--name-only", "--list", "-z");
  const overrides: string[] = [];
  for (const key of keys.split("\0")) {
    if (!/^filter\..*\.(clean|process|required)$/is.test(key)) continue;
    if (key.includes("=")) throw new Error("Unsupported Git filter.");
    overrides.push("-c", key + (key.endsWith(".required") ? "=false" : "="));
  }
  return git(root, ...overrides, ...args);
}

function allowed(path: string) {
  return !/[\\\0]/.test(path) && !/^[a-z]:/i.test(path)
    && path.split("/").every(part => part && !/^(?:\.|\.\.|\.git|\.harness-state)$/i.test(part));
}

export async function projectChanges(root: string) {
  const changes: { path: string; status: string; staged: boolean }[] = [];
  // Le format porcelain v1 donne les chemins depuis la racine Git, même pour un sous-dossier.
  const prefix = await git(root, "rev-parse", "--show-prefix").catch(() => undefined);
  if (prefix === undefined) return { changes, git: false };
  const base = prefix.replace(/\r?\n$/, "");
  const output = await inspect(root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all",
    "--ignore-submodules=all", "--", ".", ":(exclude,glob)**/.harness-state/**");
  for (const entry of output.split("\0")) {
    if (!entry || !entry.startsWith(base, 3)) continue;
    const path = entry.slice(3 + base.length);
    if (!allowed(path)) continue;
    const [index, working] = entry;
    if (index && index !== " " && index !== "?") changes.push({ path, status: index, staged: true });
    if (working && working !== " ") changes.push({ path, status: working, staged: false });
  }
  return { changes, git: true };
}

export async function projectDiff(root: string, path: string, staged: boolean) {
  if (!allowed(path)) throw new Error("Invalid file path.");
  // Un nom peut contenir des jokers. Exclure aussi les descendants si le fichier est devenu un dossier.
  const patch = await inspect(root, "diff", ...(staged ? ["--cached"] : []), "--relative", "--no-renames",
    "--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all", "--src-prefix=a/", "--dst-prefix=b/",
    "--", `:(literal)${path}`, `:(exclude,literal)${path}/`);
  return { patch };
}
