// Page object du premier lancement : bienvenue, connexion d'un fournisseur, modèle par défaut, options facultatives.
import type { Locator, Page } from "playwright";
import { providerSections } from "./providers.ts";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class OnboardingPage {
  readonly page: Page;
  readonly welcomeTitle: Locator;
  readonly setUp: Locator;
  readonly connectTitle: Locator;
  readonly modelTitle: Locator;
  readonly extrasTitle: Locator;
  readonly continueButton: Locator;
  readonly later: Locator;
  readonly back: Locator;

  constructor(page: Page) {
    this.page = page;
    this.welcomeTitle = page.getByRole("heading", { name: "The agent writes its own orchestra.", exact: true });
    this.setUp = page.getByRole("button", { name: "Set up Octave", exact: true });
    this.connectTitle = page.getByRole("heading", { name: "Connect a model provider", exact: true });
    this.modelTitle = page.getByRole("heading", { name: "Choose the default model", exact: true });
    this.extrasTitle = page.getByRole("heading", { name: "Optional extras", exact: true });
    this.continueButton = page.getByRole("button", { name: "Continue", exact: true });
    this.later = page.getByRole("button", { name: "Later", exact: true });
    this.back = page.getByRole("button", { name: "Back", exact: true });
  }

  /** Sortie de la dernière étape : « Continue » après un choix, « Skip for now » sinon. */
  get finish(): Locator { return this.page.getByRole("button", { name: /^(Continue|Skip for now)$/ }); }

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
  removeKey(name: string): Locator { return this.provider(name).getByRole("button", { name: "Remove", exact: true }); }

  /** Ouvre le champ de clé d'un fournisseur, replié sur sa carte. */
  async askKey(name: string): Promise<void> { await this.addKey(name).click(); }

  /** Colle `key` dans le champ ouvert et la fait vérifier. */
  async saveKey(name: string, key: string): Promise<void> {
    await this.keyField(name).fill(key);
    await this.provider(name).getByRole("button", { name: "Verify", exact: true }).click();
  }

  /** Colonne de l'étape de connexion : ce qu'on peut demander à Octave, puis ce que l'accès actuel en permet. */
  get reach(): Locator { return this.page.getByRole("region", { name: "One message can start all of this", exact: true }).getByRole("status"); }

  get models(): Locator { return this.page.getByRole("radiogroup", { name: "Default model", exact: true }).getByRole("radio"); }

  /** Choix d'un modèle par son identifiant complet, écrit sur sa ligne. */
  model(id: string): Locator { return this.models.and(this.page.getByRole("radio", { name: new RegExp(`(^|\\s)${escape(id)}(\\s|$)`) })); }

  /** Choisit un modèle et rend ceux que la liste a montrés choisis ensuite, jusqu'à trois images après le dernier changement. */
  async chooseWatching(id: string): Promise<string[]> {
    const list = this.page.getByRole("radiogroup", { name: "Default model", exact: true });
    const watched = list.evaluate(async root => {
      const chosen = () => root.querySelector("input:checked")?.closest("label")?.querySelector(".mono")?.textContent ?? "";
      const seen: string[] = [], frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => root.addEventListener("change", resolve, { once: true }));
      const watch = setInterval(() => { if (seen.at(-1) !== chosen()) seen.push(chosen()); }, 2);
      for (let count = -1; count !== seen.length;) { count = seen.length; for (let image = 0; image < 3; image++) await frame(); }
      clearInterval(watch);
      return seen;
    });
    await this.model(id).click();
    return watched;
  }

  /** Bouton qui déplie ou replie la liste des modèles. */
  allModels(count: number): Locator { return this.page.getByRole("button", { name: `Show all ${count} models`, exact: true }); }
  get fewerModels(): Locator { return this.page.getByRole("button", { name: "Show fewer models", exact: true }); }

  effort(label: string): Locator {
    return this.page.getByRole("radiogroup", { name: "Reasoning effort", exact: true }).getByRole("radio", { name: label, exact: true });
  }

  /** Phrase qui dit quel modèle Octave a choisi et chez quel fournisseur. */
  get picked(): Locator { return this.page.getByText(/^Octave picked /); }

  /** Modèle attribué à un rôle dans la colonne « Which model does what ». */
  role(name: string): Locator {
    return this.page.getByRole("region", { name: "Which model does what", exact: true }).getByRole("listitem")
      .filter({ has: this.page.getByText(name, { exact: true }) }).getByRole("strong");
  }

  /** Choix de l'endroit où les workers exécutent leur code. */
  sandbox(label: string): Locator { return this.page.getByRole("radiogroup", { name: "Default sandbox", exact: true }).getByRole("radio", { name: label }); }
  get prepare(): Locator { return this.page.getByRole("button", { name: "Prepare", exact: true }); }
  get cancelPreparation(): Locator { return this.page.getByRole("button", { name: "Cancel", exact: true }); }
  get workerReach(): Locator { return this.page.getByRole("region", { name: "What a worker can reach", exact: true }); }

  /** Rappel de la session quand aucun fournisseur n'est connecté. */
  get missingProvider(): Locator { return this.page.getByRole("alert").filter({ hasText: "Connect a provider" }); }
  get resume(): Locator { return this.missingProvider.getByRole("button", { name: "Connect a provider", exact: true }); }
}
