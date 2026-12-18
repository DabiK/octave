// Étapes de questions.feature : questions de l'agent au-dessus de la saisie, réponses, expiration et reprise après coupure.
// La coupure elle-même passe par les étapes de connexion.steps.ts (« la connexion au moteur tombe »…).
import { After, Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { QuestionsPanel } from "../pages/questions.ts";
import { fontSize } from "../pages/text-size.ts";
import type { QuestionOutcome } from "../pages/questions.ts";
import { questionDesk, releaseQuestions } from "../support/questions.ts";
import type { OctaveWorld } from "../support/world.ts";

const panel = (world: OctaveWorld) => new QuestionsPanel(world.app.page);

// Une attente de réponse encore ouverte se termine avant la fermeture du faux moteur.
After(function (this: OctaveWorld) { releaseQuestions(this); });

Given("un agent qui demande {texte} avec les options {texte} et {texte}, puis répond {texte} suivi de l'option reçue",
  function (this: OctaveWorld, text: string, first: string, second: string, prefix: string) {
    const desk = questionDesk(this);
    this.engine.turn = async () => {
      desk.ask(text, [first, second]);
      return `${prefix} ${await desk.wait(text)}`;
    };
  });

/** Tour qui pose une question, puis attend la fin du tour sans lire de réponse. */
function askThenWait(world: OctaveWorld, text: string, options: string[] = []): void {
  const desk = questionDesk(world);
  world.engine.turn = async (_prompt, engine) => {
    desk.ask(text, options);
    await engine.wait("fin du tour");
    desk.expireAll();
    return "Tour terminé sans réponse.";
  };
}

Given("un agent qui demande {texte}, puis attend la fin de son tour", function (this: OctaveWorld, text: string) { askThenWait(this, text); });

Given("un agent qui demande {texte} parmi {int} longues options, puis attend la fin de son tour", function (this: OctaveWorld, text: string, count: number) {
  const detail = " — garder la version relue, signée et archivée avec ses annexes, ses tableaux et ses notes de revue".repeat(3);
  askThenWait(this, text, Array.from({ length: count }, (_, index) => `rapport-trimestriel-${index + 1}.pdf${detail}`));
});

function askTwo(world: OctaveWorld, first: string, options: string[], second: string, notices: number): void {
  const desk = questionDesk(world);
  world.engine.turn = async (_prompt, engine) => {
    desk.ask(first, options);
    desk.ask(second);
    for (let step = 1; step <= notices; step++) desk.notify(`Étape ${step}`);
    await engine.wait("fin du tour");
    desk.expireAll();
    return "Tour terminé.";
  };
}

Given("un agent qui demande {texte} avec les options {texte} et {texte}, puis {texte}",
  function (this: OctaveWorld, first: string, a: string, b: string, second: string) { askTwo(this, first, [a, b], second, 0); });

Given("un agent qui demande {texte} avec les options {texte} et {texte}, puis {texte}, puis publie {int} messages d'avancement",
  function (this: OctaveWorld, first: string, a: string, b: string, second: string, notices: number) { askTwo(this, first, [a, b], second, notices); });

When("je choisis l'option {texte}", async function (this: OctaveWorld, option: string) {
  await panel(this).option(option).click();
});

When("j'écris la réponse libre {texte} sans l'envoyer", async function (this: OctaveWorld, text: string) {
  await panel(this).freeAnswer.fill(text);
});

When("je passe à la question suivante", async function (this: OctaveWorld) {
  await panel(this).next.click();
});

When("je réponds librement {texte}", async function (this: OctaveWorld, text: string) {
  await panel(this).answerFreely(text);
});

When("l'agent termine son tour sans attendre la réponse à sa question", function (this: OctaveWorld) {
  this.engine.open("fin du tour");
});

When("la question {texte} reçoit une réponse d'un autre client du moteur", function (this: OctaveWorld, text: string) {
  questionDesk(this).answerElsewhere(text, "réponse d'ailleurs");
});

Then("le panneau des questions montre {texte} avec les options {texte} et {texte}", async function (this: OctaveWorld, text: string, a: string, b: string) {
  const questions = panel(this);
  await expect(questions.question(text)).toBeVisible();
  await expect(questions.options).toHaveText([a, b]);
});

Then("la question {texte} s'écrit en {int} px", async function (this: OctaveWorld, text: string, size: number) {
  const question = panel(this).questionText(text);
  await expect(question).toBeVisible();
  expect(await fontSize(question)).toBe(size);
});

Then("le panneau des questions montre {texte}", async function (this: OctaveWorld, text: string) {
  const questions = panel(this);
  await expect(questions.question(text)).toBeVisible();
  await expect(questions.options).toHaveCount(0);
});

Then("le panneau des questions dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).status).toHaveText(text);
});

Then("le panneau des questions est à l'écran et dit {texte}", async function (this: OctaveWorld, text: string) {
  const questions = panel(this);
  await expect(questions.root).toBeInViewport();
  await expect(questions.status).toHaveText(text);
});

Then("le panneau des questions est fermé", async function (this: OctaveWorld) {
  await expect(panel(this).root).toBeHidden();
});

Then("la réponse libre contient encore {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).freeAnswer).toHaveValue(text);
});

Then("le fil montre le message d'avancement {texte} mais plus {texte} à l'écran", async function (this: OctaveWorld, last: string, first: string) {
  const questions = panel(this);
  await expect(questions.progress(last)).toBeInViewport();
  await expect(questions.progress(first)).not.toBeInViewport();
});

Then(/^le fil garde la question « ([^»]*) » (répondue|expirée|close pendant la coupure)$/, async function (this: OctaveWorld, text: string, outcome: QuestionOutcome) {
  const questions = panel(this);
  await expect(questions.history(text, outcome)).toBeVisible();
  await expect(questions.anyHistory(text)).toHaveCount(1);
});
