import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { childSandbox, type SandboxProfile } from "../child-sandbox.ts";
import { PythonRuntime, type CellResult } from "../python-runtime.ts";
import { gondolinPaths } from "./gondolin-paths.ts";
import { localKernel, localKernelRoot as root } from "./local-kernel.ts";

const imageName = "alpine-base:latest";
const runner = "@earendil-works/gondolin-krun-runner-darwin-arm64";
const uvHelp = "Install uv (https://docs.astral.sh/uv/) and restart Octave.";
/** Une cellule bloquée ne laisse pas la page attendre sans fin : 30 s de démarrage de VM, puis la cellule. */
const TEST_MS = 90_000;
/** Délai entre SIGTERM et SIGKILL quand une préparation est annulée. */
const KILL_MS = 5_000;
/** Fin de stderr gardée pour expliquer l'échec d'une commande à la page, et taille maximale d'un message d'échec. */
const STDERR_CHARS = 2_000, MESSAGE_CHARS = 2_500;
const clip = (text: string) => text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)}…` : text;

export interface SandboxCheck { id: string; label: string; ok: boolean; detail?: string }
export type SandboxResult = { ok: true; launchMs: number; readyMs: number } | { ok: false; error: string };
export interface GondolinSetup {
  status(): Promise<SandboxCheck[]>;
  prepare(signal: AbortSignal, onProgress: (message: string) => void): Promise<void>;
  test(profile: SandboxProfile, signal: AbortSignal): Promise<SandboxResult>;
}

export interface SetupDependencies {
  platform: string;
  arch: string;
  exists(path: string): boolean;
  executable(name: string): string | undefined;
  image(arch: "aarch64" | "x86_64"): Promise<string | undefined>;
  run(file: string, args: string[], options: { cwd: string; signal: AbortSignal }): Promise<void>;
  /** Délai total d'un test, démarrage compris. */
  testTimeoutMs: number;
  start(profile: SandboxProfile, cwd: string, signal: AbortSignal): Promise<{
    startup: PythonRuntime["startup"];
    execute(code: string, signal: AbortSignal): Promise<Pick<CellResult, "status" | "error">>;
    close(): Promise<void>;
  }>;
}

const host: SetupDependencies = {
  platform: process.platform, arch: process.arch, exists: existsSync,
  executable(name) {
    const paths = isAbsolute(name) ? [name] : (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map(dir => join(dir, name));
    return paths.find(path => {
      try { accessSync(path, constants.X_OK); return true; } catch { return false; }
    });
  },
  async image(arch) {
    // Le SDK accepte aussi un chemin relatif comme sélecteur. Ne jamais sonder le projet ouvert.
    const { listImageRefs, getImageObjectDirectory, resolveImageSelector } = await import("@earendil-works/gondolin");
    const id = listImageRefs().find(ref => ref.reference === imageName)?.targets[arch];
    if (!id) return;
    const image = resolveImageSelector(getImageObjectDirectory(id));
    return image.arch === arch ? image.assetDir : undefined;
  },
  run: runCommand,
  testTimeoutMs: TEST_MS,
  async start(profile, cwd, signal) {
    // Aucun chemin imposé : l'essai résout l'image et le moteur de VM comme un vrai enfant de ce moteur.
    const launcher = await childSandbox(profile) ?? localKernel;
    return PythonRuntime.start(undefined, undefined, cwd, undefined, {
      kernel: { launcher, launch: { agentId: "sandbox-test", kind: "spawn", signal } },
    });
  },
};

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Commande de préparation : sortie standard ignorée, fin de stderr gardée pour l'erreur.
 * Annulée, elle reçoit SIGTERM puis SIGKILL ; la promesse attend la sortie effective du processus.
 */
export function runCommand(file: string, args: string[], { cwd, signal }: { cwd: string; signal: AbortSignal }): Promise<void> {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "", kill: NodeJS.Timeout | undefined;
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-STDERR_CHARS); });
    const cancel = () => { child.kill("SIGTERM"); kill = setTimeout(() => child.kill("SIGKILL"), KILL_MS); };
    signal.addEventListener("abort", cancel, { once: true });
    const done = (error?: Error) => { signal.removeEventListener("abort", cancel); clearTimeout(kill); if (error) reject(error); else resolve(); };
    child.once("error", done);
    child.once("close", (code, killed) => {
      if (code === 0) done();
      else done(new Error(`${basename(file)} failed (${code === null ? `signal ${killed}` : `code ${code}`})${stderr.trim() ? `: ${stderr.trim()}` : "."}`));
    });
  });
}

export function createGondolinSetup(dependencies: Partial<SetupDependencies> = {}): GondolinSetup {
  const deps = { ...host, ...dependencies };
  const paths = gondolinPaths(deps.arch, deps.platform);
  const supported = ["linux", "darwin"].includes(deps.platform) && ["arm64", "x64"].includes(deps.arch);
  const krun = deps.platform === "darwin" && deps.arch === "arm64";
  const vmm = krun ? join(root, "node_modules", runner, "bin/gondolin-krun-runner") : `qemu-system-${paths.arch}`;
  let preparing = false;

  function prerequisites(): SandboxCheck[] {
    return [
      { id: "platform", label: "Supported platform", ok: supported, detail: "Requires macOS or Linux on ARM64 or x86-64." },
      { id: "project", label: "Project Python (dill)", ok: deps.exists(paths.dill), detail: "Run npm run setup:python." },
    ];
  }
  async function diagnose() {
    if (deps.platform === "win32") return [...prerequisites(),
      { id: "uv", label: "uv for setup", ok: !!deps.executable("uv.exe"), detail: uvHelp }];
    const image = await deps.image(paths.arch).catch(() => undefined);
    const executable = deps.executable(vmm);
    const checks: SandboxCheck[] = [
      ...prerequisites(),
      { id: "guest", label: "Guest Linux Python", ok: deps.exists(join(paths.guest, "bin/python3")) },
      { id: "image", label: `Alpine image (${imageName})`, ok: !!image },
      { id: "vmm", label: krun ? "VM runtime (krun)" : "VM runtime (QEMU)", ok: !!executable,
        detail: krun ? `Install the ${runner} package.` : `Install QEMU with ${vmm}.` },
      { id: "uv", label: "uv for setup", ok: !!deps.executable("uv"), detail: uvHelp },
    ];
    return checks;
  }
  return {
    async status() { return diagnose(); },
    async prepare(signal, onProgress) {
      if (preparing) throw new Error("Setup is already in progress.");
      preparing = true;
      let step = "Prerequisites";
      try {
        signal.throwIfAborted();
        const missing = prerequisites().find(check => !check.ok);
        if (missing) throw new Error(missing.detail);
        step = "Guest Linux Python";
        onProgress(step + "…");
        const uv = deps.executable("uv");
        if (!uv) throw new Error(uvHelp);
        await deps.run(uv, ["python", "install", "--no-bin", "--install-dir", ".venv/guest", paths.python], { cwd: root, signal });
        signal.throwIfAborted();
        step = "Alpine image";
        onProgress(step + "…");
        await deps.run(join(root, "node_modules/.bin/gondolin"), ["image", "inspect", imageName], { cwd: root, signal });
        signal.throwIfAborted();
        if (!await deps.image(paths.arch)) throw new Error(`Image unavailable for ${paths.arch}.`);
        signal.throwIfAborted();
      } catch (error) {
        if (signal.aborted) throw new Error("Setup canceled.");
        throw new Error(`${step}: ${clip(message(error))}`, { cause: error });
      } finally { preparing = false; }
    },
    async test(profile, cancel) {
      const timeout = AbortSignal.timeout(deps.testTimeoutMs), signal = AbortSignal.any([cancel, timeout]);
      try {
        signal.throwIfAborted();
        const checks = profile === "local" ? [] : await diagnose();
        const missing = checks.find(check => !check.ok && check.id !== "uv");
        if (missing) throw new Error(`${missing.label}: ${missing.detail ?? "run setup."}`);
        signal.throwIfAborted();
        const cwd = await mkdtemp(join(tmpdir(), "octave-sandbox-"));
        try {
          const runtime = await deps.start(profile, cwd, signal);
          try {
            const result = await runtime.execute("assert 1 + 1 == 2", signal);
            if (result.status !== "ok") throw new Error(result.error?.evalue || result.error?.ename || "Test cell failed.");
            return { ok: true, ...runtime.startup };
          } finally { await runtime.close(); }
        } finally { await rm(cwd, { force: true, recursive: true }); }
      } catch (error) {
        return { ok: false, error: cancel.aborted ? "Test canceled." : timeout.aborted ? `Test timed out after ${(deps.testTimeoutMs / 1000).toLocaleString("en-US")} s.` : clip(message(error)) };
      }
    },
  };
}
