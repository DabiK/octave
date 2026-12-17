// Page object de la barre latérale : sessions, agents de la session, réglages.
import type { Locator, Page } from "playwright";

export class SidebarPanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("navigation", { name: "Sessions et agents" });
  }

  /** Ligne d'un agent (principal ou worker) dont le texte contient `name`. */
  agent(name: string): Locator { return this.root.locator("button.nav-row").filter({ hasText: name }); }

  get settings(): Locator { return this.root.getByRole("button", { name: "Réglages", exact: true }); }
  /** Bouton général ; chaque dossier a aussi le sien, « Nouvelle session dans … ». */
  get newSession(): Locator { return this.root.getByRole("button", { name: "Nouvelle session", exact: true }); }
}
