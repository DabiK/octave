import { gitExecutable } from "./infra/platform.ts";
import { execFile } from "node:child_process";
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { AgentRunError } from "./agent-run.ts";

// Ne pas transmettre l'environnement fournisseur, ni les GIT_* du processus appelant.
// Les objets créés, même ceux des fichiers non suivis, restent dans le dépôt temporaire.
function git(cwd: string, args: string[], input?: Buffer, env: NodeJS.ProcessEnv = {}, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((done, fail) => {
    signal?.throwIfAborted();
    const stop = () => child.kill();
    const child = execFile(gitExecutable(), ["-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", ...args], {
      cwd, windowsHide: true, encoding: "buffer", maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, SYSTEMROOT: process.env.SYSTEMROOT,
        GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...env },
    }, (error, stdout) => {
      signal?.removeEventListener("abort", stop);
      // Les diagnostics de Git peuvent contenir des extraits du patch.
      if (error) fail(new AgentRunError(`Git operation failed (${args[0]}) in the isolated branch.`));
      else done(stdout);
    });
    // Le rappel attend la fin du processus : la copie peut être effacée dès le rejet.
    signal?.addEventListener("abort", stop, { once: true });
    child.stdin?.on("error", () => { /* Le code de sortie de Git fait foi. */ });
    child.stdin?.end(input);
  });
}

function inside(root: string, path: string): boolean {
  const name = relative(root, path);
  return name !== ".." && !name.startsWith(".." + sep) && !isAbsolute(name);
}

const files = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate",
  "--", ".", ":(exclude).harness-state"];
const update = ["update-index", "--add", "--remove", "-z", "--stdin"];

/** Une copie Git autonome par fork. Le parent ne partage ni index, ni références, ni objets. */
export class ForkWorkspace {
  readonly cwd: string;
  private readonly parent: string;
  private readonly directory: string;
  readonly root: string;
  private readonly metadata: string;
  private base = "";

  private constructor(directory: string, parent: string, cwd: string) {
    this.directory = directory;
    this.parent = parent;
    this.root = join(directory, "projet");
    this.metadata = join(directory, "reference", ".git");
    this.cwd = join(this.root, relative(parent, cwd));
  }

  private run(root: string, args: string[], { input, index, signal }: { input?: Buffer; index?: string; signal?: AbortSignal } = {}) {
    return git(root, args, input, {
      GIT_DIR: this.metadata, GIT_WORK_TREE: root,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
      ...(index ? { GIT_INDEX_FILE: join(this.directory, index) } : {}),
    }, signal);
  }

  static async create(cwd: string, independent = false, signal?: AbortSignal): Promise<ForkWorkspace> {
    const source = await realpath(cwd);
    const top = await git(source, ["rev-parse", "--show-toplevel"]).catch(() => {
      throw new AgentRunError("workspace='isolated' requires a local Git project.");
    });
    const parent = await realpath(top.toString().replace(/\r?\n$/, ""));
    const directory = await realpath(await mkdtemp(join(tmpdir(), "octave-branche-")));
    const workspace = new ForkWorkspace(directory, parent, source);
    try {
      if (!inside(parent, source) || inside(parent, directory)) throw new AgentRunError("Temporary directory incompatible with the project.");
      const paths = await git(parent, files, undefined, {}, signal);
      await git(directory, ["init", "-q", "--template=", "reference"]);
      await mkdir(workspace.root);
      const metadata = join(workspace.metadata, "info");
      await mkdir(metadata, { recursive: true });
      // Conserver les octets réels (y compris CRLF) indépendamment des filtres du projet.
      await writeFile(join(metadata, "attributes"), "* -text -crlf -filter -ident -working-tree-encoding -eol\n");
      await writeFile(join(metadata, "exclude"), "/.harness-state/\n");
      await workspace.run(parent, update, { input: paths, signal });
      workspace.base = (await workspace.run(workspace.root, ["write-tree"], { signal })).toString().trim();
      await workspace.run(workspace.root, ["checkout-index", "--all"], { signal });
      await workspace.validateLinks();
      await mkdir(workspace.cwd, { recursive: true });
      const commit = await workspace.run(workspace.root, ["-c", "user.name=Octave", "-c", "user.email=octave@localhost",
        "commit-tree", workspace.base, "-m", "Initial local state of the branch"]);
      // Le dépôt visible de l'enfant lit les objets initiaux, mais sa configuration,
      // ses références et son index ne servent jamais à la fusion dans le parent.
      await git(directory, ["init", "-q", "--template=", workspace.root]);
      const childGit = join(workspace.root, ".git");
      await cp(metadata, join(childGit, "info"), { recursive: true });
      // Hors du système de fichiers hôte, un chemin absolu vers la référence est inutilisable.
      if (independent) await cp(join(workspace.metadata, "objects"), join(childGit, "objects"), { recursive: true });
      else await writeFile(join(childGit, "objects", "info", "alternates"), join(workspace.metadata, "objects").split(sep).join("/") + "\n");
      await git(workspace.root, ["update-ref", "HEAD", commit.toString().trim()]);
      await git(workspace.root, ["read-tree", "HEAD"]);
      return workspace;
    } catch (error) {
      await workspace.dispose();
      throw error;
    }
  }

