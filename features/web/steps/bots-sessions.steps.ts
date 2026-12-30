// Étapes des sessions qu'un bot lance (features/web/bots-sessions.feature) : sa vue « Sessions », et son nom dans la liste de la barre latérale.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SessionList } from "../pages/session-list.ts";
import { fakeBots } from "../support/fake-bots.ts";
import type { OctaveWorld } from "../support/world.ts";
import { panel } from "./bots.steps.ts";

const list = (world: OctaveWorld) => new SessionList(world.app.sidebar);

Given("le bot {texte} a lancé {texte}, qui a fini par {texte}", function (this: OctaveWorld, bot: string, title: string, reply: string) { fakeBots(this).launched(bot, title, { status: "done", reply }); });
Given("le bot {texte} a lancé {texte}, qui demande {texte}", function (this: OctaveWorld, bot: string, title: string, question: string) { fakeBots(this).launched(bot, title, { status: "asking", question }); });
Given("le bot {texte} a lancé {texte} après un message extérieur", function (this: OctaveWorld, bot: string, title: string) { fakeBots(this).launched(bot, title, { status: "working", fromOutside: true }); });
Given("un service qui refuse d'arrêter une session : {texte}", function (this: OctaveWorld, reason: string) { fakeBots(this).refusals.set("session-stop", reason); });
When("le bot {texte} apprend que {texte} a fini par {texte}", function (this: OctaveWorld, bot: string, title: string, reply: string) { fakeBots(this).sessionFinished(bot, title, reply); });
When("sa session {texte} réveille le bot {texte}, et il répond {texte}", function (this: OctaveWorld, title: string, bot: string, answer: string) {
  const { id } = fakeBots(this).named(bot).bot.sessions.find(item => item.title === title)!;
  fakeBots(this).engineOf(bot).event(`${id}:1`, "session", answer);
});

When("j'ouvre sa session {texte}", async function (this: OctaveWorld, title: string) { await panel(this).openSession(title); });
When("j'arrête sa session {texte}", async function (this: OctaveWorld, title: string) { await panel(this).sessionStop(title).click(); });
Then("sa session {texte} est {texte} et dit {texte}", async function (this: OctaveWorld, title: string, status: string, text: string) {
  await expect(panel(this).session(title)).toContainText(status);
  await expect(panel(this).session(title)).toContainText(text);
});
Then("sa session {texte} ne peut plus être arrêtée", async function (this: OctaveWorld, title: string) { await expect(panel(this).sessionStop(title)).toHaveCount(0); });

Then("la session {texte} de la liste vient de {texte}", async function (this: OctaveWorld, title: string, bot: string) { await expect(list(this).sessionStarter(title)).toHaveText(`Started by ${bot}`); });
Then("la session {texte} de la liste ne vient d'aucun bot", async function (this: OctaveWorld, title: string) {
  await expect(list(this).session(title)).toBeVisible();
  await expect(list(this).sessionStarter(title)).toHaveCount(0);
});
