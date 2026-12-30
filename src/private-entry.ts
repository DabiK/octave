import { linkSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { AgentRunError } from "./agent-run.ts";
import { windowsMove, windowsPrivate } from "./windows-private.ts";

export class UnsafeEntry extends AgentRunError {}

// Codes privés du helper : ni chemin, ni SID, ni texte issu du système dans le diagnostic.
const refusals = new Map<bigint, string>([
  [-10n, "owner is Administrators"], [-11n, "owner is not the current user"], [-12n, "null DACL"],
  [-13n, "unsupported access rule"], [-14n, "access granted to another identity"], [-15n, "missing private inheritance"],
  [-16n, "reparse point"], [-17n, "unexpected file type"], [-18n, "multiple file links"],
  [-19n, "filesystem error"], [-20n, "invalid local path or value"], [-21n, "invalid native argument"],
]);

function check(path: string, directory: boolean, optional: boolean, create: boolean): boolean {
  if (process.platform === "win32") {
    let result: bigint;
    try { result = windowsPrivate(path, directory, create); }
    catch (cause) { throw new UnsafeEntry("Cannot verify Windows private storage. Check the Octave Python installation.", { cause }); }
    if (result === 1n) return true;
    if (result === 0n && optional) return false;
    if (result !== 0n) {
      const reason = result < -1000n && result >= -66535n ? `Win32 error ${-result - 1000n}` : refusals.get(result) ?? "verification failed";
      throw new UnsafeEntry(`Access denied (${reason}). Windows storage must be private, user-owned and free of links, with an inheritable directory ACL.`);
    }
  } else {
    if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry && optional) return false;
    if (entry) {
      if (!(directory ? entry.isDirectory() : entry.isFile()) || entry.isSymbolicLink()
        || !process.getuid || entry.uid !== process.getuid() || (entry.mode & 0o077) !== 0) {
        throw new UnsafeEntry(`Resume denied. ${path} must be private, owned by the current user and free of symbolic links.`);
      }
      return true;
    }
  }
  throw new AgentRunError("Cannot resume. Missing file or directory.");
}

export function privateEntry(path: string, directory: boolean, optional = false): boolean {
  return check(path, directory, optional, false);
}

/** Créer privé dès le départ. Ne jamais « réparer » les droits d'un dossier déjà présent. */
export function ensurePrivateDirectory(path: string): void {
  check(path, true, false, true);
}

/** Le temporaire est supprimé par l'appelant, même si une publication concurrente a gagné. */
export function publishPrivate(source: string, target: string, replace: boolean): void {
  if (process.platform === "win32") windowsMove(source, target, replace);
  else if (replace) renameSync(source, target);
  else linkSync(source, target);
}
