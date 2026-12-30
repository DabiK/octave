import { join } from "node:path";
import { localKernelRoot as root } from "./local-kernel.ts";

/** Les copies dill d’un fork exigent le même CPython que celui du parent. */
export function gondolinPaths(architecture: string, platform: string = process.platform) {
  const arch = architecture === "arm64" ? "aarch64" : "x86_64";
  const python = `cpython-3.14.2-linux-${arch}-musl`;
  return { arch, python, guest: join(root, ".venv/guest", python),
    dill: join(root, platform === "win32" ? ".venv/Lib/site-packages/dill" : ".venv/lib/python3.14/site-packages/dill"), harness: join(root, "python") } as const;
}
