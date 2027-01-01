// Étapes communes aux bots : préparer le faux service, ouvrir un bot, et ce que la barre latérale et le panneau en montrent.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { BotPanelPage } from "../pages/bot-panel.ts";
import type { BotTab } from "../pages/bot-panel.ts";
import { BotsPage } from "../pages/bots.ts";
import { FilesPanel } from "../pages/files-panel.ts";
import { FakeControl } from "../support/fake-control.ts";
import { fakeBots } from "../support/fake-bots.ts";
import { joinedBots, realBots } from "../support/real-bots.ts";
import { admitWorker, settleWorker } from "../support/workers.ts";
import type { OctaveWorld } from "../support/world.ts";

export const bots = (world: OctaveWorld) => new BotsPage(world.app.page);
export const panel = (world: OctaveWorld) => new BotPanelPage(world.app.page);
/** Souvenir, objectif ou automatisation dont parlent les étapes qui suivent. */
export const current = new WeakMap<OctaveWorld, string>();
export const subject = (world: OctaveWorld): string => current.get(world) ?? (() => { throw new Error("Aucun souvenir ouvert dans ce scénario."); })();

const PAST: [string, string][] = [["Où en est la migration ?", "Deux flux sur cinq passent par la v3."]];
const seasoned = (world: OctaveWorld, name: string) => { catalog(world); fakeBots(world).add(name, "seasoned", PAST); };
/** Le choix d'un modèle se lit sur le moteur de la page. */
const catalog = (world: OctaveWorld) => world.engine.hub.bindControl(new FakeControl(world, "openai/gpt-essai", { openai: "oauth" }));

Given("un service sans aucun bot", function (this: OctaveWorld) { catalog(this); fakeBots(this); });
Given("le vrai service des bots", function (this: OctaveWorld) { catalog(this); realBots(this); });
Given("un service d'une version sans bots", function (this: OctaveWorld) { fakeBots(this).unknown = true; });
Given("le bot {texte} qui travaille depuis deux semaines", function (this: OctaveWorld, name: string) { seasoned(this, name); });
Given("le bot {texte} qui vient d'être créé", function (this: OctaveWorld, name: string) { fakeBots(this).add(name, "empty"); });
Given("le bot {texte} existe aussi", async function (this: OctaveWorld, name: string) {
  fakeBots(this).add(name, "empty");
  fakeBots(this).setState(name, "idle");
  await expect(bots(this).row(name)).toBeVisible();
});
Given("le bot {texte} est arrêté", function (this: OctaveWorld, name: string) { fakeBots(this).setState(name, "stopped"); });
Given("les données du bot {texte} ne se lisent plus", function (this: OctaveWorld, name: string) { fakeBots(this).damage(name); });
Given("le bot {texte} n'a pas pu démarrer : {texte}", function (this: OctaveWorld, name: string, problem: string) { fakeBots(this).setState(name, "error", problem); });
Given("le bot {texte} a gardé {int} vieilles nouvelles et autant de vieilles demandes", function (this: OctaveWorld, name: string, count: number) { fakeBots(this).bury(name, count); });
Given("un service des bots qui tarde à répondre", function (this: OctaveWorld) { fakeBots(this).hold("list"); });
Given("un service qui refuse d'enregistrer un souvenir : {texte}", function (this: OctaveWorld, reason: string) { fakeBots(this).refusals.set("remember", reason); });
Given("un service qui refuse de lire la mémoire : {texte}", function (this: OctaveWorld, reason: string) { fakeBots(this).refusals.set("memory", reason); });
When("le service sait de nouveau lire la mémoire", function (this: OctaveWorld) { fakeBots(this).refusals.delete("memory"); });
Given("un service qui refuse de décider d'un envoi : {texte}", function (this: OctaveWorld, reason: string) { fakeBots(this).refusals.set("decide", reason); });
Given("un service qui fait durer les passages", function (this: OctaveWorld) { fakeBots(this).holdPasses = true; });

