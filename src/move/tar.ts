import { spawn } from "node:child_process";

// Le tar de macOS et celui de Linux : noms en UTF-8, sans fichiers « ._ » ni attributs propres à macOS.
const environment = () => ({ ...process.env, COPYFILE_DISABLE: "1", LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8" });

/** Archive de ces chemins, relatifs à `root`. Un dossier nommé part seul, sans son contenu. */
export function pack(root: string, paths: readonly string[], signal?: AbortSignal) {
  const child = spawn("tar", ["--no-xattrs", ...(process.platform === "darwin" ? ["--no-mac-metadata"] : []), "--no-recursion", "-cf", "-", "-C", root, "--null", "-T", "-"],
    { env: environment(), signal, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => { /* Le code de sortie de tar fait foi. */ });
  // « ./ » : un nom qui commence par un tiret n'est jamais une option.
  child.stdin.end(paths.map(path => `./${path}\0`).join(""));
  return child;
}

/** Extrait l'archive reçue dans `root`, avec ses droits et toujours au nom de cet utilisateur, même pour root. */
export function unpack(root: string) {
  return spawn("tar", ["-xpf", "-", "--no-same-owner", "-C", root], { env: environment(), stdio: ["pipe", "pipe", "pipe"] });
}
