// Page object de la barre latérale : sessions, agents de la session, réglages.
import type { Locator, Page } from "playwright";

export class SidebarPanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("navigation", { name: "Sessions et agents" });
  }

  /** Listes des agents déroulées sous les sessions : « Agents de … ». */
  get agentLists(): Locator { return this.root.getByRole("list", { name: /^Agents de / }); }

  /** Ligne d'un agent (principal ou worker) dont le texte contient `name`. */
  agent(name: string): Locator { return this.agentLists.getByRole("listitem").getByRole("button").filter({ hasText: name }); }

  get settings(): Locator { return this.root.getByRole("button", { name: "Réglages", exact: true }); }
  /** Bouton général ; chaque dossier a aussi le sien, « Nouvelle session dans … ». */
  get newSession(): Locator { return this.root.getByRole("button", { name: "Nouvelle session", exact: true }); }
}
