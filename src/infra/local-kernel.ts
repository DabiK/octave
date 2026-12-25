import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { kernelEnvironment } from "../kernel-environment.ts";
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
      child = spawn(join(localKernelRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
        ["-P", "-s", "-m", "rlm.repl"], { cwd, env: environment.env, stdio: ["pipe", "pipe", "pipe"] });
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
        if (existsSync(environment.env.OCTAVE_PLAYWRIGHT_HOME!)) {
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
    return Object.assign(child, { closed });
  },
};