Given("l'app ouverte sans projet, avec le bot {texte} qui travaille depuis deux semaines", async function (this: OctaveWorld, name: string) {
  this.withoutProject = true;
  seasoned(this, name);
  await this.openInterface();
});
Given("la vue {texte} du bot {texte} ouverte", async function (this: OctaveWorld, view: BotTab, name: string) {
  await this.openInterface();
  await bots(this).open(name);
  await talks(this, name);
  await panel(this).show(view);
});

// ---------------------------------------------------------------- Barre latérale et création

When("j'accepte l'invitation à créer un premier bot", async function (this: OctaveWorld) { await bots(this).invitation.click(); });
Then("la barre latérale invite à créer un premier bot", async function (this: OctaveWorld) { await expect(bots(this).invitation).toBeVisible(); });
When("je demande un nouveau bot", async function (this: OctaveWorld) { await bots(this).newBot.click(); });
When("je crée le bot {texte}", async function (this: OctaveWorld, name: string) {
  await bots(this).name.fill(name);
  await bots(this).create.click();
});
Then("la création répond {texte}", async function (this: OctaveWorld, reason: string) { await expect(bots(this).birth.getByRole("alert")).toHaveText(reason); });
Then("le nom saisi reste {texte}", async function (this: OctaveWorld, name: string) { await expect(bots(this).name).toHaveValue(name); });
When("je choisis le modèle {texte} pour ce bot", async function (this: OctaveWorld, model: string) { await bots(this).model.choose(model); });
Then("le bot tourne sur le modèle {texte}", async function (this: OctaveWorld, model: string) { await expect(panel(this).model.button).toHaveText(model); });

