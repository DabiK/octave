import type { Reminder } from "../protocol/frames.ts";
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

/** Catégories d'échec du fournisseur, comme `FAILURE_LABELS` du moteur. */
export const FAILURE_LABELS: Record<string, string> = {
  rate_limit: "limite de débit", server: "erreur du serveur", network: "réseau ou flux interrompu", timeout: "délai dépassé",
  auth: "accès refusé", quota: "quota ou abonnement épuisé", invalid_request: "requête refusée", context_overflow: "contexte trop long",
  unknown: "erreur non classée",
};

/** « Nouvel essai 2/3 dans 4 s · limite de débit (429) ». */
export function retryNotice(retry: { attempt: number; maxRetries: number; delayMs: number; category: string; status?: number }): string {
  const label = FAILURE_LABELS[retry.category] ?? FAILURE_LABELS.unknown!;
  return `Nouvel essai ${retry.attempt}/${retry.maxRetries} dans ${formatDuration(retry.delayMs)} · ${label}${retry.status ? ` (${retry.status})` : ""}`;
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

/** Échéance d'un rappel, dite avec les seules données du moteur. */
export function reminderDue(reminder: Reminder): string {
  if (reminder.kind === "finish") return "avant la remise";
  if (reminder.kind === "calls" && reminder.calls !== undefined) return `dans ${reminder.calls} appel${reminder.calls > 1 ? "s" : ""} au modèle`;
  if (reminder.kind === "change") return reminder.space ? `au changement de ${reminder.space}${reminder.lot ? ` · ${reminder.lot}` : ""}` : "au changement d’un espace";
  if (reminder.kind === "minutes" && reminder.minutes !== undefined) {
    const minutes = Math.ceil(reminder.minutes);
    return `${minutes ? `dans ${minutes} min` : "imminent"}${reminder.remaining && reminder.remaining > 1 ? ` · ${reminder.remaining} fois` : ""}`;
  }
  return reminder.kind;
}

export function ago(at: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (!Number.isFinite(seconds)) return "";
  return seconds < 60 ? "à l’instant" : seconds < 3600 ? `il y a ${Math.floor(seconds / 60)} min`
    : seconds < 86_400 ? `il y a ${Math.floor(seconds / 3600)} h` : `il y a ${plural(Math.floor(seconds / 86_400), "jour")}`;
}


export interface PatchLine { kind: "add" | "remove" | "context" | "hunk"; text: string }
export interface PatchFile { path: string; added: number; removed: number; binary: boolean; lines: PatchLine[] }

/** Chemin tel que Git l'écrit : entre guillemets avec échappements C quand il n'est pas en ASCII simple. */
function gitPath(raw: string): string {
  if (!raw.startsWith("\"")) return raw;
  const bytes: number[] = [];
  for (let index = 1; index < raw.length - 1; index++) {
    const char = raw[index]!;
    if (char !== "\\") { bytes.push(...new TextEncoder().encode(char)); continue; }
    const next = raw[++index]!;
    if (/[0-7]/.test(next)) { bytes.push(parseInt(raw.slice(index, index + 3), 8)); index += 2; }
    else bytes.push(({ n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, a: 7 } as Record<string, number>)[next] ?? next.charCodeAt(0));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Chemin d'un en-tête `diff --git a/X b/X` (sans renommage, X est le même des deux côtés). */
function headerPath(rest: string): string {
  if (rest.startsWith("\"")) {
    const end = rest.indexOf("\" ", 1);
    return gitPath(rest.slice(0, end + 1)).replace(/^a\//, "");
  }
  const length = (rest.length - 5) / 2;
  return Number.isInteger(length) && length > 0 ? rest.slice(2, 2 + length) : rest.replace(/^a\//, "").split(" b/")[0]!;
}

/** Découpe un diff Git unifié en fichiers, avec leurs lignes ajoutées et retirées. Rien n'est déduit au-delà du texte. */
export function parsePatch(patch: string): PatchFile[] {
  const files: PatchFile[] = [];
  let file: PatchFile | undefined, inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) { file = { path: headerPath(line.slice(11)), added: 0, removed: 0, binary: false, lines: [] }; files.push(file); inHunk = false; continue; }
    if (!file) continue;
    if (!inHunk && line.startsWith("+++ ") && line !== "+++ /dev/null") { file.path = gitPath(line.slice(4)).replace(/^b\//, ""); continue; }
    if (line.startsWith("@@")) { inHunk = true; file.lines.push({ kind: "hunk", text: line }); continue; }
    if (!inHunk) { if (line.startsWith("GIT binary patch") || line.startsWith("Binary files")) file.binary = true; continue; }
    if (line.startsWith("+")) { file.added++; file.lines.push({ kind: "add", text: line.slice(1) }); }
    else if (line.startsWith("-")) { file.removed++; file.lines.push({ kind: "remove", text: line.slice(1) }); }
    else if (line.startsWith(" ")) file.lines.push({ kind: "context", text: line.slice(1) });
    else if (line.startsWith("GIT binary patch")) { file.binary = true; inHunk = false; }
  }
  return files;
}
