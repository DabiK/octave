// Page object de l'indicateur du fournisseur de la zone de saisie et du panneau qu'il ouvre : fenêtres de quota, consommation.
import type { Locator, Page } from "playwright";

export class ProviderPanel {
  readonly page: Page;
  /** Indicateur de la zone de saisie : « ChatGPT · 75 % ». Son nom accessible est son texte, d'où le titre. */
  readonly gauge: Locator;
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.gauge = page.getByTitle("Provider quotas and usage", { exact: true });
    this.root = page.getByRole("region", { name: /^Provider / });
  }

  get manageUsage(): Locator { return this.root.getByRole("link", { name: "Manage usage" }); }

  async elapse(seconds: number): Promise<void> { await this.page.clock.runFor(seconds * 1000); }
  async open(): Promise<void> { await this.gauge.click(); }

  /** Élément du panneau dont le texte entier est `text`. */
  text(text: string | RegExp): Locator { return this.root.getByText(text, { exact: true }); }

  // Le libellé et le détail d'une fenêtre de quota sont du texte simple sur une ligne, et sa barre a déjà son nom
  // (« 5 heures : 43 % utilisés ») : aucun rôle ne les sépare, d'où les classes du panneau.
  /** Libellés des fenêtres affichées, « limite atteinte » compris, dans l'ordre. */
  get windowLabels(): Locator { return this.root.locator(".usage-window .usage-line > span:first-child"); }
  /** Détails des fenêtres affichées : part utilisée ou restant, puis remise à zéro. */
  get windowDetails(): Locator { return this.root.locator(".usage-window .usage-line > span.sub"); }

  /** Modèles du tableau de consommation, dans l'ordre. */
  get consumptionModels(): Locator { return this.root.getByRole("rowheader"); }
  /** Cellules de la ligne d'un modèle : appels, entrée, dont cache lu, sortie. */
  consumptionCells(model: string): Locator {
    return this.root.getByRole("row").filter({ has: this.page.getByRole("rowheader", { name: model, exact: true }) }).getByRole("cell");
  }
}
