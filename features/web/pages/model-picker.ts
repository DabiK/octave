// Page object du choix du modèle : un bouton qui montre le modèle et ouvre une popup, dans la zone de saisie et à l'accueil.
// Les modèles sont désignés par leur identifiant sans fournisseur, comme sur le bouton.
import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class ModelPicker {
  readonly page: Page;
  readonly label: string;
  /** Bouton de la barre, dont le texte est le modèle choisi. */
  readonly button: Locator;
  readonly popup: Locator;

  /** `label` : « Session model » dans la zone de saisie, « New session model » à l'accueil. */
  constructor(page: Page, label: string) {
    this.page = page;
    this.label = label;
    this.button = page.getByRole("button", { name: new RegExp(`^${label}: `) });
    this.popup = page.getByRole("dialog", { name: label, exact: true });
  }

  get search(): Locator { return this.popup.getByRole("searchbox", { name: "Search models", exact: true }); }
  get refusal(): Locator { return this.popup.getByRole("alert"); }
  get noMatch(): Locator { return this.popup.getByText("No matching models.", { exact: true }); }
  /** Première ligne de l'accueil : ne choisir aucun modèle. */
  get fallback(): Locator { return this.popup.locator(".model-default"); }
  get current(): Locator { return this.popup.locator("[aria-current=true] .model-id"); }

  private row(model: string): Locator {
    return this.popup.getByRole("listitem").filter({ has: this.page.locator(".model-id").filter({ hasText: new RegExp(`^${escape(model)}$`) }) });
  }
  star(model: string): Locator { return this.row(model).getByRole("button", { name: /^Favorite: / }); }

  groupTitle(title: string): Locator { return this.popup.getByRole("group", { name: title, exact: true }).locator(".model-group"); }

  /** Touches frappées là où est le focus, comme une personne au clavier. */
  async press(keys: readonly string[]): Promise<void> {
    for (const key of keys) await this.page.keyboard.press(key);
  }

  async open(): Promise<void> {
    await this.button.click();
    await expect(this.search).toBeFocused();
  }

  /** Choisit une ligne, de la popup ouverte ou non. */
  async choose(model: string): Promise<void> {
    if (!await this.popup.isVisible()) await this.open();
    const fallback = this.fallback.filter({ hasText: new RegExp(`^${escape(model)}$`) });
    if (await fallback.count()) await fallback.click();
    else await this.row(model).locator(".model-pick").click();
    await expect(this.popup).toBeHidden();
  }

  /** Groupes affichés, dans l'ordre : leur titre, puis les identifiants de leurs modèles. */
  async sections(): Promise<string[][]> {
    return this.popup.getByRole("group").evaluateAll(groups => groups.map(group => [
      group.querySelector(".model-group")?.textContent ?? "",
      [...group.querySelectorAll(".model-id")].map(id => id.textContent).join(", "),
    ]));
  }
}
