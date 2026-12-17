// Page object de la liste « Sessions » de la barre latérale : dossiers repliables, sessions et leurs sous-agents, recherche.
// Il prolonge le page object partagé de la barre latérale ; les lignes n'ont pas de rôle de liste, d'où les classes.
import type { Locator, Page } from "playwright";
import type { SidebarPanel } from "./sidebar.ts";

const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

export class SessionList {
  readonly page: Page;
  readonly root: Locator;
  readonly search: Locator;

  constructor(sidebar: SidebarPanel) {
    this.page = sidebar.page;
    this.root = sidebar.root;
    this.search = sidebar.root.getByRole("searchbox", { name: "Rechercher une session" });
  }

  /** Noms des dossiers, dans l'ordre de la barre. */
  get folderNames(): Locator { return this.root.locator(".nav-group > .nav-folder .nav-folder-name > .ellipsis"); }

  /** Bloc d'un dossier : son nom, son bouton de nouvelle session et ses sessions dépliées. */
  folder(name: string): Locator {
    return this.root.locator(".nav-group").filter({ has: this.page.locator(".nav-folder-name > .ellipsis").filter({ hasText: exact(name) }) });
  }

  /** Bouton du nom d'un dossier, qui le replie ou le déplie (`aria-expanded`). */
  folderToggle(name: string): Locator { return this.folder(name).locator(".nav-folder-name"); }

  /** Titres des sessions affichées dans un dossier, ou dans toute la liste. */
  sessionTitles(folder?: string): Locator {
    return (folder === undefined ? this.root : this.folder(folder)).locator(".nav-session > .nav-row.session .nav-open > .ellipsis");
  }

  /** Titre d'une session affichée dans un dossier donné. */
  sessionIn(folder: string, title: string): Locator { return this.sessionTitles(folder).filter({ hasText: exact(title) }); }

  /** Bloc d'une session : sa ligne et, dépliés sous elle, ses sous-agents. */
  session(title: string): Locator {
    return this.root.locator(".nav-session").filter({ has: this.page.locator(".nav-row.session .nav-open > .ellipsis").filter({ hasText: exact(title) }) });
  }

  /** Bouton qui ouvre la session : son fil, sa relecture ou sa page. */
  sessionButton(title: string): Locator { return this.session(title).locator(".nav-row.session .nav-open"); }

  /** État écrit à droite de la session : « prête », « ouverte », « il y a 3 jours »… */
  sessionState(title: string): Locator { return this.sessionButton(title).locator(".nav-state"); }

  /** Noms des sous-agents déroulés sous une session, dans l'ordre. */
  agentNames(title: string): Locator { return this.session(title).locator("button.nav-row > .ellipsis"); }

  /** Ligne d'un sous-agent sous une session. */
  agent(title: string, name: string): Locator {
    return this.session(title).locator("button.nav-row").filter({ has: this.page.locator(".ellipsis").filter({ hasText: exact(name) }) });
  }

  /** État écrit à droite d'un sous-agent : « en cours », « terminé », « annulé »… */
  agentState(title: string, name: string): Locator { return this.agent(title, name).locator(".nav-state"); }

  /** Sous-agents de toute la liste encore affichés « en cours ». */
  get runningAgents(): Locator { return this.root.locator("button.nav-row .nav-state").filter({ hasText: "en cours" }); }

  /** Texte de toute la liste, pour vérifier qu'une ligne n'y figure pas. */
  line(text: string): Locator { return this.root.locator(".nav-list").getByText(text, { exact: true }); }
}
