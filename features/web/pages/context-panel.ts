// Page object de l'indicateur de contexte de la zone de saisie et du panneau qu'il ouvre : total, répartition, notes.
import type { Locator, Page } from "playwright";

export class ContextPanel {
  readonly page: Page;
  /** Indicateur de la zone de saisie : « 117,9 k / 400 k · 29 % ». Son nom accessible est son texte, d'où le titre. */
  readonly gauge: Locator;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.gauge = page.getByTitle("Contexte envoyé au modèle", { exact: true });
    this.root = page.getByRole("region", { name: "Contexte du principal", exact: true });
  }

  async open(): Promise<void> { await this.gauge.click(); }

  /** Ligne du total, en deux textes : jetons, fenêtre et part, puis l'origine de la mesure. Aucun nom accessible : classe du panneau. */
  get total(): Locator { return this.root.locator(".ctx-total > span"); }

  /** Noms des lignes de la répartition, dans l'ordre affiché, espace libre compris. */
  get partNames(): Locator { return this.root.getByRole("rowheader"); }

  /** Cellules d'une ligne de la répartition : éléments, jetons, part de la fenêtre. */
  partCells(name: string): Locator {
    return this.root.getByRole("row").filter({ has: this.page.getByRole("rowheader", { name, exact: true }) }).getByRole("cell");
  }

  text(text: string): Locator { return this.root.getByText(text); }
}
