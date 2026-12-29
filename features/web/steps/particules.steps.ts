// Étapes des particules : le logo du fond et les grains lâchés par un clic (features/web/particules.feature).
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { HomePanel } from "../pages/home.ts";
import { ParticlesView } from "../pages/particles.ts";
import type { OctaveWorld } from "../support/world.ts";

const particles = (world: OctaveWorld) => new ParticlesView(world.app.page);

Then("le logo du fond bouge", async function (this: OctaveWorld) {
  await expect.poll(() => particles(this).watchLogo()).toEqual({ drawn: true, moved: true });
});

Then("le logo est dessiné en points clairs", async function (this: OctaveWorld) {
  // Le logo s'est posé : ce qu'il montre alors, il le garde.
  await particles(this).grains.waitFor({ state: "hidden" });
  await this.app.page.waitForTimeout(1500);
  expect(await particles(this).logoStrength()).toBeGreaterThan(0.6);
});

Then("le logo du fond reste dessiné sans bouger", async function (this: OctaveWorld) {
  // Il ralentit avant de s'arrêter, puis ne repart pas tant que le tour dure.
  await expect.poll(() => particles(this).watchLogo(), { timeout: 8000 }).toEqual({ drawn: true, moved: false });
  expect(await particles(this).watchLogo()).toEqual({ drawn: true, moved: false });
});

When("le logo du fond a eu le temps de ralentir", async function (this: OctaveWorld) { await this.app.page.waitForTimeout(3000); });

Then("le logo du fond s'écarte sous la souris", async function (this: OctaveWorld) {
  const { before, after } = await particles(this).pointAtLogo();
  expect(before).toBeGreaterThan(8);
  expect(after).toBeLessThan(before / 2);
});

Then("le petit logo d'attente s'anime à vue d'œil", async function (this: OctaveWorld) {
  await expect(particles(this).waitingLogo).toBeVisible();
  expect(await particles(this).waitingLogoChange()).toBeGreaterThan(0.35);
});

/** Éclat le plus faible du logo pendant l'ouverture des réglages, 1 étant son éclat une fois posé. */
const dimmest = new WeakMap<OctaveWorld, number>();

When("j'ouvre les réglages en regardant le logo du fond", async function (this: OctaveWorld) {
  const [lowest] = await Promise.all([particles(this).dimmestLogo(1500), this.app.sidebar.settings.click()]);
  dimmest.set(this, lowest);
});

Then("le logo du fond s'est éteint sur place avant de se rallumer", function (this: OctaveWorld) {
  // En vol, les points restent allumés d'une place à l'autre.
  expect(dimmest.get(this)).toBeLessThan(0.6);
});

/** Les grains de l'arrivée dans la vue sont retombés : ceux qu'on compte ensuite viennent du geste. */
async function countGrains(world: OctaveWorld) {
  await expect(particles(world).grains).toBeHidden();
  await particles(world).recordGrains();
}

When("les grains de l'ouverture sont retombés", async function (this: OctaveWorld) { await countGrains(this); });

When("un message {texte} arrive d'une autre fenêtre", async function (this: OctaveWorld, text: string) {
  await countGrains(this);
  this.engine.userMessage(text);
});

When("je clique dans la zone de saisie", async function (this: OctaveWorld) {
  await countGrains(this);
  await this.app.composer.message.click();
  await expect(this.app.composer.message).toBeFocused();
});

Then("moins de {int} grains apparaissent, sans prendre aucun clic", async function (this: OctaveWorld, count: number) {
  await expect.poll(async () => (await particles(this).grainsSeen()).most).toBeGreaterThan(0);
  await expect(particles(this).grains).toBeHidden();
  const seen = await particles(this).grainsSeen();
  expect(seen).toMatchObject({ shown: 1, covered: 0 });
  expect(seen.most).toBeLessThan(count);
});

Then("plus de {int} grains apparaissent", async function (this: OctaveWorld, count: number) {
  await expect.poll(async () => (await particles(this).grainsSeen()).most).toBeGreaterThan(count);
});

Then("les grains disparaissent", async function (this: OctaveWorld) {
  await expect(particles(this).grains).toBeHidden();
});

Then("aucun grain n'apparaît", async function (this: OctaveWorld) {
  // Deux images du logo laissent passer une demi-seconde : plus que la vie d'un grain.
  await particles(this).watchLogo();
  expect(await particles(this).grainsSeen()).toEqual({ shown: 0, most: 0, covered: 0 });
});

Given("une page dont on peut avancer l'horloge", function (this: OctaveWorld) { this.beforeOpen = page => ParticlesView.prepareClock(page); });

When("j'écris un premier message de six lignes dans une fenêtre haute", async function (this: OctaveWorld) {
  // Assez haute pour que l'accueil soit centré : sa question remonte quand la saisie grandit.
  await this.app.setWindowHeight(1000);
  await this.app.page.waitForTimeout(1500);
  await new HomePanel(this.app.page).message.fill("ligne\n".repeat(6));
});

When("je laisse la souris sur la page pendant deux minutes", async function (this: OctaveWorld) { await particles(this).leaveMouse(120); });

When("je bouge la souris", async function (this: OctaveWorld) { await particles(this).moveMouse(); });

Then("la page ne redessine plus rien", async function (this: OctaveWorld) {
  // Le logo ralentit avant de s'arrêter.
  await expect.poll(() => particles(this).logoRedraws(), { timeout: 8000 }).toBe(0);
});

Then("le logo est centré au-dessus de la question de l'accueil", async function (this: OctaveWorld) {
  // Les bras nagent : le centre du dessin bouge de quelques pixels autour de celui du logo.
  await expect(async () => {
    const { aside, over } = await particles(this).logoAgainst(new HomePanel(this.app.page).question);
    expect(aside).toBeLessThan(16);
    expect(over).toBe(0);
  }).toPass({ timeout: 5000 });
});

When("je fais défiler l'accueil dans une fenêtre basse", async function (this: OctaveWorld) {
  expect(await particles(this).scrollHome(new HomePanel(this.app.page).root)).toBeGreaterThan(30);
});

Then("la pastille de la session en cours est dessinée", async function (this: OctaveWorld) {
  await expect.poll(() => particles(this).workingDotDrawn()).toBe(true);
});

Then("le texte d'attente du fil reste lisible", async function (this: OctaveWorld) {
  expect(await particles(this).waitingTextOpacity()).toBe(1);
});

Then("la page ne dessine aucune particule", async function (this: OctaveWorld) {
  await expect(particles(this).logo).toBeHidden();
  await expect(particles(this).grains).toBeHidden();
});
