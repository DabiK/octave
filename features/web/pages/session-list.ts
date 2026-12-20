// Page object de la liste « Sessions » de la barre latérale : dossiers repliables, sessions et leurs sous-agents, recherche.
// Il prolonge le page object partagé de la barre latérale. Chaque dossier est un titre qui replie la liste de ses sessions,
// chaque session déroule la liste de ses agents. Le titre et l'état d'une session ou d'un agent ne sont que des morceaux
// du nom de son bouton : aucun rôle ne les désigne, d'où leurs classes.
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
  private readonly sidebar: SidebarPanel;

  constructor(sidebar: SidebarPanel) {
    this.page = sidebar.page;
    this.root = sidebar.root;
    this.sidebar = sidebar;
    this.search = sidebar.root.getByRole("searchbox", { name: "Search sessions" });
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

  /** Entrée d'une session : sa ligne et, dépliés sous elle, ses sous-agents. */
  session(title: string): Locator {
    return this.sessions().getByRole("listitem").filter({ has: this.page.locator(".nav-open > .ellipsis").filter({ hasText: exact(title) }) });
  }

  /** Bouton qui ouvre la session : son fil, sa relecture ou sa page. Il précède les agents de la session. */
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

  /** Flèche d'une session qui a des agents à montrer, ou à découvrir dans son journal : « Déplier » ou « Replier » suivi du titre, et son `aria-expanded`. */
  sessionFold(title: string): Locator {
    return this.session(title).getByRole("button", { name: new RegExp(`^(Expand|Collapse) ${escape(title)}$`) });
  }

  /** État écrit à droite de la session : « prête », « ouverte », « il y a 3 jours »… */
  sessionState(title: string): Locator { return this.sessionButton(title).locator(".nav-state"); }

  /** Liste des sous-agents déroulés sous une session. */
  private agents(title: string): Locator { return this.session(title).getByRole("list", { name: `Agents in ${title}`, exact: true }); }

  /** Noms des sous-agents déroulés sous une session, dans l'ordre. */
  agentNames(title: string): Locator { return this.agents(title).locator(".ellipsis"); }

  /** Ligne d'un sous-agent sous une session. */
  agent(title: string, name: string): Locator { return this.agents(title).getByRole("button", { name: startsWith(name) }); }

  /** État écrit à droite d'un sous-agent : « en cours », « terminé », « annulé »… */
  agentState(title: string, name: string): Locator { return this.agent(title, name).locator(".nav-state"); }

  /** Sous-agents de toute la liste marqués comme lus (`aria-current`). */
  get currentAgents(): Locator { return this.sidebar.agentLists.locator("[aria-current=true]"); }

  /** Sous-agents de toute la liste encore affichés « en cours ». */
  get runningAgents(): Locator { return this.sidebar.agentLists.locator(".nav-state").filter({ hasText: "running" }); }
}
