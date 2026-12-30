// Étapes du premier lancement (features/web/premier-lancement.feature), servies aussi au défilement et à la marque.
// Le moteur publie de faux réglages (support/fake-control.ts) ; tout se vérifie dans la page, sauf ce qui est enregistré.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { OnboardingPage } from "../pages/onboarding.ts";
import { fewerProviders, moreProviders } from "../pages/providers.ts";
import { SessionList } from "../pages/session-list.ts";
import { AUTHORIZED, OLLAMA_OFF, bindControl, controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const onboarding = (world: OctaveWorld) => new OnboardingPage(world.app.page);
const home = (world: OctaveWorld) => new HomePanel(world.app.page);

const PROFILES: Record<string, string> = { "None (local)": "local", "Gondolin VM": "gondolin" };

Given("un moteur dont aucun fournisseur n'est connecté", function (this: OctaveWorld) {
  bindControl(this, "openai/gpt-essai", {});
});

Given("un moteur réglé sur le modèle {texte}, avec seulement HF_TOKEN dans l'environnement", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { huggingface: "environment" }).fillCatalog("huggingface", 1);
});

Given("un moteur réglé sur le modèle {texte}, sans aucun fournisseur connecté", function (this: OctaveWorld, model: string) {
  bindControl(this, model, {});
});

Given("un catalogue ChatGPT de {int} modèles", function (this: OctaveWorld, count: number) {
  controlOf(this).fillCatalog("openai", count);
});

Given("une sandbox locale dont l'image Alpine manque", function (this: OctaveWorld) {
  Object.assign(controlOf(this), { sandboxProfile: "local", sandboxImposed: false, imageReady: false });
});

Given("une page ouverte sans le lanceur", function (this: OctaveWorld) { this.withoutLauncher = true; });

When("j'ouvre l'interface pour un premier lancement", async function (this: OctaveWorld) {
  // Le premier lancement remplace la session dès que les réglages arrivent : ils attendent que la page soit en direct.
  const control = controlOf(this);
  control.hold();
  try { await this.openInterface(); }
  finally { control.release(); }
});

Then("la bienvenue présente Octave", async function (this: OctaveWorld) {
  await expect(onboarding(this).welcomeTitle).toBeVisible();
});

When("je commence la configuration", async function (this: OctaveWorld) {
  await onboarding(this).setUp.click();
  await expect(onboarding(this).connectTitle).toBeVisible();
});

Then("le premier lancement propose ChatGPT, Claude et OpenCode Go, tous {texte}", async function (this: OctaveWorld, state: string) {
  await expect(onboarding(this).connectTitle).toBeVisible();
  for (const provider of ["ChatGPT", "Claude", "OpenCode Go"]) await expect(onboarding(this).providerState(provider)).toHaveText(state);
});

Then("le premier lancement dit qu'un seul suffit pour commencer", async function (this: OctaveWorld) {
  await expect(this.app.page.getByText("Connect one to start. You can add the others at any time in Settings.", { exact: true })).toBeVisible();
  await expect(onboarding(this).reach).toHaveText("Any of them covers this. Only typed decisions need an OpenCode Go key.");
});

Then("le premier lancement ne permet pas encore de continuer", async function (this: OctaveWorld) {
  await expect(onboarding(this).continueButton).toBeDisabled();
});

Then("le premier lancement permet de continuer", async function (this: OctaveWorld) {
  await expect(onboarding(this).continueButton).toBeEnabled();
});

When(/^je me connecte à (ChatGPT|GitHub Copilot) depuis le premier lancement$/, async function (this: OctaveWorld, provider: string) {
  await onboarding(this).connectButton(provider).click();
});

When("je clique sur {texte} pour Ollama depuis le premier lancement", async function (this: OctaveWorld, button: string) {
  await onboarding(this).provider("Ollama").getByRole("button", { name: button, exact: true }).click();
});

Then("le premier lancement dit qu'Ollama ne répond pas", async function (this: OctaveWorld) {
  await expect(onboarding(this).provider("Ollama").getByRole("alert")).toHaveText(OLLAMA_OFF);
});

