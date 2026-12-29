// Étapes de la mémoire d'un bot et de ses passages de consolidation.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { fakeBots } from "../support/fake-bots.ts";
import type { OctaveWorld } from "../support/world.ts";
import { current, panel, subject } from "./bots.steps.ts";

When("je cherche {texte} dans sa mémoire", async function (this: OctaveWorld, query: string) { await panel(this).search.fill(query); });
Then("sa mémoire liste ces souvenirs :", async function (this: OctaveWorld, table: DataTable) {
  const texts = table.raw().map(([text]) => text!);
  await expect(panel(this).facts.locator(".fact-text")).toHaveText(texts);
});
Then("sa mémoire dit {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).root).toContainText(text); });
Then("sa mémoire garde {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).fact(text)).toBeVisible(); });
Then("sa mémoire ne garde plus {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).facts.first()).toBeVisible();
  await expect(panel(this).fact(text)).toHaveCount(0);
});
When("je choisis le sujet {texte} sur la carte", async function (this: OctaveWorld, name: string) { await panel(this).subject(name).click(); });
Then("sa mémoire montre le sujet {texte} et ses {int} souvenirs", async function (this: OctaveWorld, name: string, count: number) {
  await expect(panel(this).headline).toHaveText(`${name} ${count} memories`);
  await expect(panel(this).facts).toHaveCount(count);
});
When("je filtre sa mémoire sur l'état {texte}", async function (this: OctaveWorld, state: string) { await panel(this).choose("State").selectOption({ label: state }); });
When("je ne montre que l'essentiel", async function (this: OctaveWorld) { await panel(this).button("Show only these").click(); });

When("j'ouvre le souvenir {texte}", async function (this: OctaveWorld, text: string) {
  current.set(this, text);
  await panel(this).openFact(text);
});
When("j'ouvre le souvenir {texte} de la veille ou d'avant", async function (this: OctaveWorld, text: string) {
  current.set(this, text);
  await panel(this).button(/^Show all/).click();
  await panel(this).openFact(text);
});
Then("ce souvenir porte la mention {texte}", async function (this: OctaveWorld, label: string) { await expect(panel(this).fact(subject(this))).toContainText(label); });
Then("le souvenir {texte} porte la mention {texte}", async function (this: OctaveWorld, text: string, label: string) { await expect(panel(this).fact(text)).toContainText(label); });
Then("sa fiche dit {texte} à la ligne {texte}", async function (this: OctaveWorld, text: string, label: string) { await expect(panel(this).detail(subject(this), label)).toContainText(text); });
When("je choisis {texte} sur ce souvenir", async function (this: OctaveWorld, name: string) { await panel(this).factButton(subject(this), name).click(); });
When("je le corrige en {texte}", async function (this: OctaveWorld, text: string) {
  await panel(this).factButton(subject(this), "Correct").click();
  const form = panel(this).form("What is true now");
  await form.getByRole("textbox", { name: "What is true now" }).fill(text);
  await form.getByRole("button", { name: "Save" }).click();
  current.set(this, text);
});
When("j'enregistre le souvenir, et le service tarde à répondre", async function (this: OctaveWorld) {
  fakeBots(this).hold("remember");
  await panel(this).root.getByLabel("About", { exact: true }).fill("lieux");
  await panel(this).button("Remember it").click();
});
Then("le souvenir {texte} ne s'ouvre pas par-dessus ma recherche", async function (this: OctaveWorld, text: string) {
  // L'ajout est fini quand son formulaire se ferme.
  await expect(panel(this).newFact).toHaveCount(0);
  await expect(panel(this).fact(text)).toHaveCount(0);
  expect(new URL(this.app.page.url()).hash).not.toContain("f_");
});
Then("la correction saisie reste {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).correction).toHaveValue(text); });
When("je commence à le corriger en {texte}", async function (this: OctaveWorld, text: string) {
  await panel(this).factButton(subject(this), "Correct").click();
  await panel(this).correction.fill(text);
});
Then("je peux continuer à écrire la correction", async function (this: OctaveWorld) { await expect(panel(this).correction).toBeFocused(); });
When("je commence à ajouter le souvenir {texte}", async function (this: OctaveWorld, text: string) {
  await panel(this).button("Add a memory").click();
  await panel(this).newFact.fill(text);
});
Then("le souvenir en cours d'ajout reste {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).newFact).toHaveValue(text); });
Then("je peux continuer à écrire le souvenir", async function (this: OctaveWorld) { await expect(panel(this).newFact).toBeFocused(); });
When("le bot {texte} note {texte}", async function (this: OctaveWorld, name: string, text: string) {
  const read = this.app.page.waitForResponse(response => response.url().endsWith("/api/bots") && !!response.request().postData()?.includes('"action":"memory"'));
  fakeBots(this).learn(name, [text]);
  await read;
});
When("le bot {texte} note {int} faits d'un coup", async function (this: OctaveWorld, name: string, count: number) {
  fakeBots(this).learn(name, Array.from({ length: count }, (_, i) => `Fait noté ${i + 1}.`));
  await expect(panel(this).fact(`Fait noté ${count}.`)).toBeVisible();
});
When("j'ouvre l'adresse du souvenir {texte} du bot {texte}", async function (this: OctaveWorld, text: string, name: string) {
  const { bot, facts } = fakeBots(this).named(name);
  current.set(this, text);
  await this.app.visit(`/sessions/${bot.sessionId}/bot/memory/${facts.find(fact => fact.text === text)!.id}`);
});
When("j'ouvre {texte} depuis ce passage", async function (this: OctaveWorld, text: string) {
  current.set(this, text);
  await panel(this).change(text).getByRole("button", { name: "Open", exact: true }).click();
});
Then("ce souvenir est ouvert sous mes yeux", async function (this: OctaveWorld) {
  await expect(panel(this).detail(subject(this), "From")).toBeVisible();
  await expect(panel(this).detail(subject(this), "From")).toBeInViewport();
});
When("je demande tous ses souvenirs, jusqu'au dernier", async function (this: OctaveWorld) {
  await panel(this).button(/^Show all/).click();
  await panel(this).toTheEnd("Show more");
});
Then("sa mémoire liste {int} souvenirs", async function (this: OctaveWorld, count: number) { await expect(panel(this).facts).toHaveCount(count); });
When("j'ajoute le souvenir {texte} sur {texte}", async function (this: OctaveWorld, text: string, about: string) {
  await panel(this).button("Add a memory").click();
  const form = panel(this).root.getByRole("form", { name: /^What should .* remember/ });
  await form.getByRole("textbox", { name: /^What should .* remember/ }).fill(text);
  await form.getByLabel("About", { exact: true }).fill(about);
  await form.getByRole("button", { name: "Remember it" }).click();
});

const room = new WeakMap<OctaveWorld, number>();
const used = async (world: OctaveWorld) => Number((await panel(world).room.getAttribute("aria-label"))!.split(" ")[0]!.replace(",", ""));
Then("l'essentiel occupe moins de place que sa limite", async function (this: OctaveWorld) {
  await expect(panel(this).room).toHaveAccessibleName(/^\d+ of 1,200 tokens used$/);
  room.set(this, await used(this));
});
Then("l'essentiel occupe plus de place qu'avant", async function (this: OctaveWorld) { await expect.poll(() => used(this)).toBeGreaterThan(room.get(this)!); });

// ---------------------------------------------------------------- Consolidation

Then("le passage a gardé ces changements :", async function (this: OctaveWorld, table: DataTable) {
  for (const [text, says] of table.raw()) await expect(panel(this).change(text!)).toContainText(says!);
});
Given("un passage du bot {texte} n'a pas su lire :", function (this: OctaveWorld, name: string, table: DataTable) {
  fakeBots(this).misread(name, table.raw().map(([op, reason]) => ({ op: op!, reason: reason! })));
});
When("je choisis le passage {texte}", async function (this: OctaveWorld, name: string) { await panel(this).pass(name).click(); });
When("le passage du bot {texte} se termine", function (this: OctaveWorld, name: string) { fakeBots(this).finishPass(name); });
