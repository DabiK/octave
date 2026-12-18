// Page object de l'onglet Workflows du fil : son bouton en haut à droite et son panneau des exécutions lues sur disque.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";

export class WorkflowsPanel {
  readonly page: Page;
  /** Bouton « Workflows · N » du fil, nommé selon le nombre d'exécutions connues. */
  readonly toggle: Locator;
  readonly panel: Locator;

  constructor(page: Page) {
    this.page = page;
    this.toggle = page.locator(".peek").getByRole("button", { name: /^Workflows/ });
    this.panel = page.getByRole("region", { name: "Workflows de la conversation", exact: true });
  }

  /** Ouvre l'onglet et attend que la lecture du dossier soit terminée. */
  async open(): Promise<void> {
    await expect(this.toggle).toBeVisible();
    if (await this.toggle.getAttribute("aria-expanded") !== "true") await this.toggle.click();
    await expect(this.panel).toBeVisible();
    await expect(this.panel.getByRole("status")).toHaveText("Suivi actif");
  }

  /** Entrée d'une exécution nommée `name` dans la liste du panneau. */
  run(name: string): Locator { return this.panel.getByRole("button").filter({ hasText: name }); }

  /** Texte exact affiché dans le panneau. */
  text(value: string): Locator { return this.panel.getByText(value, { exact: true }); }
}
