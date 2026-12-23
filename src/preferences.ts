import { isSandboxProfile, sandboxProfile, type SandboxProfile } from "./child-sandbox.ts";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_COMPACT_AT } from "./compaction/service.ts";

/** Choix durables de l'utilisateur, communs à tous ses projets. Aucun secret : les connexions restent dans `auth.json`. */
export interface Preferences { childSandbox?: SandboxProfile; model?: string; effort?: string; /** Modèle interrogé par `advise`, ou « off ». */ advisor?: string; /** Seuil du compactage automatique, en jetons. */ compactAt?: number;
  /** Nouveaux essais d'un appel modèle en erreur passagère (0 : aucun) et attente maximale entre deux essais, en secondes. */
  modelRetries?: number; modelRetryMaxWait?: number;
  /** Modèles favoris (`fournisseur/modèle`), dans l'ordre où ils ont été ajoutés. */ favoriteModels?: string[] }

/** Bornes des réglages de nouvel essai, communes à l'option, à la variable d'environnement et à la préférence. */
export const MAX_MODEL_RETRIES = 10, MAX_MODEL_RETRY_WAIT = 3600;

const path = (directory: string) => join(directory, "preferences.json");

/** Un fichier absent ou illisible vaut « aucune préférence » : il ne doit jamais empêcher un lancement. */
export function readPreferences(directory: string): Preferences {
  try {
    const data: unknown = JSON.parse(readFileSync(path(directory), "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const { childSandbox, model, effort, advisor, compactAt, modelRetries, modelRetryMaxWait, favoriteModels } = data as Record<string, unknown>;
    const count = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
    const sandbox = sandboxProfile(childSandbox);
    const favorites = Array.isArray(favoriteModels) ? [...new Set(favoriteModels.filter(item => typeof item === "string" && item))] as string[] : [];
    return { ...(sandbox ? { childSandbox: sandbox } : {}),
      ...(typeof model === "string" && model ? { model } : {}), ...(typeof effort === "string" && effort ? { effort } : {}),
      ...(typeof advisor === "string" && advisor ? { advisor } : {}),
      ...(typeof compactAt === "number" && Number.isSafeInteger(compactAt) && compactAt >= MIN_COMPACT_AT ? { compactAt } : {}),
      ...(count(modelRetries, 0, MAX_MODEL_RETRIES) ? { modelRetries: modelRetries as number } : {}),
      ...(count(modelRetryMaxWait, 1, MAX_MODEL_RETRY_WAIT) ? { modelRetryMaxWait: modelRetryMaxWait as number } : {}),
      ...(favorites.length ? { favoriteModels: favorites } : {}) };
  } catch { return {}; }
}

/** Écriture atomique dans le dossier privé des réglages. Une valeur vide retire la préférence. */
export function writePreferences(directory: string, change: Preferences): Preferences {
  const next: Preferences = { ...readPreferences(directory), ...change };
  if (!isSandboxProfile(next.childSandbox)) delete next.childSandbox;
  if (!next.model) delete next.model;
  if (!next.effort) delete next.effort;
  if (!next.advisor) delete next.advisor;
  if (!next.compactAt) delete next.compactAt;
  if (next.modelRetries === undefined) delete next.modelRetries;
  if (!next.modelRetryMaxWait) delete next.modelRetryMaxWait;
  if (!next.favoriteModels?.length) delete next.favoriteModels;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `preferences-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path(directory));
  } finally { try { unlinkSync(temporary); } catch { /* Déjà renommé. */ } }
  return next;
}
