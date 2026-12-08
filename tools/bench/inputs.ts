import { createHash } from "node:crypto";
import { lstat, readFile, mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { InputSnapshot } from "./types.ts";

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");
export interface FrozenInput extends InputSnapshot { data: Buffer }
const forbidden = /^(?:\.env(?:\..*)?|auth(?:\..*)?|credentials?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i;

/** Explicit regular files only, no directory traversal, no symlink in any path component. */
export async function freezeInputs(root: string, paths: string[]): Promise<FrozenInput[]> {
  const inputs: FrozenInput[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const full = resolve(root, path);
    const local = relative(root, full);
    if (!local || isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`)) throw new Error("Input must be a file within the source directory");
    const parts = local.split(sep);
    if (parts.some(part => forbidden.test(part) || [".git", ".ssh", ".aws", ".codex", ".claude", ".config"].includes(part))) throw new Error("Secret or configuration input refused");
    let cursor = root;
    for (const part of parts) {
      cursor = join(cursor, part);
      if ((await lstat(cursor)).isSymbolicLink()) throw new Error("Symlink inputs are refused");
    }
    if (!(await lstat(full)).isFile()) throw new Error("Inputs must be explicit regular files");
    if (seen.has(local)) continue;
    seen.add(local);
    const data = await readFile(full);
    inputs.push({ path: local.split(sep).join("/"), sha256: sha256(data), bytes: data.length, data });
  }
  return inputs;
}
export async function copyInputs(inputs: FrozenInput[], destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const input of inputs) {
    const file = join(destination, input.path);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, input.data, { flag: "wx", mode: 0o444 });
  }
}