Then("le premier lancement donne le lien d'autorisation {texte}", async function (this: OctaveWorld, url: string) {
  await expect(onboarding(this).providerState("ChatGPT")).toHaveText("Connecting…");
  await expect(onboarding(this).authorizationLink("ChatGPT")).toHaveAttribute("href", url);
});

When("l'autorisation de GitHub Copilot aboutit, mais que les réglages tardent", function (this: OctaveWorld) {
  controlOf(this).hold();
  this.engine.open(AUTHORIZED);
});

Then("le premier lancement attend encore GitHub Copilot, sans proposer de se reconnecter", async function (this: OctaveWorld) {
  // Le code disparaît quand la connexion a abouti : ce qui suit est donc l'attente des réglages.
  await expect(onboarding(this).deviceCode("GitHub Copilot")).toBeHidden();
  await expect(onboarding(this).providerState("GitHub Copilot")).toHaveText("Connecting…");
  await expect(onboarding(this).connectButton("GitHub Copilot")).toBeHidden();
});

When("les réglages arrivent", function (this: OctaveWorld) { controlOf(this).release(); });

Then("le premier lancement range les fournisseurs, chacun avec son logo :", async function (this: OctaveWorld, table: DataTable) {
  expect(await onboarding(this).sections()).toEqual(table.raw());
});

When("je déplie les {int} autres fournisseurs depuis le premier lancement", async function (this: OctaveWorld, count: number) {
  await moreProviders(this.app.page, count).click();
});

When("je replie les autres fournisseurs depuis le premier lancement", async function (this: OctaveWorld) { await fewerProviders(this.app.page).click(); });

When("je retire la clé de Groq depuis le premier lancement", async function (this: OctaveWorld) { await onboarding(this).removeKey("Groq").click(); });

Then("le bouton « Add a key » de Groq a le focus depuis le premier lancement", async function (this: OctaveWorld) {
  await expect(onboarding(this).addKey("Groq")).toBeFocused();
});

Then("le premier lancement propose de créer une clé Claude sur {texte}", async function (this: OctaveWorld, url: string) {
  await expect(onboarding(this).createKey("Claude")).toHaveAttribute("href", url);
});

Then("le premier lancement demande de recopier le code {texte} sur {texte}", async function (this: OctaveWorld, code: string, url: string) {
  await expect(onboarding(this).providerState("GitHub Copilot")).toHaveText("Connecting…");
  await expect(onboarding(this).deviceCode("GitHub Copilot")).toHaveText(code);
  await expect(onboarding(this).signInPage("GitHub Copilot")).toHaveAttribute("href", url);
});

When(/^l'autorisation de (?:ChatGPT|GitHub Copilot) aboutit$/, function (this: OctaveWorld) {
  this.engine.open(AUTHORIZED);
});

When(/^j'ajoute une clé (OpenCode Go|OpenRouter|Groq) depuis le premier lancement$/, async function (this: OctaveWorld, provider: string) {
  await onboarding(this).askKey(provider);
  await onboarding(this).saveKey(provider, "cle-d-essai");
});

Then("le premier lancement demande sa clé à chaque fournisseur :", async function (this: OctaveWorld, table: DataTable) {
  for (const { fournisseur, clé } of table.hashes() as { fournisseur: string; clé: string }[]) {
    await onboarding(this).askKey(fournisseur);
    await expect(onboarding(this).keyField(fournisseur)).toHaveAttribute("placeholder", `Paste your ${clé}`);
  }
});

When("j'ouvre le champ de clé de Claude depuis le premier lancement", async function (this: OctaveWorld) {
  await onboarding(this).askKey("Claude");
});

Given("une fenêtre étroite comme un téléphone", function (this: OctaveWorld) {
  this.contextOptions = { ...this.contextOptions, viewport: { width: 390, height: 844 } };
});

