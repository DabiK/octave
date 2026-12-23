// Prolonge le page object de la zone de saisie : choix du modèle et de l'effort de la session.
import type { Locator, Page } from "playwright";
import { ModelPicker } from "./model-picker.ts";

export class ComposerSettings {
  readonly page: Page;
  readonly model: ModelPicker;
  readonly effort: Locator;

  constructor(page: Page) {
    this.page = page;
    this.model = new ModelPicker(page, "Session model");
    this.effort = page.getByRole("combobox", { name: "Reasoning effort", exact: true });
  }

  /** Libellé de l'option affichée par une liste de choix. */
  static chosen(select: Locator): Locator { return select.locator("option:checked"); }
}
