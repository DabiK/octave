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
    this.connectTitle = page.getByRole("heading", { name: "Connecte un fournisseur de modèles", exact: true });
    this.modelTitle = page.getByRole("heading", { name: "Choisis le modèle par défaut", exact: true });
    this.continueButton = page.getByRole("button", { name: "Continuer", exact: true });
    this.finishButton = page.getByRole("button", { name: "Terminer", exact: true });
  }

  /** Carte d'un fournisseur ; elle n'a pas de nom accessible, d'où la classe. */
  provider(name: string): Locator {
    return this.page.locator(".provider").filter({ has: this.page.getByText(name, { exact: true }) });
  }

  /** Pastille d'état de la carte : « Non connecté », « Connexion en cours… », « Connecté ». */
  providerState(name: string): Locator { return this.provider(name).locator(".pill"); }

  connectButton(name: string): Locator { return this.provider(name).getByRole("button", { name: "Se connecter", exact: true }); }

  authorizationLink(name: string): Locator { return this.provider(name).getByRole("link", { name: "ouvrir la page de connexion", exact: true }); }

  /** Choix d'un modèle par son identifiant complet, affiché sur la ligne du choix. */
  model(id: string): Locator {
    return this.page.getByRole("radiogroup", { name: "Modèle par défaut", exact: true }).getByRole("radio")
      .filter({ has: this.page.getByText(id, { exact: true }) });
  }

  effort(label: string): Locator {
    return this.page.getByRole("radiogroup", { name: "Effort de raisonnement", exact: true }).getByRole("radio", { name: label, exact: true });
  }
}
