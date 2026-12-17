// Étapes de markdown.feature : réponses de l'agent écrites en Markdown, lues dans le fil par leurs rôles accessibles.
// « la réponse » est la dernière réponse complète du fil ; « le texte en cours » la réponse encore en écriture.
import { Given, Then } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { expectColoredTokens, textColors } from "../pages/code-colors.ts";
import { longestFreeze, watchFreezes } from "../pages/freezes.ts";
import { MarkdownView } from "../pages/markdown.ts";
import { ThreadDetails } from "../pages/thread-details.ts";
import { LIVE_TEXT, playTurns, writeLive } from "../support/fil.ts";
import type { OctaveWorld } from "../support/world.ts";

const answer = (world: OctaveWorld) => new MarkdownView(new ThreadDetails(world.app).lastAnswer);
const live = (world: OctaveWorld) => new MarkdownView(new ThreadDetails(world.app).streaming);

// Mise en place du moteur.

Given("un agent qui répond en Markdown :", function (this: OctaveWorld, markdown: string) {
  playTurns(this.engine, async () => markdown);
});

Given("un agent qui écrit en direct ce début de réponse, puis la finit par {texte} :", function (this: OctaveWorld, end: string, start: string) {
  playTurns(this.engine, async (_prompt, engine) => {
    writeLive(engine, start);
    await engine.wait(LIVE_TEXT);
    return `${start}\n\`\`\`\n\n${end}`;
  });
});

Given("un agent qui répond par {texte} répété {int} fois", function (this: OctaveWorld, word: string, count: number) {
  playTurns(this.engine, async () => Array.from({ length: count }, () => word).join(" "));
});

Given("un agent qui répond par un bloc de code {word} fait de {texte} répété {int} fois", function (this: OctaveWorld, lang: string, motif: string, count: number) {
  playTurns(this.engine, async () => `\`\`\`${lang}\n${motif.repeat(count)}\n\`\`\``);
});

Given("un navigateur qui mesure les gels de la page", function (this: OctaveWorld) {
  const previous = this.beforeOpen;
  this.beforeOpen = async page => { await previous?.(page); await watchFreezes(page); };
});

// Vérifications de la réponse complète.

Then("la réponse montre le titre {texte}", async function (this: OctaveWorld, name: string) {
  await expect(answer(this).heading(name)).toBeVisible();
});

Then("la réponse montre {texte} en gras", async function (this: OctaveWorld, text: string) {
  await expect(answer(this).strong(text)).toBeVisible();
});

Then("la réponse montre {texte} en italique", async function (this: OctaveWorld, text: string) {
  await expect(answer(this).emphasis(text)).toBeVisible();
});

Then("la réponse montre {texte} en gras et en italique", async function (this: OctaveWorld, text: string) {
  await expect(answer(this).strongEmphasis(text)).toBeVisible();
});

Then("la réponse montre le code {texte}", async function (this: OctaveWorld, text: string) {
  await expect(answer(this).inlineCode(text)).toBeVisible();
});

Then("la réponse montre la liste {texte}, {texte} et {texte}", async function (this: OctaveWorld, a: string, b: string, c: string) {
  await expect(answer(this).bulletItems).toHaveText([a, b, c]);
});

Then("la réponse montre la liste de tâches {texte} et {texte}", async function (this: OctaveWorld, a: string, b: string) {
  await expect(answer(this).bulletItems).toHaveText([a, b]);
});

Then("la réponse montre {texte} sous l'élément {texte}", async function (this: OctaveWorld, child: string, parent: string) {
  await expect(answer(this).nestedItems(parent)).toHaveText([child]);
});

Then("la réponse montre la liste numérotée {texte} et {texte}, à partir de {int}", async function (this: OctaveWorld, a: string, b: string, start: number) {
  const view = answer(this);
  await expect(view.orderedItems).toHaveText([a, b]);
  await expect(view.orderedList).toHaveAttribute("start", String(start));
});

