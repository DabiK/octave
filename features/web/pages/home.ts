// Page object de l'accueil, ouvert par « Nouvelle session » : dossiers récents et sessions récentes.
// Les deux colonnes n'ont pas de nom accessible, d'où les classes.
import type { Locator, Page } from "playwright";

const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

export class HomePanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("region", { name: "Accueil", exact: true });
  }

  /** Boutons des dossiers récents, dans l'ordre affiché. */
  get folders(): Locator { return this.root.locator(".home-grid > div").nth(0).locator(".home-item"); }

  /** Boutons des sessions récentes, dans l'ordre affiché. */
  get sessions(): Locator { return this.root.locator(".home-grid > div").nth(1).locator(".home-item"); }

  /** Noms des dossiers récents, dans l'ordre affiché. */
  get folderNames(): Locator { return this.folders.locator(".strong"); }

  /** Titres des sessions récentes, dans l'ordre affiché. */
  get sessionTitles(): Locator { return this.sessions.locator(".strong"); }

  folder(name: string): Locator { return this.folders.filter({ has: this.page.locator(".strong").filter({ hasText: exact(name) }) }); }

  session(title: string): Locator { return this.sessions.filter({ has: this.page.locator(".strong").filter({ hasText: exact(title) }) }); }

  /** Ligne d'informations sous le nom : « 1 session · à l’instant », « projet-a · à l’instant · terminée ». */
  static details(item: Locator): Locator { return item.locator(".sub").last(); }
}
