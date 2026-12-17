// Page object des réglages : rubriques, état de chaque fournisseur, connexion et déconnexion.
import type { Locator, Page } from "playwright";

export class SettingsPage {
  readonly page: Page;
  readonly title: Locator;

  constructor(page: Page) {
    this.page = page;
    this.title = page.getByRole("heading", { name: "Réglages", exact: true, level: 1 });
  }

  section(name: string): Locator { return this.page.getByRole("navigation", { name: "Rubriques", exact: true }).getByRole("button", { name, exact: true }); }

  /** Ligne d'un fournisseur ; elle n'a pas de nom accessible, d'où la classe. */
  provider(name: string): Locator {
    return this.page.locator(".settings .provider").filter({ has: this.page.getByText(name, { exact: true }) });
  }

  /** État écrit sous le nom du fournisseur : « Connecté », « Clé enregistrée », « Non connecté ». */
  providerState(name: string): Locator { return this.provider(name).locator(".provider-head .sub").first(); }

  providerButton(name: string, button: string): Locator { return this.provider(name).getByRole("button", { name: button, exact: true }); }

  providerAlert(name: string): Locator { return this.provider(name).getByRole("alert"); }
}
