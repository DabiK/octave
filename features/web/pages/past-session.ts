// Page object d'une session passée, relue depuis son journal sans moteur : son fil, son avis de lecture, sa reprise.
// La vue est le contenu principal nommé « Session passée ».
import type { Locator, Page } from "playwright";
import { OctavePage } from "./octave-page.ts";

export class PastSessionView {
  readonly page: Page;
  readonly root: Locator;
  readonly notice: Locator;
  readonly resumeButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.notice = page.getByText(/^Past session loaded from the log/);
    this.root = page.getByRole("main", { name: "Past session", exact: true });
    this.resumeButton = this.root.getByRole("button", { name: "Resume this session", exact: true });
  }

  get title(): Locator { return this.root.getByRole("heading", { level: 1 }); }

  get draft(): Locator { return this.root.getByRole("textbox", { name: "Continue session" }); }
  get send(): Locator { return this.root.getByRole("button", { name: "Send", exact: true }); }
  get failure(): Locator { return this.root.getByRole("alert"); }

  async loseStartResponse() {
    await this.page.route("**/api/start", async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
  }

  async secondWindow() {
    const page = await this.page.context().newPage();
    await page.goto(this.page.url());
    return { past: new PastSessionView(page), app: new OctavePage(page) };
  }

  /** Fil relu du journal. */
  get thread(): Locator { return this.root.getByRole("region", { name: "Thread", exact: true }); }

  /** Messages, réponses et notes du fil relu, dans l'ordre de la page. */
  get entries(): Locator { return this.thread.locator("article, [role=article], .aside"); }

  userMessage(text: string): Locator { return this.thread.getByRole("article", { name: "Your message", exact: true }).filter({ hasText: text }); }

  answer(text: string): Locator { return this.thread.getByRole("article", { name: "Response", exact: true }).filter({ hasText: text }); }

  /** En-tête d'une cellule : « Cellule 1 interrompue · 0 s ». */
  cell(number: number): Locator { return this.root.getByRole("button", { name: new RegExp(`^Cell ${number}\\b`) }); }

  /** État affiché à droite de l'en-tête d'une cellule : un morceau du nom du bouton, d'où la classe. */
  cellState(number: number): Locator { return this.cell(number).locator(".step-meta"); }

  /** Ligne repliable « A délégué à testeur ». */
  delegation(name: string): Locator { return this.root.getByRole("button", { name: new RegExp(`^Delegated to ${name}\\b`) }); }

  /** Repère inerte d'un widget relu dans le journal de la session passée. */
  marker(title: string): Locator { return this.thread.locator(".aside").filter({ hasText: `Widget “${title}”` }); }

  /** Tout texte « en cours » de la vue : cellule, worker ou chronomètre. */
  get running(): Locator { return this.root.getByText(/running/); }
}
