// Page object de l'accueil, ouvert par « Nouvelle session » : question sur le dossier, menu du dossier, premier message,
// modèle et effort de la nouvelle session. Le nom d'un dossier récent et son nombre de sessions ne sont que des morceaux
// du nom de son élément de menu, dont les enfants sont présentationnels : aucun rôle ne les désigne, d'où les classes.
import type { Locator, Page } from "playwright";
import { ModelPicker } from "./model-picker.ts";

const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

export class HomePanel {
  readonly page: Page;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("region", { name: "Home", exact: true });
  }

  /** Question de l'accueil : « Que voulez-vous créer dans projet ? ». */
  get question(): Locator { return this.root.getByRole("heading", { level: 1 }); }

  /** Bouton du dossier, qui ouvre son menu : « Dossier : projet », ou « Choisir un dossier » sans dossier. */
  get folderButton(): Locator { return this.root.getByRole("button", { name: /^(Folder: .+|Choose a folder)$/ }); }

  get folderMenu(): Locator { return this.root.getByRole("menu", { name: "Session folder", exact: true }); }

  /** Entrée du menu qui ouvre la fenêtre de choix de dossier de l'ordinateur. */
  get pickFolder(): Locator { return this.folderMenu.getByRole("menuitem", { name: /^Choose a folder…/ }); }

  /** Dossiers récents du menu, dans l'ordre affiché. */
  get recentFolders(): Locator { return this.folderMenu.getByRole("menuitemradio"); }

  /** Noms des dossiers récents, dans l'ordre affiché. */
  get recentFolderNames(): Locator { return this.recentFolders.locator(".home-menu-line .strong"); }

  recentFolder(name: string): Locator {
    return this.recentFolders.filter({ has: this.page.locator(".home-menu-line .strong").filter({ hasText: exact(name) }) });
  }

  /** Nombre de sessions d'un dossier récent : « 1 session », « 2 sessions · 1 active ». */
  static sessionCount(folder: Locator): Locator { return folder.locator(".home-menu-line .sub"); }

  get message(): Locator { return this.root.getByRole("textbox", { name: "First message (optional)", exact: true }); }

  get model(): ModelPicker { return new ModelPicker(this.page, "New session model"); }

  get effort(): Locator { return this.root.getByRole("combobox", { name: "New session effort", exact: true }); }

  /** Phrase de fin du premier lancement : il ne reste qu'un dossier et un premier message. */
  get lastStep(): Locator { return this.root.getByText("You’re connected. Last step: a folder and a first message.", { exact: true }); }

  /** Exemples de premier message, proposés tant qu'aucune session n'a servi. */
  private get examples(): Locator { return this.root.getByRole("region", { name: "Three ways to see what it does", exact: true }); }
  get starters(): Locator { return this.examples.getByRole("button"); }
  starter(name: string): Locator { return this.examples.getByRole("button", { name: new RegExp(`^${name}`) }); }

  /** Sans projet ouvert, l'accueil demande d'abord un dossier. */
  get folderQuestion(): Locator { return this.root.getByRole("heading", { level: 1, name: "Choose a folder", exact: true }); }
  /** Encarts posés à côté de la question du dossier. */
  get asides(): Locator { return this.root.getByRole("region"); }
  get folderFilter(): Locator { return this.root.getByRole("searchbox", { name: "Filter recent folders" }); }
  get noFoldersFound(): Locator { return this.root.getByText("No matching folders.", { exact: true }); }
  get clearFilter(): Locator { return this.root.getByRole("button", { name: "Clear filter", exact: true }); }
  get offeredFolders(): Locator { return this.root.getByRole("list", { name: "Recent folders", exact: true }).getByRole("button"); }
  offeredFolder(name: string): Locator { return this.offeredFolders.filter({ has: this.page.getByText(name, { exact: true }) }); }
  offeredPaths(name: string): Locator { return this.offeredFolder(name).locator(".folder-location"); }
  /** Champ du chemin, sur l'accueil comme sur la question du dossier. */
  get path(): Locator { return this.root.getByRole("textbox", { name: "Folder path", exact: true }); }
  /** Relit les dossiers quand le lanceur n'a pas répondu. */
  get retry(): Locator { return this.root.getByRole("alert").getByRole("button", { name: "Retry", exact: true }); }
  get systemPicker(): Locator { return this.root.getByRole("button", { name: "Browse folders…", exact: true }); }
  async typeFolder(path: string): Promise<void> {
    await this.root.getByRole("button", { name: "Enter a path…", exact: true }).click();
    await this.path.fill(path);
    await this.root.getByRole("button", { name: "Open", exact: true }).click();
  }

  /** Envoi permis : l'accueil connaît un dossier, donc a lu la liste du lanceur. */
  get recentFoldersKnown(): Locator { return this.start; }

  /** Bouton d'envoi de l'accueil, distinct de « Nouvelle session » de la barre latérale. */
  get start(): Locator { return this.root.getByRole("button", { name: "New session", exact: true }); }
}
