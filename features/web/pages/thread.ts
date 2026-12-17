// Page object du fil de la session : messages, cellules, délégations, remises, échecs.
import type { Locator, Page } from "playwright";

export class ThreadPanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.locator(".thread");
  }

  /** Bulle d'un message de l'utilisateur. */
  userMessage(text: string): Locator { return this.root.locator(".bubble").filter({ hasText: text }); }

  /** Réponse complète d'un agent, mise en forme en Markdown (le texte en cours d'écriture est à part). */
  answer(text: string): Locator { return this.root.locator(".message.md:not(.streaming)").filter({ hasText: text }); }

  /** En-tête repliable d'une cellule : « Cellule 2 », « Cellule 3 en erreur · … ». */
  cell(number: number): Locator {
    return this.root.getByRole("button", { name: new RegExp(`^Cellule ${number}\\b`) });
  }

  /** Corps d'une cellule dépliée : code, sortie et lien vers Cellules. */
  cellBody(number: number): Locator { return this.cell(number).locator("xpath=following-sibling::div[contains(@class,'step-body')]"); }

  /** Carte d'un tour arrêté par une erreur. */
  get failures(): Locator { return this.root.getByRole("alert").filter({ hasText: "Le tour s’est arrêté" }); }

  /** Ligne « Réflexion… » pendant un tour. */
  get thinking(): Locator { return this.root.getByText("Réflexion…", { exact: true }); }
}
