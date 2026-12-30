import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

export function projectPython(root: string): string {
  return join(root, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
}

/** Sous Windows, CreateProcess peut chercher git.exe dans le projet avant le PATH. */
export function gitExecutable(): string {
  if (process.platform !== "win32") return "git";
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const file = join(folder, "git.exe");
    if (existsSync(file)) return file;
  }
  throw new Error("Git for Windows not found in PATH.");
}
