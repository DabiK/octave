// Page object du premier lancement : connecter un fournisseur, puis choisir le modèle et l'effort par défaut.
import type { Locator, Page } from "playwright";

export class OnboardingPage {
  readonly page: Page;
  readonly connectTitle: Locator;
  readonly modelTitle: Locator;
  readonly continueButton: Locator;
  readonly finishButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.connectTitle = page.getByRole("heading", { name: "Connect a model provider", exact: true });
    this.modelTitle = page.getByRole("heading", { name: "Choose the default model", exact: true });
    this.continueButton = page.getByRole("button", { name: "Continue", exact: true });
    this.finishButton = page.getByRole("button", { name: "Finish", exact: true });
  }

  /** Carte d'un fournisseur, groupe nommé par le fournisseur. */
  provider(name: string): Locator { return this.page.getByRole("group", { name, exact: true }); }

  /** Pastille d'état de la carte : « Non connecté », « Connexion en cours… », « Connecté ». */
  providerState(name: string): Locator { return this.provider(name).getByRole("status"); }

  connectButton(name: string): Locator { return this.provider(name).getByRole("button", { name: "Sign in", exact: true }); }

  keyField(name: string): Locator { return this.provider(name).getByLabel(`API key ${name}`, { exact: true }); }

  verifyButton(name: string): Locator { return this.provider(name).getByRole("button", { name: "Verify", exact: true }); }

  authorizationLink(name: string): Locator { return this.provider(name).getByRole("link", { name: "open the sign-in page", exact: true }); }

  /** Choix d'un modèle par son identifiant complet, affiché sur la ligne du choix. */
  model(id: string): Locator {
    return this.page.getByRole("radiogroup", { name: "Default model", exact: true }).getByRole("radio")
      .filter({ has: this.page.getByText(id, { exact: true }) });
  }

  effort(label: string): Locator {
    return this.page.getByRole("radiogroup", { name: "Reasoning effort", exact: true }).getByRole("radio", { name: label, exact: true });
  }
}
