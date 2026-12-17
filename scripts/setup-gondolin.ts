import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Les objets dill d’un fork exigent le même CPython que celui du parent.
const cwd = fileURLToPath(new URL("../", import.meta.url));
if (!existsSync(new URL("../.venv/lib/python3.14/site-packages/dill", import.meta.url))) {
  throw new Error("Lancer npm run setup:python avant npm run setup:gondolin.");
}
const arch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : undefined;
if (!arch || !["darwin", "linux"].includes(process.platform)) throw new Error("Plateforme non prise en charge par Gondolin.");
execFileSync("uv", ["python", "install", "--no-bin", "--install-dir", ".venv/guest", `cpython-3.14.2-linux-${arch}-musl`],
  { cwd, stdio: "inherit" });
execFileSync("gondolin", ["image", "inspect", "alpine-base:latest"], { cwd, stdio: "inherit" });
