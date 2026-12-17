// Garde des messages qu'un cadre de widget envoie à la page : débit, taille, brouillon.
// Fonctions pures, testées hors navigateur ; la vue Widget les applique à chaque message.

export const WIDGET_SUBSCRIPTIONS = 16;
export const DRAFT_INTERVAL_MS = 2000;
export const EMIT_JSON_CHARS = 16_384;

/** Fenêtre glissante d'une seconde : les instants à garder, ou undefined quand le message dépasse le débit. */
export function withinRate(times: readonly number[], now: number, perSecond: number): number[] | undefined {
  const recent = times.filter(at => now - at < 1000);
  return recent.length >= perSecond ? undefined : [...recent, now];
}

/** Un brouillon suit un geste dans le widget (geste récent, focus dans son cadre), au plus un toutes les 2 s ; sinon le motif du refus. */
export function draftRefusal(text: unknown, gesture: boolean, lastAt: number, now: number): string | undefined {
  if (typeof text !== "string" || !text.trim()) return "Brouillon vide ignoré.";
  if (!gesture) return "Brouillon ignoré : il doit suivre un clic ou une touche dans le widget.";
  if (now - lastAt < DRAFT_INTERVAL_MS) return "Brouillon ignoré : un toutes les 2 secondes au plus.";
  return undefined;
}

/** La valeur d'un événement est du JSON de 16 Kio au plus, contrôlé ici même si le cadre contourne son kit. */
export function emitRefusal(value: unknown): string | undefined {
  let json: string | undefined;
  try { json = JSON.stringify(value ?? null); } catch { json = undefined; }
  if (json === undefined) return "Événement ignoré : valeur non JSON.";
  return json.length > EMIT_JSON_CHARS ? "Événement ignoré : 16 Kio au plus." : undefined;
}

/** Une proposition remplit une zone de saisie vide ; sinon elle attend que la personne choisisse de la reprendre. */
export function placeProposal(typed: string, proposed: string): { fill: string } | { offer: string } {
  return typed.trim() ? { offer: proposed } : { fill: proposed };
}
