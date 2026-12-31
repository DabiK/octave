// Le dossier de travail actuel ne remplace jamais le cwd historique, qui relie les reprises entre elles.
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { publish } from "../execution-store.ts";
import { privateEntry } from "../private-entry.ts";
import { SESSION_ID_PATTERN } from "../session-log.ts";

interface Attachment { folder: string; tip: string }
const FILE = "attachment.json";

/** Encore dans la zone privée : chaque journal sera publié (ou annulé) avec son rattachement local.
 * Un ancêtre peut garder sa sauvegarde d'origine, mais seul le dernier état importé est à reprendre. */
export function attachSessions(root: string, ids: string[], tip: string, folder: string): void {
  if (!ids.includes(tip) || ids.some(id => !SESSION_ID_PATTERN.test(id))) throw new Error("Invalid imported session lineage.");
  for (const id of ids) publish(join(root, id, FILE), { schemaVersion: 1, folder, tip });
}

/** Une marque invalide ne doit pas autoriser une reprise dans un autre projet ni réactiver un ancêtre. */
export function readAttachment(directory: string): Attachment | undefined {
  const path = join(directory, FILE);
  if (!privateEntry(path, false, true)) return;
  let data: Partial<Attachment> & { schemaVersion?: unknown };
  try { data = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Invalid session attachment."); }
  if (data?.schemaVersion !== 1 || typeof data.tip !== "string" || !SESSION_ID_PATTERN.test(data.tip)
    || typeof data.folder !== "string" || !isAbsolute(data.folder) || resolve(data.folder) !== data.folder || data.folder.includes("\0"))
    throw new Error("Invalid session attachment.");
  return { folder: data.folder, tip: data.tip };
}