  private async validateLinks(index?: string) {
    const entries = await this.run(this.root, ["ls-files", "--stage", "-z"], { index });
    for (const entry of entries.toString().split("\0")) {
      if (entry.startsWith("160000 ")) throw new AgentRunError("Isolated branches do not support submodules.");
      if (!entry.startsWith("120000 ")) continue;
      const path = join(this.root, entry.slice(entry.indexOf("\t") + 1));
      const link = await readlink(path);
      // Après un maillon symbolique, « .. » peut remonter plus haut que le chemin lexical.
      const components = link.split(process.platform === "win32" ? /[\\/]/ : sep).filter(part => part && part !== ".");
      const firstName = components.findIndex(part => part !== "..");
      if (isAbsolute(link) || (process.platform === "win32" && /^[a-z]:/i.test(link)) || !inside(this.root, resolve(path, "..", link)) ||
          (firstName >= 0 && components.includes("..", firstName))) {
        throw new AgentRunError("An isolated branch contains a symbolic link outside the project.");
      }
    }
  }

  async changes(merge: boolean, signal: AbortSignal): Promise<string | boolean> {
    if (!(await lstat(this.root)).isDirectory() || !(await lstat(this.metadata)).isDirectory()) {
      throw new AgentRunError("Isolated branch repository unavailable.");
    }
    // Repartir du même arbre même après un commit dans la branche. Ne pas modifier son index.
    const branch = (args: string[], input?: Buffer) => this.run(this.root, args, { input, index: "branche.index" });
    await branch(["read-tree", this.base]);
    await branch(["add", "-A", "--", ".", ":(exclude).harness-state"]);
    await this.validateLinks("branche.index");
    const diff = ["diff", "--cached", "--src-prefix=a/", "--dst-prefix=b/", "--no-renames", "--no-ext-diff", "--no-textconv"];
    const patch = await branch([...diff, "--binary", this.base, "--"]);
    if (!merge) return patch.toString();
    if (!patch.length) return true;

    // Comparer uniquement les chemins modifiés à leur état de départ, même si le patch
    // s'appliquerait encore après une édition concurrente d'une autre ligne.
    const paths = await branch([...diff, "--name-only", "-z", this.base, "--"]);
    const parent = (args: string[], input?: Buffer) => this.run(this.parent, args, { input, index: "parent.index" });
    try {
      await parent(["read-tree", this.base]);
      await parent(update, paths);
      await parent(["diff", "--cached", "--quiet", this.base, "--"]);
      await parent(["apply", "--check", "--index", "--whitespace=nowarn"], patch);
    } catch {
      throw new AgentRunError("Merge conflict. Check the parent files. The branch remains available.");
    }
    signal.throwIfAborted();
    await parent(["apply", "--index", "--whitespace=nowarn"], patch);
    return true;
  }

  async dispose() {
    const remove = () => rm(this.directory, { recursive: true, force: true, maxRetries: 3 });
    // Un cache d'outil peut être en lecture seule (modules Go, magasin de paquets) : rendre les dossiers au propriétaire.
    await remove().catch(async () => { await makeWritable(this.directory); await remove(); });
  }
}

/** Un premier `rm` rejeté efface encore : un dossier disparu entre-temps ne compte pas, le second `rm` tranche. */
async function makeWritable(directory: string): Promise<void> {
  await chmod(directory, 0o700).catch(() => {});
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) await makeWritable(join(directory, entry.name));
  }
}