Then("la réponse montre la citation {texte}", async function (this: OctaveWorld, text: string) {
  await expect(answer(this).quote).toHaveText(text, { useInnerText: true });
});

Then("la réponse montre le tableau :", async function (this: OctaveWorld, table: DataTable) {
  await expect(answer(this).tableRows).toHaveText(table.raw().map(row => row.join(" ")), { useInnerText: true });
});

Then("la colonne {texte} du tableau est alignée à droite", async function (this: OctaveWorld, name: string) {
  await expect(answer(this).columnHeader(name)).toHaveCSS("text-align", "right");
});

Then("la réponse montre le bloc de code {word} {texte}", async function (this: OctaveWorld, lang: string, code: string) {
  await expect(answer(this).codeBlockText(lang)).toHaveText(code);
});

Then("le bloc de code {word} de la réponse montre {texte}, {texte}, {texte} et {texte} chacun dans sa couleur, lisible sur son fond",
  async function (this: OctaveWorld, lang: string, a: string, b: string, c: string, d: string) {
    const view = answer(this);
    await expectColoredTokens(view.codeBlockText(lang), [a, b, c, d].map(text => view.codeToken(lang, text)));
  });

Then("le bloc de code sans langage de la réponse reste d'une seule couleur", async function (this: OctaveWorld) {
  const block = answer(this).plainCodeBlock;
  await expect(block).toBeVisible();
  expect(await textColors(block)).toHaveLength(1);
});

Then("la réponse montre tel quel le texte {texte}", async function (this: OctaveWorld, text: string) {
  await expect(answer(this).root).toContainText(text);
});

Then("aucune balise HTML de la réponse n'est devenue un élément de la page", async function (this: OctaveWorld) {
  const view = answer(this);
  await expect(view.root).toBeVisible();
  await expect(view.htmlElements).toHaveCount(0);
});

Then("les seuls liens de la réponse sont :", async function (this: OctaveWorld, table: DataTable) {
  const view = answer(this), rows = table.raw();
  await expect(view.links).toHaveText(rows.map(([name]) => name!));
  for (const [name, href] of rows) await expect(view.link(name!)).toHaveAttribute("href", href!);
});

Then("{texte} reste du texte dans la réponse", async function (this: OctaveWorld, text: string) {
  const view = answer(this);
  await expect(view.root).toContainText(text);
  await expect(view.link(text)).toHaveCount(0);
});

Then("la réponse montre les {int} {texte} tels quels, sans gras ni italique", async function (this: OctaveWorld, count: number, word: string) {
  const view = answer(this);
  await expect.poll(async () => (await view.root.textContent() ?? "").split(word).length - 1, { timeout: 10_000 }).toBe(count);
  await expect(view.anyEmphasis).toHaveCount(0);
});

Then("la réponse montre le bloc de code {word} fait des {int} {texte}", async function (this: OctaveWorld, lang: string, count: number, motif: string) {
  const block = answer(this).codeBlockText(lang);
  await expect.poll(async () => (await block.textContent() ?? "").split(motif).length - 1, { timeout: 10_000 }).toBe(count);
});

Then("la page n'a jamais gelé plus de {int} secondes", async function (this: OctaveWorld, seconds: number) {
  expect(await longestFreeze(this.app.page)).toBeLessThan(seconds * 1000);
});

Then("la page reste réactive après cette réponse", async function (this: OctaveWorld) {
  const composer = this.app.composer;
  await composer.waitLive();
  await composer.message.fill("La page répond encore.");
  await expect(composer.message).toHaveValue("La page répond encore.");
});

// Vérifications du texte en cours d'écriture.

Then("le texte en cours montre tel quel {texte}", async function (this: OctaveWorld, text: string) {
  await expect(live(this).root).toContainText(text);
});

Then("le texte en cours montre le bloc de code {word} {texte}", async function (this: OctaveWorld, lang: string, code: string) {
  await expect(live(this).codeBlockText(lang)).toHaveText(code);
});
