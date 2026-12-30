import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { kernelEnvironment } from "../kernel-environment.ts";
import { killWindowsTree } from "./kill-windows-tree.ts";
import { projectPython } from "./platform.ts";
import type { KernelLauncher } from "../ports/kernel.ts";

export const localKernelRoot = fileURLToPath(new URL(
  existsSync(new URL("../../package.json", import.meta.url)) ? "../../" : "../../../", import.meta.url,
));

export const localKernel: KernelLauncher = {
  async start({ cwd, signal, sessionId }) {
    signal?.throwIfAborted();
    const binDir = join(localKernelRoot, "scripts/bin");
    const environment = kernelEnvironment(join(localKernelRoot, "python"), binDir, process.env, sessionId);
    let child;
    try {
      child = spawn(projectPython(localKernelRoot),
        ["-P", "-s", "-m", "rlm.repl"], { cwd, env: environment.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      await environment.dispose();
      throw error;
    }

    // Même si spawn échoue de façon asynchrone, attendre close avant de libérer l’environnement.
    let failure: Error | undefined;
    child.on("error", error => { failure ??= error; });
    // Un enfant os.fork() garde une copie des tubes : sans borne, close attendrait sa fin et la mort de Python passerait
    // inaperçue. setImmediate laisse la boucle lire une dernière fois ce que Python avait écrit, même après un blocage.
    child.once("exit", () => {
      const bound = setTimeout(() => setImmediate(() => { child.stdout.destroy(); child.stderr.destroy(); }), 1_000);
      child.once("close", () => clearTimeout(bound));
    });
    const closed = new Promise<void>(resolve => child.once("close", () => resolve())).then(async () => {
      try {
        // Le daemon de la CLI est détaché de Bash. Fermer uniquement la session de ce Python.
        // Sous Windows le Job Object du navigateur se ferme avec le kernel.
        if (process.platform !== "win32" && existsSync(environment.env.OCTAVE_PLAYWRIGHT_HOME!)) {
          await new Promise<void>(done => execFile(join(binDir, "playwright-cli"), ["close"],
            { cwd, env: environment.env, timeout: 3000 }, () => done()));
        }
      } finally {
        await environment.dispose(child.pid);
      }
      if (failure) throw failure;
    });
    try { await once(child, "spawn"); }
    catch (error) { await closed; throw error; }
    if (process.platform !== "win32") return Object.assign(child, { closed });
    const kill = child.kill.bind(child);
    return Object.assign(child, { closed, kill(signal: NodeJS.Signals) {
      if (child.exitCode !== null || child.signalCode !== null) return false;
      return (child.pid && killWindowsTree(child.pid)) || kill(signal);
    } });
  },
};
