// Page object de la barre latérale : sessions et réglages.
import type { Locator, Page } from "playwright";

export class SidebarPanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("navigation", { name: "Conversations" });
  }

  get collapse(): Locator { return this.page.getByRole("button", { name: "Collapse conversations sidebar" }); }
  get expand(): Locator { return this.page.getByRole("button", { name: "Expand conversations sidebar" }); }

  get ready(): Locator { return this.root.getByText("ready", { exact: true }); }
  /** Session que suit cette fenêtre, au repos : les autres sessions ouvertes portent l'état « open ». */
  own(title: string): Locator { return this.root.getByRole("button", { name: `${title} ready` }); }
  get settings(): Locator { return this.root.getByRole("button", { name: "Settings", exact: true }); }
  /** Bouton général ; chaque dossier a aussi le sien, « Nouvelle session dans … ». */
  get newSession(): Locator { return this.root.getByRole("button", { name: "New session", exact: true }); }
}
