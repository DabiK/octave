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

  /** Traits que dessine la place restante quand la barre est repliée : fond ou bordure, pseudo-éléments compris. */
  foldedEdges(): Promise<string[]> {
    return this.expand.locator("..").evaluate(place => [null, "::before", "::after"].flatMap(part => {
      const style = getComputedStyle(place, part), name = part ?? "place";
      if (part && style.content === "none") return [];
      const visible = (width: string, color: string) => width !== "0px" && color !== "rgba(0, 0, 0, 0)";
      return [style.backgroundImage !== "none" && `${name} : fond`, visible(style.borderLeftWidth, style.borderLeftColor) && `${name} : bord gauche`,
        visible(style.borderRightWidth, style.borderRightColor) && `${name} : bord droit`].filter(edge => edge !== false);
    }));
  }

  get ready(): Locator { return this.root.getByText("ready", { exact: true }); }
  /** Session que suit cette fenêtre, au repos : les autres sessions ouvertes portent l'état « open ». */
  own(title: string): Locator { return this.root.getByRole("button", { name: `${title} ready` }); }
  get settings(): Locator { return this.root.getByRole("button", { name: "Settings", exact: true }); }
  /** Posé sur la barre, hors de sa liste : il reste là quand elle est repliée. */
  get update(): Locator { return this.page.getByRole("button", { name: "Update Octave", exact: true }); }
  get updateNote(): Locator { return this.page.getByRole("alert", { name: "Octave update", exact: true }); }

  /** À appeler avant le chargement de la page. */
  static async prepareClock(page: Page): Promise<void> { await page.clock.install(); }
  async elapse(seconds: number): Promise<void> { await this.page.clock.fastForward(seconds * 1000); }
  /** Laisse la page afficher ce qu'elle vient de recevoir. */
  async settled(): Promise<void> { await this.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); }

  /** Bouton général ; chaque dossier a aussi le sien, « Nouvelle session dans … ». */
  get newSession(): Locator { return this.root.getByRole("button", { name: "New session", exact: true }); }
}
