// Page object de la barre latérale : sessions, agents de la session, réglages.
import type { Locator, Page } from "playwright";

export class SidebarPanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("navigation", { name: "Sessions and agents" });
  }

  /** Listes des agents déroulées sous les sessions : « Agents de … ». */
  get agentLists(): Locator { return this.root.getByRole("list", { name: /^Agents in / }); }

  /** Ligne d'un agent (principal ou worker) dont le texte contient `name`. */
  agent(name: string): Locator { return this.agentLists.getByRole("listitem").getByRole("button").filter({ hasText: name }); }

  get collapse(): Locator { return this.page.getByRole("button", { name: "Collapse conversations sidebar" }); }
  get expand(): Locator { return this.page.getByRole("button", { name: "Expand conversations sidebar" }); }

  get ready(): Locator { return this.root.getByText("ready", { exact: true }); }
  get settings(): Locator { return this.root.getByRole("button", { name: "Settings", exact: true }); }
  /** Bouton général ; chaque dossier a aussi le sien, « Nouvelle session dans … ». */
  get newSession(): Locator { return this.root.getByRole("button", { name: "New session", exact: true }); }
}