Then("le champ de clé de Claude occupe toute la largeur de sa carte", async function (this: OctaveWorld) {
  const width = (locator: Locator) => locator.evaluate(element => element.getBoundingClientRect().width);
  const card = await width(onboarding(this).provider("Claude"));
  // Le reste est la marge intérieure de la carte.
  expect(await width(onboarding(this).keyField("Claude"))).toBeGreaterThan(card - 40);
});

Then(/^le champ de clé de (Claude|Gemini) a le focus$/, async function (this: OctaveWorld, provider: string) {
  await expect(onboarding(this).keyField(provider)).toBeFocused();
});

When("je clique sur le logo de Gemini depuis le premier lancement", async function (this: OctaveWorld) {
  await onboarding(this).clickLogo("Gemini");
});

Then("le bouton {texte} de Claude a le focus", async function (this: OctaveWorld, name: string) {
  await expect(onboarding(this).provider("Claude").getByRole("button", { name, exact: true })).toBeFocused();
});

Then("le premier lancement demande une clé {texte} pour Claude", async function (this: OctaveWorld, name: string) {
  await expect(onboarding(this).keyField("Claude")).toHaveAttribute("placeholder", `Paste your ${name}`);
});

When("je colle une clé pour Claude et je la fais vérifier", async function (this: OctaveWorld) {
  await onboarding(this).saveKey("Claude", "cle-claude-d-essai");
});

Then(/^le premier lancement montre (ChatGPT|Claude|OpenCode Go|OpenRouter|GitHub Copilot|Ollama|Hugging Face) « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, state: string) {
  await expect(onboarding(this).providerState(provider)).toHaveText(state);
  await expect(onboarding(this).continueButton).toBeEnabled();
});

Then("le premier lancement dit que les décisions typées demandent une clé OpenCode Go", async function (this: OctaveWorld) {
  await expect(onboarding(this).reach).toHaveText(/typed decisions.*OpenCode Go key/);
});

Then("le premier lancement dit que tout peut être demandé dès maintenant", async function (this: OctaveWorld) {
  await expect(onboarding(this).reach).toHaveText("You can ask for all of this now.");
});

When("je continue vers le choix du modèle par défaut", async function (this: OctaveWorld) {
  await onboarding(this).continueButton.click();
  await expect(onboarding(this).modelTitle).toBeVisible();
});

When("je choisis le modèle par défaut {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await onboarding(this).model(model).check();
  await onboarding(this).effort(effort).check();
});

Then("le premier lancement montre comme choix le modèle {texte} et l'effort {texte}", async function (this: OctaveWorld, model: string, effort: string) {
  await expect(onboarding(this).model(model)).toBeChecked();
  await expect(onboarding(this).effort(effort)).toBeChecked();
});

Given("une page qui ne se redessine que toutes les {int} millisecondes", function (this: OctaveWorld, delay: number) {
  const previous = this.beforeOpen;
  this.beforeOpen = async page => {
    await previous?.(page);
    await page.addInitScript(wait => { window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), wait); }, delay);
  };
});

/** Modèles que la liste a montrés choisis depuis le dernier clic, dans l'ordre et sans répétition. */
const shown = new WeakMap<OctaveWorld, string[]>();

When("je choisis le modèle par défaut {texte} en notant ce que la liste montre", async function (this: OctaveWorld, model: string) {
  shown.set(this, await onboarding(this).chooseWatching(model));
});

Then("la liste n'a montré que {texte} après le clic", function (this: OctaveWorld, model: string) {
  expect(shown.get(this)).toEqual([model]);
});

Then(/^le premier lancement dit avoir choisi « ([^»]*) » chez (ChatGPT|Claude|OpenRouter|Ollama)$/, async function (this: OctaveWorld, name: string, provider: string) {
  await expect(onboarding(this).picked).toHaveText(`Octave picked ${name} from ${provider}, which you just connected.`);
});

Then("le premier lancement dit avoir choisi {texte} chez Hugging Face, trouvé dans l'environnement", async function (this: OctaveWorld, name: string) {
  await expect(onboarding(this).picked).toHaveText(`Octave picked ${name} from Hugging Face, found in your environment.`);
});

