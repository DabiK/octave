// Page object des sous-agents : leurs lignes dans la barre latérale, leurs délégations et remises dans le fil,
// la conversation d'un worker ouverte depuis la barre latérale, et la ligne de nouvel essai du fournisseur.
import type { Locator, Page } from "playwright";
import type { OctavePage } from "./octave-page.ts";

export class AgentsView {
  readonly page: Page;
  private readonly app: OctavePage;

  constructor(app: OctavePage) {
    this.app = app;
    this.page = app.page;
  }

  /** Ligne d'un agent dans la barre latérale, sous la session. */
  row(name: string): Locator { return this.app.sidebar.agent(name); }

  /** État affiché à droite de la ligne : « 1 cellule », « en cours », « terminé », « échec »… Un morceau du nom du bouton, d'où la classe. */
  rowState(name: string): Locator { return this.row(name).locator(".nav-state"); }

  /** Noms des agents dans l'ordre de la barre latérale : des morceaux du nom de chaque bouton, d'où la classe. */
  get rowNames(): Locator { return this.app.sidebar.agentLists.getByRole("listitem").locator(".ellipsis"); }

  /** Retrait de la ligne, en pixels : un agent délégué par un worker est plus en retrait que lui. */
  async indent(name: string): Promise<number> {
    return this.row(name).evaluate(element => parseFloat(getComputedStyle(element).paddingLeft));
  }

  /** Ligne repliable du fil : « A délégué à revue-contrat » ou « A ouvert la branche essai-parseur », avec le modèle. */
  delegation(name: string, kind: "délégation" | "branche" = "délégation"): Locator {
    const label = kind === "branche" ? `A ouvert la branche ${name}` : `A délégué à ${name}`;
    return this.app.thread.root.getByRole("button", { name: new RegExp(`^${escape(label)}(\\s|$)`) });
  }

  /** Carte de remise d'un agent dans le fil, article « Remise de … » : « revue-contrat a terminé », « ouvrier a échoué »… */
  handoff(name: string): Locator { return this.app.thread.root.getByRole("article", { name: `Remise de ${name}`, exact: true }); }

  /** Consigne reçue par un worker, en tête de sa conversation : elle s'affiche comme un message, mais s'annonce autrement. */
  instruction(text: string): Locator { return this.app.thread.root.getByRole("article", { name: "Consigne", exact: true }).filter({ hasText: text }); }

  /** Entrées du fil affiché, dans l'ordre : messages, cellules, délégations, remises, réponses. Elles n'ont pas de rôle
   * commun : seule leur place d'enfant direct du fil les désigne toutes. */
  get entries(): Locator { return this.app.thread.root.locator(":scope > *"); }

  /** Titre de la page : « session › worker » pendant la lecture d'une conversation de worker. */
  get title(): Locator { return this.page.getByRole("heading", { level: 1 }); }

  /** Bandeau qui remplace la saisie dans la conversation d'un worker. */
  workerBar(name: string): Locator { return this.page.getByText(new RegExp(`^Conversation de ${escape(name)}\\. Il reçoit ses consignes`)); }

  get backToSession(): Locator { return this.page.getByRole("button", { name: "Revenir à la session", exact: true }); }

  /** Ligne d'activité en bas du fil : « Réflexion… » pour la session, « ouvrier travaille… » pour un worker. */
  activityLine(text: string): Locator {
    return text === "Réflexion…" ? this.app.thread.thinking : this.app.thread.root.getByText(text, { exact: true });
  }

  /** Ligne d'attente d'un nouvel essai, en bas du fil de l'agent concerné. */
  get retryNotice(): Locator { return this.app.thread.root.getByRole("status").filter({ hasText: /^Nouvel essai / }); }
}

function escape(text: string): string { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
