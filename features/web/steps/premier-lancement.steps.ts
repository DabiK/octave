// Étapes du premier lancement (features/web/premier-lancement.feature), servies aussi au défilement et à la marque.
// Le moteur publie de faux réglages (support/fake-control.ts) ; tout se vérifie dans la page, sauf ce qui est enregistré.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import { homeLauncher } from "../support/home-launcher.ts";
import { HomePanel } from "../pages/home.ts";
import { OnboardingPage } from "../pages/onboarding.ts";
import { SessionList } from "../pages/session-list.ts";
import { AUTHORIZED, OLLAMA_OFF, bindControl, controlOf } from "../support/fake-control.ts";
import type { OctaveWorld } from "../support/world.ts";

const onboarding = (world: OctaveWorld) => new OnboardingPage(world.app.page);
const home = (world: OctaveWorld) => new HomePanel(world.app.page);

const PROFILES: Record<string, string> = { "None (local)": "local", "Gondolin VM": "gondolin" };

Given("une clé d'environnement OpenAI qui reprend la main à la déconnexion de ChatGPT", function (this: OctaveWorld) {
  const control = controlOf(this);
  control.logout = async provider => {
    if (provider !== "openai") throw new Error("ChatGPT attendu");
    control.connections.openai = "environment";
    control.defaults.model = "openai/gpt-essai-pro";
    homeLauncher(this).defaults = { model: control.defaults.model, effort: "medium" };
  };
});

Given("un moteur dont aucun fournisseur n'est connecté", function (this: OctaveWorld) {
  bindControl(this, "openai/gpt-essai", {});
});

Given("un moteur réglé sur le modèle {texte}, avec seulement HF_TOKEN dans l'environnement", function (this: OctaveWorld, model: string) {
  bindControl(this, model, { huggingface: "environment" }).fillCatalog("huggingface", 1);
});

Given("un moteur réglé sur le modèle {texte}, sans aucun fournisseur connecté", function (this: OctaveWorld, model: string) {
  bindControl(this, model, {}).effort = "medium";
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

When(/^j'ajoute une clé (OpenCode Go|OpenRouter|Groq|Hugging Face) depuis le premier lancement$/, async function (this: OctaveWorld, provider: string) {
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

Then("le premier lancement demande une clé {texte} pour Claude", async function (this: OctaveWorld, name: string) {
  await expect(onboarding(this).keyField("Claude")).toHaveAttribute("placeholder", `Paste your ${name}`);
});

When("je colle une clé pour Claude et je la fais vérifier", async function (this: OctaveWorld) {
  await onboarding(this).saveKey("Claude", "cle-claude-d-essai");
});

Then(/^le premier lancement montre (ChatGPT|Claude|OpenCode Go|OpenRouter|GitHub Copilot|Ollama|Hugging Face) « ([^»]*) »$/, async function (this: OctaveWorld, provider: string, state: string) {
  await expect(onboarding(this).providerState(provider)).toHaveText(state);
});

Then("le modèle {texte} est réglé pour cette session et les suivantes", async function (this: OctaveWorld, model: string) {
  await expect.poll(() => [controlOf(this).model, controlOf(this).defaults.model]).toEqual([model, model]);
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

When("je rouvre la page après le premier lancement", async function (this: OctaveWorld) {
  await this.app.page.reload();
  await this.app.composer.waitLive();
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
Given("un modèle GitHub Copilot disponible", function (this: OctaveWorld) {
  controlOf(this).fillCatalog("github-copilot", 1);
});

Then("la connexion ne demande aucune validation supplémentaire", async function (this: OctaveWorld) {
  await expect(onboarding(this).later).toBeInViewport();
  await expect(onboarding(this).continueButton).toHaveCount(0);
});

Then("le titre de bienvenue a le focus", async function (this: OctaveWorld) {
  await expect(onboarding(this).welcomeTitle).toBeFocused();
});

When("j'utilise explicitement la clé d'environnement de Hugging Face", async function (this: OctaveWorld) {
  await onboarding(this).useProvider("Hugging Face").click();
});

Then("la connexion signale qu'aucun modèle n'est accessible sans changer les réglages", async function (this: OctaveWorld) {
  await expect(onboarding(this).failure).toContainText("No chat model available");
  expect(controlOf(this).saved).toEqual([]);
  expect(controlOf(this).model).toBe("opencode-go/deepseek-v4.1-flash");
});

Then("l'accueil affiche le modèle modifiable, le quota et les droits locaux", async function (this: OctaveWorld) {
  await expect(home(this).model.button).toBeEnabled();
  await expect(home(this).model.button).toHaveText("gpt-essai");
  await expect(home(this).access).toContainText("quota");
  await expect(home(this).access).toContainText("your account");
  expect(controlOf(this).defaults.childSandbox).toBeUndefined();
  expect(controlOf(this).discoveryEnabled).toBe(false);
});

Given("une clé qui sera refusée après vérification", function (this: OctaveWorld) {
  controlOf(this).setKey = async () => { await this.engine.wait("vérification"); throw new Error("Rejected"); };
});

Then("la vérification en cours ne permet pas une fausse annulation", async function (this: OctaveWorld) {
  await expect(onboarding(this).cancelKey("Hugging Face")).toBeDisabled();
});

When("la vérification refuse la clé", function (this: OctaveWorld) { this.engine.open("vérification"); });

Then("le premier lancement garde la clé d’environnement sans la sélectionner", async function (this: OctaveWorld) {
  await expect(onboarding(this).failure).toBeVisible();
  await expect(onboarding(this).providerState("Hugging Face")).toHaveText("Key from environment");
  expect(controlOf(this).saved).toEqual([]);
});

Given("un profil qui refuse de mémoriser le premier lancement", function (this: OctaveWorld) {
  controlOf(this).setDefault = async () => { throw new Error("Read-only"); };
});

Then("l'accueil signale {texte} et permet de reprendre la connexion", async function (this: OctaveWorld, reason: string) {
  await expect(onboarding(this).missingProvider).toContainText(reason);
  await expect(onboarding(this).resume).toBeEnabled();
});

const savedSandbox = (world: OctaveWorld) => controlOf(world).defaults.childSandbox ?? "local";
Then("la sandbox enregistrée par défaut devient {texte}", async function (this: OctaveWorld, label: string) {
  await expect.poll(() => savedSandbox(this)).toBe(PROFILES[label]);
});
