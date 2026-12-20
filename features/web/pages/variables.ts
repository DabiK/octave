// Page object de la vue Variables : liste des variables du Python d'un agent, repères du direct, détail d'une variable.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";
import type { OctavePage } from "./octave-page.ts";

const CHANGED = "New or changed";

export class VariablesPanel {
  readonly page: Page;
  readonly app: OctavePage;
  readonly root: Locator;
  readonly detail: Locator;

  constructor(app: OctavePage) {
    this.app = app;
    this.page = app.page;
    this.root = this.page.getByRole("region", { name: "Python variables" });
    this.detail = this.page.getByRole("region", { name: "Variable details" });
  }

  async open(): Promise<void> {
    await this.app.tab("Variables").click();
    await expect(this.root).toBeVisible();
  }

  /** Menu « Python de : » qui choisit l'agent dont on lit les variables. */
  get pythonOf(): Locator { return this.page.getByLabel("Python for"); }
  get reread(): Locator { return this.root.getByRole("button", { name: "Refresh", exact: true }); }

  /** Lignes du tableau (sans l'en-tête). Aucun nom accessible ne les distingue de l'en-tête : sélecteur de balise. */
  get rows(): Locator { return this.root.locator("tbody > tr"); }
  row(name: string): Locator { return this.rows.filter({ has: this.page.locator("th").getByText(name, { exact: true }) }); }
  /** Cellules Type, Taille et Aperçu d'une variable. */
  cells(name: string): Locator { return this.row(name).getByRole("cell"); }

  /** Points qui repèrent les variables nouvelles ou modifiées depuis l'instantané précédent. */
  get marks(): Locator { return this.root.getByRole("img", { name: CHANGED }); }
  mark(name: string): Locator { return this.row(name).getByRole("img", { name: CHANGED }); }

  /** Ligne d'état du suivi en direct, pendant un tour. */
  get liveStatus(): Locator { return this.root.getByText(/^Live after each cell/); }

  async openVariable(name: string): Promise<void> {
    await this.root.getByRole("button", { name, exact: true }).click();
  }

  /** Nom de la variable ouverte, en tête du détail : aucun rôle ni nom accessible, d'où la classe. */
  get detailTitle(): Locator { return this.detail.locator(".detail-title"); }
  /** Type de la variable ouverte, pastille de texte simple à côté de son nom : aucun rôle, d'où la classe. */
  get detailType(): Locator { return this.detail.locator(".detail-head .chip"); }
  /** Valeur de la variable ouverte, texte préformaté sans rôle : la balise `pre` la désigne. */
  get detailValue(): Locator { return this.detail.locator("pre"); }
  get detailEmpty(): Locator { return this.detail.getByText("No variable open", { exact: true }); }
  get detailFromBefore(): Locator { return this.detail.getByText(/^Contents read before this turn\./); }
}
