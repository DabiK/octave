import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_COMPACT_AT } from "./compaction/service.ts";

/** Choix durables de l'utilisateur, communs à tous ses projets. Aucun secret : les connexions restent dans `auth.json`. */
export interface Preferences { model?: string; effort?: string; /** Seuil du compactage automatique, en jetons. */ compactAt?: number }

const path = (directory: string) => join(directory, "preferences.json");

/** Un fichier absent ou illisible vaut « aucune préférence » : il ne doit jamais empêcher un lancement. */
export function readPreferences(directory: string): Preferences {
  try {
    const data: unknown = JSON.parse(readFileSync(path(directory), "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const { model, effort, compactAt } = data as Record<string, unknown>;
    return { ...(typeof model === "string" && model ? { model } : {}), ...(typeof effort === "string" && effort ? { effort } : {}),
      ...(typeof compactAt === "number" && Number.isSafeInteger(compactAt) && compactAt >= MIN_COMPACT_AT ? { compactAt } : {}) };
  } catch { return {}; }
}

/** Écriture atomique dans le dossier privé des réglages. Une valeur vide retire la préférence. */
export function writePreferences(directory: string, change: Preferences): Preferences {
  const next: Preferences = { ...readPreferences(directory), ...change };
  if (!next.model) delete next.model;
  if (!next.effort) delete next.effort;
  if (!next.compactAt) delete next.compactAt;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `preferences-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path(directory));
  } finally { try { unlinkSync(temporary); } catch { /* Déjà renommé. */ } }
  return next;
}
