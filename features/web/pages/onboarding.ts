// Page object du premier lancement : bienvenue, connexion d’un fournisseur.
import type { Locator, Page } from "playwright";
import { providerSections } from "./providers.ts";

export class OnboardingPage {
  readonly page: Page;
  readonly welcomeTitle: Locator;
  readonly setUp: Locator;
  readonly connectTitle: Locator;
  readonly continueButton: Locator;
  readonly later: Locator;

  constructor(page: Page) {
    this.page = page;
    this.welcomeTitle = page.getByRole("heading", { name: "The agent writes its own orchestra.", exact: true });
    this.setUp = page.getByRole("button", { name: "Get started", exact: true });
    this.connectTitle = page.getByRole("heading", { name: "Connect a model provider", exact: true });
    this.continueButton = page.getByRole("button", { name: "Continue", exact: true });
    this.later = page.getByRole("button", { name: "Later", exact: true });
  }

  /** Carte d'un fournisseur, groupe nommé par le fournisseur. */
  provider(name: string): Locator { return this.page.getByRole("group", { name, exact: true }); }

  /** Pastille d'état de la carte : « Non connecté », « Connexion en cours… », « Connecté ». */
  providerState(name: string): Locator { return this.provider(name).getByRole("status"); }

  connectButton(name: string): Locator { return this.provider(name).getByRole("button", { name: "Sign in", exact: true }); }

  authorizationLink(name: string): Locator { return this.provider(name).getByRole("link", { name: "open the sign-in page", exact: true }); }

  /** Code à recopier chez le fournisseur, et lien de la page où le saisir. */
  deviceCode(name: string): Locator { return this.provider(name).getByRole("code"); }
  signInPage(name: string): Locator { return this.provider(name).getByRole("link", { name: "the sign-in page", exact: true }); }

  sections(): Promise<string[][]> { return providerSections(this.page, ".wizard-body"); }
  /** Clique là où se trouve le logo, comme une personne : c'est la tuile qui reçoit le clic. */
  async clickLogo(name: string): Promise<void> {
    const box = await this.provider(name).locator(".provider-logo").boundingBox();
    if (!box) throw new Error(`Logo de ${name} introuvable.`);
    await this.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }

  /** Lien vers la page du fournisseur où créer une clé, à côté du champ ouvert. */
  createKey(name: string): Locator { return this.provider(name).getByRole("link", { name: "Create a key", exact: true }); }

  keyField(name: string): Locator { return this.provider(name).getByLabel(`API key ${name}`, { exact: true }); }

  addKey(name: string): Locator { return this.provider(name).getByRole("button", { name: "Add a key", exact: true }); }
  /** Ouvre le champ de clé d'un fournisseur, replié sur sa carte. */
  async askKey(name: string): Promise<void> { await this.addKey(name).click(); }

  /** Colle `key` dans le champ ouvert et la fait vérifier. */
  async saveKey(name: string, key: string): Promise<void> {
    await this.keyField(name).fill(key);
    await this.provider(name).getByRole("button", { name: "Verify", exact: true }).click();
  }


  cancelKey(name: string): Locator { return this.provider(name).getByRole("button", { name: "Cancel" }); }
  useProvider(name: string): Locator { return this.provider(name).getByRole("button", { name: "Use this provider" }); }
  get failure(): Locator { return this.page.getByRole("alert"); }

  /** Rappel de la session quand aucun fournisseur n'est connecté. */
  get missingProvider(): Locator { return this.page.getByRole("alert").filter({ hasText: "Connect a provider" }); }
  get resume(): Locator { return this.missingProvider.getByRole("button", { name: "Connect a provider", exact: true }); }
}
