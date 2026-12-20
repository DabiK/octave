// Liste des sessions et dossiers, recherche et renommage.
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
    return this.root.getByRole("list", { name: folder === undefined ? /^Sessions in / : `Sessions in ${folder}`, exact: true });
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

  async editName(title: string, name: string): Promise<void> {
    await this.session(title).getByRole("button", { name: `Rename ${title}`, exact: true }).click();
    const input = this.root.getByRole("textbox", { name: "Session name" });
    await input.fill(name);
  }

  async rename(title: string, name: string): Promise<void> {
    await this.editName(title, name);
    await this.root.getByRole("textbox", { name: "Session name" }).press("Enter");
  }

  /** Rond de statut de la ligne de session. */
  sessionStatusDot(title: string): Locator { return this.session(title).locator(".nav-row.session > .dot"); }

  /** Contrôles de repli éventuels, limités à la ligne de session et non au dossier. */
  sessionDisclosure(title: string): Locator { return this.session(title).locator(".nav-row.session button[aria-expanded]"); }

  /** État écrit à droite de la session : « prête », « ouverte », « il y a 3 jours »… */
  sessionState(title: string): Locator { return this.sessionButton(title).locator(".nav-state"); }
}