Then("le premier lancement ne dit pas avoir choisi de modèle", async function (this: OctaveWorld) {
  await expect(onboarding(this).picked).toHaveCount(0);
});

Then("le modèle {texte} est réglé pour cette session et les suivantes", async function (this: OctaveWorld, model: string) {
  await expect.poll(() => [controlOf(this).model, controlOf(this).defaults.model]).toEqual([model, model]);
});

Given("un modèle {texte} long à vérifier", function (this: OctaveWorld, model: string) {
  controlOf(this).slow = { model, ms: 500 };
});

When("je choisis coup sur coup les modèles {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string) {
  await onboarding(this).model(first).check();
  await onboarding(this).model(second).check();
});

Then("le dernier modèle enregistré par défaut est {texte}", async function (this: OctaveWorld, model: string) {
  // Les deux enregistrements arrivent : c'est leur ordre qui compte.
  await expect.poll(() => controlOf(this).saved.filter(change => change.model).length).toBe(2);
  expect(controlOf(this).saved.at(-1)).toEqual({ model });
});

Then("le premier lancement attribue les rôles :", async function (this: OctaveWorld, table: DataTable) {
  for (const row of table.hashes()) await expect(onboarding(this).role(row["rôle"]!)).toHaveText(row["modèle"]!);
});

Then("le premier lancement liste {int} modèles", async function (this: OctaveWorld, count: number) {
  await expect(onboarding(this).models).toHaveCount(count);
});

Then("le premier lancement liste dans cet ordre :", async function (this: OctaveWorld, table: DataTable) {
  const ids = table.raw().map(([id]) => id!);
  await expect(onboarding(this).models).toHaveCount(ids.length);
  for (const [index, id] of ids.entries()) await expect(onboarding(this).models.nth(index).and(onboarding(this).model(id))).toHaveCount(1);
});

When("je déplie les {int} modèles", async function (this: OctaveWorld, count: number) {
  await onboarding(this).allModels(count).click();
  await expect(onboarding(this).models).toHaveCount(count);
});

When("je replie la liste des modèles", async function (this: OctaveWorld) {
  await onboarding(this).fewerModels.click();
});

When("je continue vers les options", async function (this: OctaveWorld) {
  await onboarding(this).continueButton.click();
  await expect(onboarding(this).extrasTitle).toBeVisible();
});

When("je vais jusqu'aux options avec ChatGPT", async function (this: OctaveWorld) {
  const page = onboarding(this);
  await page.setUp.click();
  await page.connectButton("ChatGPT").click();
  this.engine.open(AUTHORIZED);
  await page.continueButton.click();
  await expect(page.modelTitle).toBeVisible();
  await page.continueButton.click();
  await expect(page.extrasTitle).toBeVisible();
});

When("je choisis {texte} pour les workers", async function (this: OctaveWorld, label: string) {
  await onboarding(this).sandbox(label).check();
});

Given("une VM prête sur une machine sans uv", function (this: OctaveWorld) {
  Object.assign(controlOf(this), { sandboxProfile: "local", sandboxImposed: false, imageReady: true, uvReady: false });
});

When("je reviens au choix du modèle, puis aux options", async function (this: OctaveWorld) {
  await onboarding(this).back.click();
  await expect(onboarding(this).modelTitle).toBeVisible();
  await onboarding(this).continueButton.click();
  await expect(onboarding(this).extrasTitle).toBeVisible();
});

Then("{texte} reste choisi pour les workers", async function (this: OctaveWorld, label: string) {
  await expect(onboarding(this).sandbox(label)).toBeChecked();
});

Then("la préparation peut être annulée", async function (this: OctaveWorld) {
  await expect(onboarding(this).cancelPreparation).toBeVisible();
});

When("un autre écran choisit {texte} par défaut", async function (this: OctaveWorld, label: string) {
  controlOf(this).defaults.childSandbox = PROFILES[label] as "local" | "gondolin";
  await this.engine.hub["publishSettings"]();
});

