import { chatGPTConnection } from "./model-auth.ts";
import { parseEnv } from "node:util";
import { requireSupportedSandbox, sandboxAtStartup, sandboxProfile, type SandboxProfile } from "./child-sandbox.ts";
import { ensurePrivateDirectory } from "./private-entry.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_COMPACT_AT, validWindow, validTarget, type BudgetChoices } from "./context-budget.ts";

/** Choix durables de l'utilisateur, communs à tous ses projets. Aucun secret : les connexions restent dans `auth.json`. */
export interface Preferences extends BudgetChoices { onboarded?: true; childSandbox?: SandboxProfile; model?: string; effort?: string; /** Modèle interrogé par `advise`, ou « off ». */ advisor?: string;
  /** Nouveaux essais d'un appel modèle en erreur passagère (0 : aucun) et attente maximale entre deux essais, en secondes. */
  modelRetries?: number; modelRetryMaxWait?: number;
  /** Modèles favoris (`fournisseur/modèle`), dans l'ordre où ils ont été ajoutés. */ favoriteModels?: string[] }

/** Bornes des réglages de nouvel essai, communes à l'option, à la variable d'environnement et à la préférence. */
export const MAX_MODEL_RETRIES = 10, MAX_MODEL_RETRY_WAIT = 3600;

const path = (directory: string) => join(directory, "preferences.json");

/** Le contenu du fichier, clés inconnues comprises ; vide s'il est absent ou sans contenu. Lève s'il existe mais ne se lit pas. */
function stored(directory: string): Record<string, unknown> {
  let text: string;
  try { text = readFileSync(path(directory), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  const data: unknown = JSON.parse(text.trim() || "{}");
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid preferences.json file.");
  return data as Record<string, unknown>;
}

function known({ onboarded, childSandbox, model, effort, advisor, compactAt, compactTarget, windowChoice, modelRetries, modelRetryMaxWait, favoriteModels }: Record<string, unknown>): Preferences {
  const count = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
  const sandbox = sandboxProfile(childSandbox);
  const favorites = Array.isArray(favoriteModels) ? [...new Set(favoriteModels.filter(item => typeof item === "string" && item))] as string[] : [];
  return { ...(onboarded === true ? { onboarded: true as const } : {}), ...(sandbox ? { childSandbox: sandbox } : {}),
    ...(typeof model === "string" && model ? { model } : {}), ...(typeof effort === "string" && effort ? { effort } : {}),
    ...(typeof advisor === "string" && advisor ? { advisor } : {}),
    ...(validWindow(windowChoice) ? { windowChoice } : {}),
    ...(validTarget(compactTarget) ? { compactTarget } : typeof compactAt === "number" && Number.isSafeInteger(compactAt) && compactAt >= MIN_COMPACT_AT ? { compactAt } : {}),
    ...(count(modelRetries, 0, MAX_MODEL_RETRIES) ? { modelRetries: modelRetries as number } : {}),
    ...(count(modelRetryMaxWait, 1, MAX_MODEL_RETRY_WAIT) ? { modelRetryMaxWait: modelRetryMaxWait as number } : {}),
    ...(favorites.length ? { favoriteModels: favorites } : {}) };
}

type ChatGPTSelection = { connection: string; model: string };
function effective(directory: string, data: Record<string, unknown>): Preferences {
  const preferences = known(data);
  const selection = data.chatGPTSelection as Partial<ChatGPTSelection> | undefined;
  if (selection?.connection && typeof selection.model === "string" && selection.connection === chatGPTConnection(directory))
    preferences.model = selection.model;
  return preferences;
}

/** Un fichier absent ou illisible vaut « aucune préférence » : il ne doit jamais empêcher un lancement. */
export function readPreferences(directory: string): Preferences {
  try { return effective(directory, stored(directory)); } catch { return {}; }
}

/** Le service réutilise parfois un moteur sans lancer de CLI. Vérifier aussi le contexte de l’appelant. */
export function checkConnectionSandbox(settings: string, environment: NodeJS.ProcessEnv, envFile?: string): void {
  if (process.platform !== "win32") return;
  let override = Object.entries(environment).find(([name]) => name.toUpperCase() === "OCTAVE_CHILD_SANDBOX")?.[1];
  if (override === undefined && envFile && existsSync(envFile)) {
    const file = parseEnv(readFileSync(envFile, "utf8"));
    override = Object.entries(file).find(([name]) => name.toUpperCase() === "OCTAVE_CHILD_SANDBOX")?.[1];
  }
  requireSupportedSandbox(sandboxAtStartup(override, readPreferences(settings).childSandbox).session);
}

/**
 * Écriture atomique dans le dossier privé des réglages. Une valeur vide retire la préférence, le reste du fichier est gardé tel quel :
 * un moteur ancien n'efface pas les réglages d'un plus récent. Lève plutôt que de remplacer un fichier illisible, modifié à la main.
 */
export function writePreferences(directory: string, change: Preferences, selection?: ChatGPTSelection): Preferences {
  if (process.platform === "win32") ensurePrivateDirectory(directory);
  const next: Record<string, unknown> = { ...stored(directory), ...change };
  // Le modèle ordinaire reste le repli sûr, y compris pour un lecteur ancien. Un choix manuel délie la présélection.
  if (selection) next.chatGPTSelection = selection;
  else if (Object.hasOwn(change, "model")) delete next.chatGPTSelection;
  if (change.compactTarget !== undefined) delete next.compactAt;
  if (change.compactAt !== undefined) delete next.compactTarget;
  for (const [name, value] of Object.entries(change)) if (Array.isArray(value) ? !value.length : !value && !(name === "modelRetries" && value === 0)) delete next[name];
  if (process.platform !== "win32") mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `preferences-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path(directory));
  } finally { try { unlinkSync(temporary); } catch { /* Déjà renommé. */ } }
  return effective(directory, next);
}
