// Page object de l'accueil, ouvert par « Nouvelle session » : question sur le dossier, menu du dossier, premier message,
// modèle et effort de la nouvelle session. Le nom d'un dossier récent et son nombre de sessions ne sont que des morceaux
// du nom de son élément de menu, dont les enfants sont présentationnels : aucun rôle ne les désigne, d'où les classes.
import type { Locator, Page } from "playwright";

const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

export class HomePanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("region", { name: "Accueil", exact: true });
  }

  /** Question de l'accueil : « Que voulez-vous créer dans projet ? ». */
  get question(): Locator { return this.root.getByRole("heading", { level: 1 }); }

  /** Bouton du dossier, qui ouvre son menu : « Dossier : projet », ou « Choisir un dossier » sans dossier. */
  get folderButton(): Locator { return this.root.getByRole("button", { name: /^(Dossier : .+|Choisir un dossier)$/ }); }

  get folderMenu(): Locator { return this.root.getByRole("menu", { name: "Dossier de la session", exact: true }); }

  /** Entrée du menu qui ouvre la fenêtre de choix de dossier de l'ordinateur. */
  get pickFolder(): Locator { return this.folderMenu.getByRole("menuitem", { name: /^Choisir un dossier…/ }); }

  /** Dossiers récents du menu, dans l'ordre affiché. */
  get recentFolders(): Locator { return this.folderMenu.getByRole("menuitemradio"); }

  /** Noms des dossiers récents, dans l'ordre affiché. */
  get recentFolderNames(): Locator { return this.recentFolders.locator(".home-menu-line .strong"); }

  recentFolder(name: string): Locator {
    return this.recentFolders.filter({ has: this.page.locator(".home-menu-line .strong").filter({ hasText: exact(name) }) });
  }

  /** Nombre de sessions d'un dossier récent : « 1 session », « 2 sessions · 1 active ». */
  static sessionCount(folder: Locator): Locator { return folder.locator(".home-menu-line .sub"); }

  get message(): Locator { return this.root.getByRole("textbox", { name: "Premier message (facultatif)", exact: true }); }

  get model(): Locator { return this.root.getByRole("combobox", { name: "Modèle de la nouvelle session", exact: true }); }

  get effort(): Locator { return this.root.getByRole("combobox", { name: "Effort de la nouvelle session", exact: true }); }

  /** Bouton d'envoi de l'accueil, distinct de « Nouvelle session » de la barre latérale. */
  get start(): Locator { return this.root.getByRole("button", { name: "Nouvelle session", exact: true }); }
}
