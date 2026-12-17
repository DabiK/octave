// Page object de l'accès rapide aux cellules : le bouton « Cellules · N » en haut à droite du fil
// et son panneau flottant, qui liste les cellules de l'agent affiché, la plus récente d'abord.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";

export class CellsPeekPanel {
  readonly page: Page;
  /** Bouton « Cellules · N » du fil ; l'onglet du même nom, en haut de la page, est un autre bouton. */
  readonly toggle: Locator;
  readonly panel: Locator;

  constructor(page: Page) {
    this.page = page;
    this.toggle = page.locator(".peek").getByRole("button", { name: /^Cellules · / });
    this.panel = page.getByRole("region", { name: "Cellules de l’agent" });
  }

  /** Ouvre le panneau, ou le laisse ouvert s'il l'est déjà (il reste ouvert quand on change d'agent). */
  async open(): Promise<void> {
    await expect(this.toggle).toBeVisible();
    if (await this.toggle.getAttribute("aria-expanded") !== "true") await this.toggle.click();
    await expect(this.panel).toBeVisible();
  }

  /** Titres des cellules listées, sans leur état : « Cellule 3 · conclure ». Un morceau du nom de chaque en-tête, d'où la classe. */
  get titles(): Locator { return this.panel.locator(".step-head .ellipsis"); }
}
