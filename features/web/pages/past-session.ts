// Page object d'une session passée, relue depuis son journal sans moteur : son fil, son avis de lecture, sa reprise.
// La vue n'a pas de nom accessible : elle se reconnaît à son avis, dans le seul <main> affiché.
import type { Locator, Page } from "playwright";

export class PastSessionView {
  readonly page: Page;
  readonly root: Locator;
  readonly notice: Locator;
  readonly resumeButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.notice = page.getByText(/^Session passée, lue dans son journal/);
    this.root = page.getByRole("main").filter({ has: this.notice });
    this.resumeButton = this.root.getByRole("button", { name: "Reprendre cette session", exact: true });
  }

  get title(): Locator { return this.root.getByRole("heading", { level: 1 }); }

  userMessage(text: string): Locator { return this.root.locator(".thread .bubble").filter({ hasText: text }); }

  answer(text: string): Locator { return this.root.locator(".thread .message.md:not(.streaming)").filter({ hasText: text }); }

  /** En-tête d'une cellule : « Cellule 1 interrompue · 0 s ». */
  cell(number: number): Locator { return this.root.getByRole("button", { name: new RegExp(`^Cellule ${number}\\b`) }); }

  /** État affiché à droite de l'en-tête d'une cellule. */
  cellState(number: number): Locator { return this.cell(number).locator(".step-meta"); }

  /** Ligne repliable « A délégué à testeur ». */
  delegation(name: string): Locator { return this.root.getByRole("button", { name: new RegExp(`^A délégué à ${name}\\b`) }); }

  /** Tout texte « en cours » de la vue : cellule, worker ou chronomètre. */
  get running(): Locator { return this.root.getByText(/en cours/); }
}
