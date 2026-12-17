// Lignée d'une session reprise : les journaux des sessions dont elle continue la conversation, relus sans moteur.
// Chaque reprise ouvre un nouveau journal ; la page les met bout à bout pour montrer une seule conversation.
import type { Journal } from "../protocol/launcher.ts";
import { replayJournal } from "./journal.ts";
import type { AppState } from "./state.ts";

/** Reprises relues au plus : au-delà, le fil plus ancien reste dans les sessions passées. */
export const LINEAGE_LIMIT = 32;

/** `journals` : du plus ancien au plus récent. `missing` : pourquoi le fil s'arrête avant la session d'origine. */
export interface Lineage { journals: Journal[]; missing?: string }

/**
 * Relit `from`, puis la session qu'elle a reprise, et ainsi de suite jusqu'à la session d'origine.
 * `self` : la session qui continue la lignée, jamais relue comme son propre ancêtre.
 */
export async function loadLineage(read: (sessionId: string) => Promise<Journal>, from: string | undefined, limit = LINEAGE_LIMIT, self?: string): Promise<Lineage> {
  const journals: Journal[] = [], seen = new Set<string>(self ? [self] : []);
  let next = from, missing: string | undefined;
  while (next !== undefined && !seen.has(next)) {
    if (journals.length >= limit) { missing = `Fil plus ancien non relu : plus de ${limit} reprises.`; break; }
    seen.add(next);
    try {
      const journal = await read(next);
      journals.unshift(journal);
      next = journal.session.resumedFrom;
    } catch (cause) {
      // Une coupure réseau donne un message du navigateur, en anglais : seul le refus du lanceur est cité.
      missing = `Fil plus ancien indisponible : ${cause instanceof TypeError ? "lanceur injoignable." : cause instanceof Error && cause.message ? cause.message : "journal illisible."}`;
      break;
    }
  }
  return { journals, ...(missing ? { missing } : {}) };
}

/** Fil d'une session dont une autre continue la conversation, relu dans son journal. */
export interface HistorySegment { id: string; state: AppState; truncated: boolean }

/** Fils de la lignée, prêts à afficher au-dessus de celui de la session qui la continue. */
export function historySegments(lineage: Lineage): HistorySegment[] {
  return lineage.journals.map(journal => ({ id: journal.session.id, state: replayJournal(journal.session.id, journal.session.model, journal.events), truncated: journal.truncated }));
}

/** Titre de la conversation : le premier message de la plus ancienne session relue qui en a un. */
export function lineageTitle(lineage: Lineage): string | undefined {
  return lineage.journals.find(journal => journal.session.title)?.session.title;
}