When("je prépare la VM depuis le premier lancement", async function (this: OctaveWorld) {
  await onboarding(this).prepare.click();
});

const savedSandbox = (world: OctaveWorld) => controlOf(world).defaults.childSandbox ?? "local";
Then("la sandbox enregistrée par défaut devient {texte}", async function (this: OctaveWorld, label: string) {
  await expect.poll(() => savedSandbox(this)).toBe(PROFILES[label]);
});

Then("la sandbox enregistrée par défaut reste {texte}", async function (this: OctaveWorld, label: string) {
  // Une écriture de trop partirait d'un effet, juste après l'affichage : lui laisser le temps d'arriver au moteur.
  const seen = new Set([savedSandbox(this)]);
  for (let turn = 0; turn < 10; turn++) {
    await this.app.page.evaluate(() => new Promise(done => setTimeout(done, 40)));
    seen.add(savedSandbox(this));
  }
  expect([...seen]).toEqual([PROFILES[label]]);
});

Then("le premier lancement dit que les workers n'atteignent que le dossier du projet et le web public", async function (this: OctaveWorld) {
  await expect(onboarding(this).workerReach).toContainText("Full access to the project folder and the public web. No other access to this machine.");
});

When("je termine le premier lancement", async function (this: OctaveWorld) {
  await onboarding(this).finish.click();
  await expect(onboarding(this).extrasTitle).toHaveCount(0);
});

When("je remets la connexion à plus tard", async function (this: OctaveWorld) {
  await onboarding(this).later.click();
});

Then("la session dit qu'il faut connecter un fournisseur", async function (this: OctaveWorld) {
  await expect(onboarding(this).missingProvider).toBeVisible();
});

When("je reprends la connexion depuis la session", async function (this: OctaveWorld) {
  await onboarding(this).resume.click();
});

When("je reviens deux étapes en arrière", async function (this: OctaveWorld) {
  await onboarding(this).back.click();
  await expect(onboarding(this).modelTitle).toBeVisible();
  await onboarding(this).back.click();
  await expect(onboarding(this).connectTitle).toBeVisible();
});

When("je rouvre la page après le premier lancement", async function (this: OctaveWorld) {
  await this.app.page.reload();
  await this.app.composer.waitLive();
});

Then("l'accueil dit qu'il ne reste que le dossier et le premier message", async function (this: OctaveWorld) {
  await expect(home(this).lastStep).toBeVisible();
});

When("je reviens à la session de la page", async function (this: OctaveWorld) {
  await new SessionList(this.app.sidebar).session("New session").getByRole("button", { name: /^New session/ }).click();
  await this.app.composer.waitLive();
});

Then("l'accueil propose ces pistes :", async function (this: OctaveWorld, table: DataTable) {
  await expect(home(this).starters).toHaveCount(table.raw().length);
  for (const [name] of table.raw()) await expect(home(this).starter(name!)).toBeVisible();
});

Then("l'accueil ne propose aucune piste", async function (this: OctaveWorld) {
  await expect(home(this).recentFoldersKnown).toBeEnabled();
  await expect(home(this).starters).toHaveCount(0);
});

When("je choisis la piste {texte}", async function (this: OctaveWorld, name: string) {
  await home(this).starter(name).click();
});

Then("le premier message de l'accueil commence par {texte}", async function (this: OctaveWorld, start: string) {
  await expect.poll(() => home(this).message.inputValue()).toMatch(new RegExp(`^${start}`));
});

Then("la piste {texte} est la seule choisie", async function (this: OctaveWorld, name: string) {
  await expect(home(this).root.getByRole("button", { pressed: true })).toHaveCount(1);
  await expect(home(this).starter(name)).toHaveAttribute("aria-pressed", "true");
});

When("je lance la session depuis l'accueil", async function (this: OctaveWorld) {
  await home(this).start.click();
});

Then("le fil montre un message commençant par {texte}", async function (this: OctaveWorld, start: string) {
  await expect(this.app.thread.userMessage(start)).toHaveCount(1);
});
