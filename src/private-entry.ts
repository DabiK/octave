import { lstatSync } from "node:fs";
import { AgentRunError } from "./agent-run.ts";

export class UnsafeEntry extends AgentRunError {}
export function privateEntry(path: string, directory: boolean, optional = false): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry && optional) return false;
  if (!entry) throw new AgentRunError("Cannot resume. Missing file or directory.");
  if (!(directory ? entry.isDirectory() : entry.isFile()) || entry.isSymbolicLink()
    || !process.getuid || entry.uid !== process.getuid() || (entry.mode & 0o077) !== 0) {
    throw new UnsafeEntry(`Resume denied. ${path} must be private, owned by the current user and free of symbolic links.`);
  }
  return true;
}
