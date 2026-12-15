// Mises en forme partagées par les vues. Fonctions pures.

/** Durée lisible en français : « 0,8 s », « 12 s », « 3 min 40 », « 1 h 05 ». */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 10_000) return `${(Math.round(ms / 100) / 10).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, "0")}`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}

/** Écart entre deux horodatages du journal, `undefined` s'ils sont illisibles. */
export function elapsed(from: string, to: string | number | undefined): number | undefined {
  const start = Date.parse(from), end = typeof to === "number" ? to : to === undefined ? NaN : Date.parse(to);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : undefined;
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("fr-FR")} ${count > 1 ? many : one}`;

/** Dernier segment d'un chemin, pour nommer le dossier de travail sans l'afficher en entier. */
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

/** Brouillon rendu après un envoi manqué : le message revient, suivi de ce qui a été écrit pendant l'attente. */
export function restoredDraft(message: string, typed: string): string {
  return typed.trim() ? `${message}\n${typed}` : message;
}

/** Taille lisible tirée de l'aperçu borné du moteur (« <14 éléments> … »), sinon rien : la page n'invente pas de mesure. */
export function sizeOf(type: string, preview: string): string {
  const match = /^<(\d+) éléments/.exec(preview);
  if (!match) return "";
  const count = Number(match[1]), plural = count > 1 ? "s" : "";
  return type === "dict" ? `${count} clé${plural}` : `${count} élément${plural}`;
}

/** Le moteur n'ouvre pas les objets (modules, fonctions, classes) : il n'en connaît que le nom. */
export const OPAQUE_TYPE = "objet personnalisé/module/fonction";
