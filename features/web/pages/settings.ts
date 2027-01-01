// Page object des réglages : rubriques, état de chaque fournisseur, connexion et déconnexion.
import type { Locator, Page } from "playwright";
import { providerSections } from "./providers.ts";

export class SettingsPage {
  readonly page: Page;
  readonly title: Locator;

  constructor(page: Page) {
    this.page = page;
    this.title = page.getByRole("heading", { name: "Settings", exact: true, level: 1 });
  }

  section(name: string): Locator { return this.page.getByRole("navigation", { name: "Sections", exact: true }).getByRole("button", { name, exact: true }); }

  get updates(): Locator { return this.page.getByRole("region", { name: "Updates", exact: true }); }
  get checkUpdates(): Locator { return this.updates.getByRole("button", { name: "Check for updates" }); }
  get restart(): Locator { return this.updates.getByRole("button", { name: "Update and restart" }); }
  get updatesFailure(): Locator { return this.updates.getByRole("alert"); }

  /** Ligne d'un fournisseur, groupe nommé par le fournisseur. */
  provider(name: string): Locator { return this.page.getByRole("group", { name, exact: true }); }

  /** État écrit sous le nom du fournisseur : « Connecté », « Clé enregistrée », « Non connecté ». */
  providerState(name: string): Locator { return this.provider(name).getByRole("status"); }

  providerButton(name: string, button: string): Locator { return this.provider(name).getByRole("button", { name: button, exact: true }); }

  sections(): Promise<string[][]> { return providerSections(this.page, ".settings-body"); }

  keyField(name: string): Locator { return this.provider(name).getByLabel(`API key ${name}`, { exact: true }); }

  /** Ouvre le champ de clé d'un fournisseur à ajouter, y colle `key` et la fait vérifier. */
  async addKey(name: string, key: string): Promise<void> {
    await this.providerButton(name, "Add a key").click();
    await this.keyField(name).fill(key);
    await this.providerButton(name, "Verify").click();
  }

  providerAlert(name: string): Locator { return this.provider(name).getByRole("alert"); }

  /** Corps de la rubrique ouverte. */
  get body(): Locator { return this.page.locator(".settings-body"); }

  get defaultAdvisor(): Locator { return this.body.getByRole("combobox", { name: "Default advisor", exact: true }); }

  /** Libellés des listes de choix de la rubrique ouverte, dans l'ordre de la page. */
  async choiceLabels(): Promise<string[]> {
    return this.body.getByRole("combobox").evaluateAll(fields => fields.map(field => (field as HTMLSelectElement).labels?.[0]?.textContent?.trim() ?? ""));
  }
}
