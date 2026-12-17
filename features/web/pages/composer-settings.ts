// Prolonge le page object de la zone de saisie : choix du modèle et de l'effort de la session.
import type { Locator, Page } from "playwright";

export class ComposerSettings {
  readonly page: Page;
  readonly model: Locator;
  readonly effort: Locator;

  constructor(page: Page) {
    this.page = page;
    this.model = page.getByRole("combobox", { name: "Modèle de la session", exact: true });
    this.effort = page.getByRole("combobox", { name: "Effort de raisonnement", exact: true });
  }

  /** Libellé de l'option affichée par une liste de choix. */
  static chosen(select: Locator): Locator { return select.locator("option:checked"); }

  async chooseModel(label: string): Promise<void> { await this.model.selectOption({ label }); }
}
