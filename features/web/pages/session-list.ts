// Liste des sessions et dossiers, recherche, renommage et actions groupées.
import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";
import type { SidebarPanel } from "./sidebar.ts";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exact = (text: string) => new RegExp(`^${escape(text)}$`);
/** Nom d'un bouton de ligne : le titre, puis l'état écrit à sa droite s'il y en a un. */
const startsWith = (text: string) => new RegExp(`^${escape(text)}( |$)`);

export class SessionList {
  readonly page: Page;
  readonly root: Locator;
  readonly search: Locator;

  constructor(sidebar: SidebarPanel) {
    this.page = sidebar.page;
    this.root = sidebar.root;
    this.search = sidebar.root.getByRole("searchbox", { name: "Search sessions" });
  }

  private button(name: string): Locator { return this.root.getByRole("button", { name, exact: true }); }

  get restoreSelection(): Locator { return this.button("Restore"); }
  get deleteSelection(): Locator { return this.button("Delete"); }
  get confirmDeletion(): Locator { return this.button("Move to Trash"); }
  get cancelDeletion(): Locator { return this.button("Cancel"); }

  /** Raison d'un geste refusé, sous la liste. */
  get failure(): Locator { return this.root.getByRole("alert"); }

  selectionCount(count: number): Locator { return this.root.getByText(`${count} selected`, { exact: true }); }

  private sessionOption(name: string): Locator {
    return this.root.getByRole("menu").getByRole("menuitem", { name, exact: true });
  }

  async chooseSessionOption(title: string, name: string, via: "right-click" | "keyboard" | "button" = "right-click"): Promise<void> {
    if (via === "keyboard") await this.sessionButton(title).press("Shift+F10");
    else if (via === "button") await this.session(title).getByRole("button", { name: `Actions for ${title}`, exact: true }).click();
    else await this.session(title).locator(".nav-row.session").click({ button: "right" });
    await this.sessionOption(name).click();
  }

  async selectSessions(titles: string[]): Promise<void> {
    const [first, ...others] = titles;
    if (!first) return;
    const checkbox = (title: string) => this.root.getByRole("checkbox", { name: `Select ${title}`, exact: true });
    if (!await this.button("Cancel selection").isVisible()) {
      await this.chooseSessionOption(first, "Select multiple");
      await expect(checkbox(first)).toBeChecked();
    } else await checkbox(first).check();
    for (const title of others) await checkbox(title).check();
  }

  async expectCompactHeader(): Promise<void> {
    await expect(this.root.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
    await expect(this.button("Archived")).toBeHidden();
    await expect(this.button("Trash")).toBeHidden();
    await expect(this.search).toBeHidden();
    await expect(this.button("Session list options")).toHaveAttribute("aria-expanded", "false");
  }

  async searchFor(query: string): Promise<void> {
    if (!await this.search.isVisible()) await this.searchButton.click();
    await this.search.fill(query);
  }

  async chooseListOption(name: string, via: "right-click" | "button" = "button"): Promise<void> {
    if (via === "right-click") await this.root.getByRole("heading", { level: 2, name: /^(Sessions|Archived|Trash)$/ }).click({ button: "right" });
    else await this.button("Session list options").click();
    const menu = this.root.getByRole("menu", { name: "Session list options" });
    await menu.getByText(name, { exact: true }).click();
    await expect(menu).toBeHidden();
  }

  async showView(name: "Sessions" | "Archived" | "Trash"): Promise<void> {
    await this.chooseListOption(name);
    await expect(this.root.getByRole("heading", { name, exact: true, level: 2 })).toBeVisible();
  }

  /** Compare les lignes visibles sans dépendre de l'ordre de création des journaux. */
  async expectSessions(titles: string[]): Promise<void> {
    await expect.poll(async () => (await this.sessionTitles().allTextContents()).sort()).toEqual([...titles].sort());
  }

  /** Un remplacement du document ou de la barre ferait disparaître ce repère. */
  async markSidebar(): Promise<void> {
    await this.root.evaluate(element => element.setAttribute("data-original-sidebar", "true"));
  }

  /** Noms des dossiers, dans l'ordre de la barre : les titres de la liste nommée par le titre « Sessions ». */
  get folderNames(): Locator { return this.root.getByRole("list", { name: "Sessions", exact: true }).getByRole("heading", { level: 3 }); }

  /** Entrée d'un dossier : son titre, son bouton de nouvelle session et ses sessions dépliées. */
  folder(name: string): Locator {
    return this.root.getByRole("listitem").filter({ has: this.page.getByRole("heading", { name, exact: true, level: 3 }) });
  }

  /** Bouton du titre d'un dossier, qui le replie ou le déplie (`aria-expanded`). */
  folderToggle(name: string): Locator { return this.root.getByRole("heading", { name, exact: true, level: 3 }).getByRole("button"); }

  /** Listes des sessions dépliées : celle d'un dossier, ou toutes. */
  private sessions(folder?: string): Locator {
    return this.root.getByRole("list", { name: folder === undefined ? /^(Sessions in |All sessions$)/ : `Sessions in ${folder}`, exact: true });
  }

  /** Titres des sessions affichées dans un dossier, ou dans toute la liste. */
  sessionTitles(folder?: string): Locator { return this.sessions(folder).locator(".nav-open > .ellipsis"); }

  /** Titre d'une session affichée dans un dossier donné. */
  sessionIn(folder: string, title: string): Locator { return this.sessionTitles(folder).filter({ hasText: exact(title) }); }

  /** Entrée d'une session : sa ligne dans le dossier. */
  session(title: string): Locator {
    return this.sessions().getByRole("listitem").filter({ has: this.page.locator(".nav-open > .ellipsis").filter({ hasText: exact(title) }) });
  }

  /** Bouton qui ouvre la session : son fil, sa relecture ou sa page. */
  sessionButton(title: string): Locator { return this.session(title).getByRole("button", { name: startsWith(title) }).first(); }

  get nameInput(): Locator { return this.root.getByRole("textbox", { name: "Session name" }); }
  get searchButton(): Locator { return this.button("Search sessions"); }

  async editName(title: string, name: string): Promise<void> {
    await this.chooseSessionOption(title, "Rename", "button");
    await this.nameInput.fill(name);
  }

  async rename(title: string, name: string): Promise<void> {
    await this.editName(title, name);
    await this.nameInput.press("Enter");
  }

  /** Rond de statut de la ligne de session. */
  sessionStatusDot(title: string): Locator { return this.session(title).locator(".nav-row.session > .dot"); }

  /** Contrôles de repli éventuels, limités à la ligne de session et non au dossier. */
  sessionDisclosure(title: string): Locator { return this.session(title).locator('.nav-row.session button[aria-expanded]:not([aria-haspopup="menu"])'); }

  /** Bot qui a lancé la session, écrit sur sa ligne. */
  sessionStarter(title: string): Locator { return this.sessionButton(title).locator(".nav-by"); }

  /** État écrit à droite de la session : « prête », « ouverte », « il y a 3 jours »… */
  sessionState(title: string): Locator { return this.sessionButton(title).locator(".nav-state"); }
}