Then("la ligne du bot {texte} porte {texte}", async function (this: OctaveWorld, name: string, badge: string) { await expect(bots(this).badge(name, badge)).toBeVisible(); });
Then("la ligne du bot {texte} n'a plus de non-lu", async function (this: OctaveWorld, name: string) {
  await expect(bots(this).row(name)).toBeVisible();
  await expect(bots(this).row(name).getByRole("img", { name: /unread$/ })).toHaveCount(0);
});
Then("le bot {texte} n'est plus dans la liste", async function (this: OctaveWorld, name: string) { await expect(bots(this).row(name)).toHaveCount(0); });
Then("la ligne du bot {texte} dit {texte}", async function (this: OctaveWorld, name: string, text: string) { await expect(bots(this).row(name)).toContainText(text); });
Then("la section des bots dit {texte}", async function (this: OctaveWorld, text: string) { await expect(bots(this).reading).toHaveText(text); });
Then("la barre latérale ne parle pas de bots", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.newSession).toBeVisible();
  await expect(bots(this).section).toHaveCount(0);
});
Then("aucun bot n'est choisi dans la barre latérale", async function (this: OctaveWorld) { await expect(bots(this).section.locator("[aria-current=page]")).toHaveCount(0); });
When("le bot {texte} se met au travail", function (this: OctaveWorld, name: string) { fakeBots(this).setState(name, "working"); });
When("le service des bots répond", function (this: OctaveWorld) { fakeBots(this).release("list"); });
When("le service des bots tombe", async function (this: OctaveWorld) {
  fakeBots(this).fail();
  await expect(bots(this).trouble).toBeVisible();
});
When("le service des bots revient", async function (this: OctaveWorld) {
  fakeBots(this).recover();
  await expect(bots(this).trouble).toHaveCount(0, { timeout: 10_000 });
});
/** L'onglet masqué ne se simule pas dans Chromium sans fenêtre : la page reçoit le même état et le même événement. */
const hide = (world: OctaveWorld, hidden: boolean) => world.app.page.evaluate(value => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value ? "hidden" : "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);
When("l'onglet est masqué", async function (this: OctaveWorld) { await hide(this, true); });
When("l'onglet est de nouveau affiché", async function (this: OctaveWorld) { await hide(this, false); });
Then("la page interroge le service des bots sans rien laisser en attente", async function (this: OctaveWorld) {
  const service = fakeBots(this), before = service.passing;
  await expect.poll(() => service.passing, { timeout: 12_000 }).toBeGreaterThan(before);
  expect(service.waiting).toBe(0);
});
Then("la page attend le prochain changement auprès du service des bots", async function (this: OctaveWorld) { await expect.poll(() => fakeBots(this).waiting).toBe(1); });

// ---------------------------------------------------------------- Conversation et panneau

async function talks(world: OctaveWorld, name: string): Promise<void> {
  await expect(bots(world).title).toHaveText(name);
  const joined = joinedBots(world), session = joined ? joined.session(name) : fakeBots(world).named(name).bot.sessionId;
  await expect(world.app.page).toHaveURL(new RegExp(`/sessions/${session ?? "[0-9a-f-]{36}"}(/bot/|$)`));
  await world.app.composer.waitLive();
}
When("j'ouvre le bot {texte}", async function (this: OctaveWorld, name: string) { await bots(this).open(name); });
Then("la conversation du bot {texte} est ouverte", async function (this: OctaveWorld, name: string) { await talks(this, name); });
When("je recharge la page du bot", async function (this: OctaveWorld) { await this.app.page.reload(); await this.app.composer.waitLive(); });
When("je passe au bot {texte} depuis le nom du bot", async function (this: OctaveWorld, name: string) { await bots(this).switcher.selectOption({ label: name }); });
Then("la conversation est remplacée par {texte}", async function (this: OctaveWorld, text: string) { await bots(this).doorSays(text); });
When("je choisis {texte} à la place de la conversation", async function (this: OctaveWorld, name: string) { await bots(this).door.getByRole("button", { name, exact: true }).click(); });
When("je choisis le bot {texte} dans l'en-tête de la session", async function (this: OctaveWorld, name: string) { await bots(this).pickNarrow(name); });
When("je demande un nouveau bot dans l'en-tête de la session", async function (this: OctaveWorld) { await bots(this).pickNarrow("New bot…"); });
When("j'ouvre le bot {texte} pendant que celui du bot {texte} redémarre", async function (this: OctaveWorld, next: string, name: string) {
  await fakeBots(this).relaunch(name);
  await expect(this.app.page).toHaveURL(/\/bots\//);
  await bots(this).open(next);
});
Then("la page n'a pas rouvert le bot {texte} d'elle-même", async function (this: OctaveWorld, name: string) {
  // Le temps que la page laisse à un moteur relancé, et une marge.
  await this.app.page.waitForTimeout(2500);
  expect(() => fakeBots(this).engineOf(name)).toThrow();
  await expect(this.app.page).toHaveURL(/\/bots\//);
});
When("le service relance le moteur du bot {texte}", async function (this: OctaveWorld, name: string) {
  relaunched.set(this, fakeBots(this).named(name).bot.sessionId!);
  await fakeBots(this).relaunch(name);
});
export const relaunched = new WeakMap<OctaveWorld, string>();
Then("la conversation du bot {texte} se rouvre sur une nouvelle session", async function (this: OctaveWorld, name: string) {
  await expect(this.app.page).not.toHaveURL(new RegExp(relaunched.get(this)!));
  await expect(this.app.page).toHaveURL(/\/sessions\//);
  await talks(this, name);
});
When("le moteur du bot {texte} tombe", async function (this: OctaveWorld, name: string) { await realBots(this).crash(name); });
When("le moteur du bot {texte} n'a plus accès au modèle : {texte}", function (this: OctaveWorld, name: string, problem: string) { realBots(this).unavailable(name, problem); });
When("le bot {texte} a eu {int} nouvelles à dire", function (this: OctaveWorld, name: string, count: number) { realBots(this).announce(name, count); });
When("les moteurs ne démarrent plus : {texte}", function (this: OctaveWorld, reason: string) { realBots(this).refusal = reason; });
When("les moteurs démarrent de nouveau", function (this: OctaveWorld) { realBots(this).refusal = undefined; });
When("le moteur du bot {texte} garde le modèle {texte} choisi dans la conversation", function (this: OctaveWorld, name: string, model: string) { realBots(this).configured(name, model); });
Then("la conversation du bot {texte} rejoint son nouveau moteur", async function (this: OctaveWorld, name: string) {
  await expect.poll(() => realBots(this).launches(name)).toBe(2);
  await talks(this, name);
});
When("j'ouvre l'adresse d'un bot qui n'existe plus", async function (this: OctaveWorld) { await this.app.visit("/bots/b_ffffffffffff/memory"); });

When("j'ouvre la vue {texte} du bot", async function (this: OctaveWorld, view: BotTab) { await panel(this).show(view); });
Then("la vue {texte} du bot est affichée", async function (this: OctaveWorld, view: BotTab) { await panel(this).checkShown(view); });
Then("le panneau du bot montre {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).headline).toContainText(text); });
Then("le panneau dit {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).root).toContainText(text); });
When("j'appuie sur Échap", async function (this: OctaveWorld) { await this.app.page.keyboard.press("Escape"); });
When("je ferme le panneau du bot par Échap", async function (this: OctaveWorld) { await panel(this).close.press("Escape"); });
Then("le panneau du bot est fermé", async function (this: OctaveWorld) { await expect(panel(this).root).toHaveCount(0); });
When("je rouvre le panneau du bot", async function (this: OctaveWorld) { await bots(this).openPanel.click(); });
Then("le panneau du bot cache la conversation", async function (this: OctaveWorld) {
  await expect(panel(this).root).toBeVisible();
  await expect(this.app.composer.message).toBeHidden();
});
const header = (world: OctaveWorld) => ({ files: new FilesPanel(world.app).shortcut, session: world.app.openPanel });
Then("l'en-tête propose les fichiers et le panneau de session", async function (this: OctaveWorld) {
  await expect(header(this).files).toBeVisible();
  await expect(header(this).session).toBeVisible();
});
Then("l'en-tête ne propose ni les fichiers ni le panneau de session", async function (this: OctaveWorld) {
  await expect(header(this).files).toHaveCount(0);
  await expect(header(this).session).toHaveCount(0);
});
Then("l'en-tête propose le panneau de session, sans les fichiers", async function (this: OctaveWorld) {
  // D'abord l'absence des fichiers : avant la liste des bots, l'en-tête d'une session montre les deux boutons.
  await expect(header(this).files).toHaveCount(0);
  await expect(header(this).session).toBeVisible();
});
When("le bot {texte} confie une vérification au sous-agent {texte}", function (this: OctaveWorld, name: string, agent: string) {
  admitWorker(fakeBots(this).engineOf(name), { id: "child:1", name: agent });
});
When("le sous-agent du bot {texte} a fini", function (this: OctaveWorld, name: string) { settleWorker(fakeBots(this).engineOf(name), "child:1", { status: "done" }); });
When("j'ouvre la vue {texte} de la conversation du bot {texte} par son adresse", async function (this: OctaveWorld, view: string, name: string) {
  await this.app.visit(`/sessions/${fakeBots(this).named(name).bot.sessionId}/${view}`);
  await expect(this.app.sessionPanel).toBeVisible();
  // Avant la liste des bots, l'en-tête est encore celui d'une session.
  await expect(bots(this).title).toHaveText(name);
});
When("j'ouvre l'adresse des canaux du bot {texte}", async function (this: OctaveWorld, name: string) { await this.app.visit(`/bots/${fakeBots(this).named(name).bot.id}/connections`); });
Then("le bouton du panneau du bot a le focus", async function (this: OctaveWorld) { await expect(bots(this).openPanel).toBeFocused(); });
When("je choisis {texte} dans le panneau", async function (this: OctaveWorld, name: string) { await panel(this).button(name).click(); });
When("je confirme {texte}", async function (this: OctaveWorld, name: string) { await panel(this).confirm(name); });
Then("le panneau demande de confirmer {texte}", async function (this: OctaveWorld, name: string) { await expect(panel(this).confirmation(name)).toBeVisible(); });
Then("le panneau refuse avec {texte}", async function (this: OctaveWorld, reason: string) { await expect(panel(this).alert).toContainText(reason); });
When("je réponds {texte} à {texte}", async function (this: OctaveWorld, answer: string, text: string) { await panel(this).decide(text, answer); });
Then("le panneau confirme {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).settled).toHaveText(text); });
