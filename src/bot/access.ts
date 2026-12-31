// Les profils du service sont privés. Une copie de bot.db, y compris son journal, ne contient pas
// les nouveaux jetons. Ceci n'isole pas les programmes exécutés par le même utilisateur du système.
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentRunError } from "../agent-run.ts";
import { ensurePrivateDirectory, privateEntry, publishPrivate } from "../private-entry.ts";
import type { BotStore } from "./store.ts";

const failure = () => new AgentRunError("Private connection storage is unavailable. Reconnect in Channels.");
function path(store: Pick<BotStore, "directory">, ref: string) {
  if (!/^[0-9a-f-]{36}$/.test(ref)) throw failure();
  const folder = join(store.directory, "access");
  privateEntry(folder, true);
  return join(folder, ref);
}
export function keepAccess(store: Pick<BotStore, "directory">, secret: string): string {
  try {
    ensurePrivateDirectory(join(store.directory, "access"));
    const ref = randomUUID(), target = path(store, ref), temp = target + ".new";
    try {
      writeFileSync(temp, secret, { flag: "wx", mode: 0o600, flush: true });
      publishPrivate(temp, target, false);
    } finally { rmSync(temp, { force: true }); }
    return ref;
  } catch { throw failure(); }
}
export function access(store: Pick<BotStore, "directory">, ref: string): string {
  try {
    const file = path(store, ref);
    privateEntry(file, false);
    return readFileSync(file, "utf8");
  } catch { throw failure(); }
}
export function forgetAccess(store: Pick<BotStore, "directory">, ref: string): void {
  try { rmSync(path(store, ref), { force: true }); } catch { throw failure(); }
}
