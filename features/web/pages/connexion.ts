// Page object de l'état de la connexion : bandeau, saisie hors ligne ou en attente d'accusé, vues en panne.
// Prolonge la page racine et sa zone de saisie sans les modifier.
import type { Locator } from "playwright";
import type { OctavePage } from "./octave-page.ts";

export class ConnectionView {
  readonly app: OctavePage;

  constructor(app: OctavePage) { this.app = app; }

  /** Bandeau de connexion (perdue, reconnexion, moteur arrêté ou incompatible). */
  get banner(): Locator { return this.app.banner; }

  /** Bouton du bandeau qui relance un essai sans attendre. */
  get retryButton(): Locator { return this.banner.getByRole("button", { name: "Réessayer maintenant" }); }

  /** Zone de saisie entière : message, barre et avis. Aucun nom accessible ne la désigne. */
  private get area(): Locator { return this.app.page.locator(".composer-wrap"); }

  /** Texte qui remplace la saisie quand un message attend la reconnexion. */
  heldText(text: string): Locator { return this.area.getByText(text); }

  /** Pastille « Hors ligne » de la saisie. */
  get offlineChip(): Locator { return this.area.getByText("Hors ligne", { exact: true }); }

  /** Mention « Envoi… » tant que le moteur n'a pas confirmé l'arrivée du message. */
  get sending(): Locator { return this.area.getByText("Envoi…", { exact: true }); }

  /** Avertissements de la saisie (envoi refusé ou non confirmé…). */
  get warnings(): Locator { return this.area.getByRole("alert"); }

  /** En-têtes des cellules du fil, quel que soit leur état. */
  get cellHeaders(): Locator { return this.app.thread.root.getByRole("button", { name: /^Cellule \d+/ }); }

  /** Vues remplacées par leur barrière d'erreur. */
  get brokenViews(): Locator { return this.app.page.getByRole("button", { name: "Recharger la vue" }); }
}
