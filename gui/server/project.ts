import { projectPython } from "../../src/infra/platform.ts";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { projectChanges, projectDiff } from "./project-git.ts";

const python = projectPython(fileURLToPath(new URL("../../", import.meta.url)));
const script = fileURLToPath(new URL("./project-files.py", import.meta.url));

export async function projectRequest(folder: string, fields: Record<string, unknown>): Promise<unknown> {
  const { op, path, text, version, staged } = fields;
  if (op === "changes") return projectChanges(folder);
  if (typeof path !== "string" || path.length > 4096) throw new Error("Invalid path.");
  if (op === "diff" && typeof staged === "boolean") return projectDiff(folder, path, staged);
  if (op !== "list" && op !== "read" && !(op === "save" && typeof text === "string" && typeof version === "string")) {
    throw new Error("Invalid file request.");
  }
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("File or folder unavailable."));
    const child = execFile(python, ["-ISB", "-X", "utf8", script, folder], { windowsHide: true, env: { SYSTEMROOT: process.env.SYSTEMROOT }, timeout: 6000, maxBuffer: 7 * 1024 * 1024 }, (error, output) => {
      if (error) return fail();
      try {
        const result = JSON.parse(output);
        if (result.error) reject(new Error(result.error));
        else resolve(result);
      } catch { fail(); }
    });
    child.stdin!.on("error", fail).end(JSON.stringify({ op, path, text, version }));
  });
}
