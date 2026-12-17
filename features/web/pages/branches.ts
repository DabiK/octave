// Page object de la vue Branches : branches isolées, fichiers modifiés, diff, intégration et abandon avec confirmation.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";
import type { OctavePage } from "./octave-page.ts";

export class BranchesPanel {
  readonly page: Page;
  readonly app: OctavePage;
  readonly list: Locator;
  readonly detail: Locator;

  constructor(app: OctavePage) {
    this.app = app;
    this.page = app.page;
    this.list = this.page.getByRole("region", { name: "Branches et fichiers" });
    this.detail = this.page.getByRole("region", { name: "Diff de la branche" });
  }

  async open(): Promise<void> {
    await this.app.tab("Branches").click();
    await expect(this.list).toBeVisible();
  }

  /** Boutons de choix des branches, affichés à partir de deux branches : seuls à porter `aria-pressed`. */
  get choices(): Locator { return this.list.locator("button[aria-pressed]"); }
  choice(name: string): Locator { return this.choices.filter({ hasText: new RegExp(`^${escape(name)}$`) }); }

  /** Titre du détail : « Branche index ». */
  get title(): Locator { return this.detail.getByText(/^Branche /); }

  /** Fichiers modifiés de la branche affichée : des boutons nommés par leur chemin et leur bilan, qu'aucune liste ne
   * regroupe ; la classe les distingue des autres boutons de la région. */
  get files(): Locator { return this.list.locator("button.cell-row"); }
  file(path: string): Locator { return this.files.filter({ has: this.page.getByText(path, { exact: true }) }); }
  /** « +1 −0 » ou « binaire » : un morceau du nom du bouton du fichier, d'où la classe. */
  fileChange(path: string): Locator { return this.file(path).locator(".cell-state"); }

  /** En-tête du détail : nom, totaux de la branche et boutons. Un simple bandeau dans la région « Diff de la branche »,
   * déjà nommée : aucun rôle n'y ajouterait rien pour un lecteur d'écran, d'où la classe. */
  get head(): Locator { return this.detail.locator(".detail-head"); }
  get mergeButton(): Locator { return this.detail.getByRole("button", { name: "Intégrer au projet", exact: true }); }
  get discardButton(): Locator { return this.detail.getByRole("button", { name: "Abandonner", exact: true }); }
  get confirmMergeButton(): Locator { return this.detail.getByRole("button", { name: "Intégrer", exact: true }); }
  question(text: string): Locator { return this.detail.getByText(text, { exact: true }); }
  get stillRunning(): Locator { return this.detail.getByText("La branche travaille encore : diff provisoire.", { exact: true }); }
  get alert(): Locator { return this.detail.getByRole("alert"); }

  diff(path: string): Locator { return this.page.getByLabel(`Diff de ${path}`, { exact: true }); }
  /** Lignes ajoutées ou retirées du diff affiché, distinguées par leur seule classe. */
  diffLines(path: string, kind: "add" | "remove"): Locator { return this.diff(path).locator(`.diff-${kind}`); }
  get binaryNotice(): Locator { return this.detail.getByText("Fichier binaire : pas d’aperçu.", { exact: true }); }
}

function escape(text: string): string { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
