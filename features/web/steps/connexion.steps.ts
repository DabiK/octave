// Étapes de connexion.feature : coupures, reconnexion, envois sans accusé et arrêts définitifs, vus depuis la page.
// Le relais de support/connexion.ts coupe ou altère le lien ; les vérifications passent par le page object ConnectionView.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ConnectionView } from "../pages/connexion.ts";
import { engineRelay, recordRequests, unreadableData } from "../support/connexion.ts";
import type { FakeEngine } from "../support/fake-engine.ts";
import type { OctaveWorld } from "../support/world.ts";

/** Suite d'un tour tenu ouvert, fixée par l'étape qui le libère. */
const continuations = new WeakMap<OctaveWorld, (engine: FakeEngine) => string>();
const view = (world: OctaveWorld) => new ConnectionView(world.app);

Given("une connexion entre la page et le moteur qui peut tomber", function (this: OctaveWorld) {
  engineRelay(this);
  recordRequests(this);
});

Given("un agent qui exécute une cellule affichant {texte} puis attend la suite de son tour", function (this: OctaveWorld, stdout: string) {
  this.engine.turn = async (_prompt, engine) => {
    engine.cell(`print(${JSON.stringify(stdout)})`, { stdout: `${stdout}\n` });
    await engine.wait("suite du tour");
    return continuations.get(this)?.(engine) ?? "Tour libéré.";
  };
});

Given("la connexion tombera juste après l'arrivée de mon prochain message au moteur", function (this: OctaveWorld) {
  engineRelay(this).cutAfterNextSend();
});

Given("la connexion tombera pendant l'envoi de mon prochain message, avant son arrivée au moteur", function (this: OctaveWorld) {
  engineRelay(this).loseNextSend();
});

When("la connexion au moteur tombe", async function (this: OctaveWorld) {
  await engineRelay(this).cut();
});

When("le moteur redevient joignable", function (this: OctaveWorld) {
  engineRelay(this).restore();
});

When("le moteur redevient joignable et relit lentement la session", function (this: OctaveWorld) {
  const relay = engineRelay(this);
  relay.slowReplay();
  relay.restore();
});

When("le moteur redevient joignable, sans renvoyer encore ses widgets", function (this: OctaveWorld) {
  const relay = engineRelay(this);
  relay.holdWidgets();
  relay.restore();
});

When("le moteur renvoie le widget {texte}", async function (this: OctaveWorld, title: string) {
  const relay = engineRelay(this);
  await expect.poll(() => relay.holdsWidget(title)).toBe(true);
  relay.releaseWidget(title);
});

When("pendant la coupure, l'agent exécute une cellule affichant {texte} et répond {texte}", async function (this: OctaveWorld, stdout: string, answer: string) {
  continuations.set(this, engine => {
    engine.cell(`print(${JSON.stringify(stdout)})`, { stdout: `${stdout}\n` });
    return answer;
  });
  this.engine.open("suite du tour");
  await this.engine.hub.waitForTurn();
});

When("je renvoie le message revenu dans la saisie", async function (this: OctaveWorld) {
  await this.app.composer.message.press("Enter");
});

When("le moteur envoie à la page des données illisibles ou d'un genre inconnu", function (this: OctaveWorld) {
  engineRelay(this).inject(unreadableData);
});

When("le moteur revient d'une coupure dans une autre version du protocole", async function (this: OctaveWorld) {
  const relay = engineRelay(this);
  relay.announceProtocol(2);
  await relay.drop();
});

When("le moteur s'arrête", async function (this: OctaveWorld) {
  await this.engine.close();
});

Then("le bandeau de connexion dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(view(this).banner).toContainText(text);
});

Then("le bandeau de connexion ne propose aucun nouvel essai", async function (this: OctaveWorld) {
  const connection = view(this);
  await expect(connection.banner).toBeVisible();
  await expect(connection.banner).not.toContainText("Retry");
  await expect(connection.retryButton).toHaveCount(0);
});

Then("le bandeau de connexion a disparu", async function (this: OctaveWorld) {
  // Les essais s'espacent (0,5 s, 1 s, 2 s…) : la reconnexion peut attendre le suivant.
  await expect(view(this).banner).toHaveCount(0, { timeout: 10_000 });
});

Then("la saisie hors ligne dit {texte}", async function (this: OctaveWorld, text: string) {
  const connection = view(this);
  await expect(connection.heldText(text)).toBeVisible();
  await expect(connection.offlineChip).toBeVisible();
});

Then("le fil n'a pas reçu mon message {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.thread.userMessage(text)).toHaveCount(0);
});

Then("la saisie propose de réorienter et d'arrêter le tour", async function (this: OctaveWorld) {
  await expect(this.app.composer.steerButton).toBeVisible();
  await expect(this.app.composer.stopButton).toBeEnabled();
});

Then("la saisie hors ligne n'offre ni réorientation ni arrêt du tour", async function (this: OctaveWorld) {
  const { composer } = this.app;
  await expect(composer.message).toHaveAttribute("placeholder", "Offline. Write a message to send when you reconnect");
  await expect(view(this).offlineChip).toBeVisible();
  await expect(composer.steerButton).toHaveCount(0);
  await expect(composer.stopButton).toBeDisabled();
});

Then("la saisie contient de nouveau {texte}", async function (this: OctaveWorld, text: string) {
  await expect(this.app.composer.message).toHaveValue(text);
});

Then("la saisie avertit que l'envoi n'est pas confirmé : {texte}", async function (this: OctaveWorld, text: string) {
  await expect(view(this).warnings.filter({ hasText: text })).toBeVisible();
});

Then("la saisie est vide et n'avertit de rien", async function (this: OctaveWorld) {
  const connection = view(this);
  // L'envoi se règle à la reconnexion : confirmé, la mention « Envoi… » disparaît sans avertissement.
  await expect(connection.sending).toHaveCount(0, { timeout: 10_000 });
  await expect(this.app.composer.message).toHaveValue("");
  await expect(connection.warnings).toHaveCount(0);
});

Then("le fil compte {int} cellules", async function (this: OctaveWorld, count: number) {
  await expect(view(this).cellHeaders).toHaveCount(count);
});

Then("aucune vue de la page n'est en panne", async function (this: OctaveWorld) {
  await expect(view(this).brokenViews).toHaveCount(0);
});

Then("la saisie est fermée avec l'invite {texte}", async function (this: OctaveWorld, placeholder: string) {
  await expect(this.app.composer.message).toBeDisabled();
  await expect(this.app.composer.message).toHaveAttribute("placeholder", placeholder);
});
