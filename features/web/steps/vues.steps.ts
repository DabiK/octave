// Étapes des vues assemblées par l'agent : ce que montrent leurs composants, ce que la personne y choisit, ce que l'agent en reçoit.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { AssembledView } from "../pages/assembled-view.ts";
import { PinnedWidgetsPanel } from "../pages/pinned-widgets.ts";
import { benchView, reviewView, variantsView } from "../support/views.ts";
import type { AgentView } from "../support/views.ts";
import type { OctaveWorld } from "../support/world.ts";

const views = new WeakMap<OctaveWorld, AgentView>();
const agentView = (world: OctaveWorld): AgentView => {
  const view = views.get(world);
  if (!view) throw new Error("Aucune vue montrée par l'agent dans ce scénario.");
  return view;
};
const shown = (world: OctaveWorld, title: string) => new AssembledView(world.app.thread.widget(title));

Given("l'agent qui a montré la vue {texte}", function (this: OctaveWorld, title: string) {
  views.set(this, benchView(this.engine, title));
});

Given("l'agent qui a montré la vue {texte} et note chaque avis dans ses données", function (this: OctaveWorld, title: string) {
  views.set(this, (title === "Variantes" ? variantsView : reviewView)(this.engine, title));
});

When("l'agent ajoute à la vue {texte} un essai {texte} de {texte} sur {texte} à {texte}", function (this: OctaveWorld, _title: string, modele: string, outil: string, tache: string, cost: string) {
  const view = agentView(this);
  view.rows("essais").push({ tache, outil, cout: Number(cost.replace(",", ".")), modele, ratée: false });
  view.send();
});

When("je choisis l'onglet {texte} dans la vue {texte}", async function (this: OctaveWorld, name: string, title: string) {
  const tab = (await shown(this, title).ready()).tab(name);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
});

When("je réponds {texte} dans la vue {texte}", async function (this: OctaveWorld, answer: string, title: string) {
  await (await shown(this, title).ready()).choice(answer).click();
});

When("je réponds {texte} dans la carte {texte} de la vue {texte}", async function (this: OctaveWorld, answer: string, card: string, title: string) {
  await (await shown(this, title).ready()).choiceIn(card, answer).click();
});

Then("la carte {texte} de la vue {texte} contient les barres {texte}", async function (this: OctaveWorld, card: string, title: string, bars: string) {
  await expect(shown(this, title).barsIn(card)).toHaveText(bars.split(", "));
});

Then("la réponse {texte} est marquée dans la carte {texte} de la vue {texte}", async function (this: OctaveWorld, answer: string, card: string, title: string) {
  await expect(shown(this, title).choiceIn(card, answer)).toHaveAttribute("aria-pressed", "true");
});

Given("une personne qui demande moins d'animations", function (this: OctaveWorld) {
  this.contextOptions = { ...this.contextOptions, reducedMotion: "reduce" };
});

When("je réponds {texte} au clavier dans la vue {texte}", async function (this: OctaveWorld, answer: string, title: string) {
  await shown(this, title).choice(answer).press("Enter");
});

When("j'ouvre le constat {texte} de la vue {texte}", async function (this: OctaveWorld, name: string, title: string) {
  await (await shown(this, title).ready()).item(name).click();
});

When("l'agent ajoute en tête le constat {texte}", function (this: OctaveWorld, name: string) {
  const view = agentView(this);
  view.items.unshift({ titre: name, texte: "", avis: null });
  view.send();
});

When("je place le focus sur le bloc {texte} de la vue {texte}", async function (this: OctaveWorld, name: string, title: string) {
  await shown(this, title).block(name).focus();
});

When("l'agent passe le fichier {texte} à {int} lignes", async function (this: OctaveWorld, name: string, lines: number) {
  const view = agentView(this);
  view.rows("fichiers").find(row => row.chemin === name)!.lignes = lines;
  view.send();
  await expect(shown(this, view.title).block(name)).toHaveAccessibleName(new RegExp(String(lines)));
});

When("l'agent passe le fichier {texte} en cours", function (this: OctaveWorld, name: string) {
  const view = agentView(this);
  view.rows("fichiers").find(row => row.chemin === name)!.etat = "running";
  view.send();
});

When("l'agent passe le fichier {texte} en erreur et ignoré", function (this: OctaveWorld, name: string) {
  const view = agentView(this);
  Object.assign(view.rows("fichiers").find(row => row.chemin === name)!, { etat: "error", ignoré: true });
  view.send();
});

When("je survole le bloc {texte} de la vue {texte}", async function (this: OctaveWorld, name: string, title: string) {
  await (await shown(this, title).ready()).block(name).hover();
});

When("je place le focus sur la réponse {texte} de la vue {texte}", async function (this: OctaveWorld, answer: string, title: string) {
  await shown(this, title).choice(answer).focus();
});

Then("le contour du bloc {texte} de la vue {texte} est {texte}", async function (this: OctaveWorld, name: string, title: string, variable: string) {
  const view = shown(this, title), wanted = await view.themeColor(variable);
  await expect.poll(() => view.blockRing(name)).toBe(wanted);
});

When("je place le focus sur la réponse {texte} de la carte {texte} dans la vue {texte}", async function (this: OctaveWorld, answer: string, card: string, title: string) {
  await shown(this, title).choiceIn(card, answer).focus();
});

When("l'agent passe la mesure de {texte} à {int}", function (this: OctaveWorld, name: string, ms: number) {
  const view = agentView(this);
  view.items.find(row => row.titre === name)!.ms = ms;
  view.send();
});

When("le second clic d'un double-clic tombe sur le bloc {texte} de la vue {texte}", async function (this: OctaveWorld, file: string, title: string) {
  await shown(this, title).block(file).dispatchEvent("click", { detail: 2 });
});

When("je double-clique sur le bloc {texte} de la vue {texte}", async function (this: OctaveWorld, file: string, title: string) {
  await (await shown(this, title).ready()).block(file).dblclick();
});

Then("l'agent a reçu pour seules priorités {texte}", async function (this: OctaveWorld, files: string) {
  const view = agentView(this);
  await expect.poll(() => view.priorities.join(", ")).toBe(files);
});

When("je double-clique sur la réponse {texte} de la vue {texte}", async function (this: OctaveWorld, answer: string, title: string) {
  await (await shown(this, title).ready()).doubleAnswer(answer);
});

Then("les constats de la vue {texte} montrent qu'ils se déplient", async function (this: OctaveWorld, title: string) {
  await expect.poll(() => shown(this, title).foldMarks()).toEqual(["ouvert", "fermé"]);
});

When("l'agent retire {texte}", function (this: OctaveWorld, name: string) {
  const view = agentView(this);
  view.items.splice(view.items.findIndex(row => row.titre === name), 1);
  view.send();
});

Then("la vue {texte} ne montre plus la carte {texte}", async function (this: OctaveWorld, title: string, card: string) {
  await expect(shown(this, title).card(card)).toHaveCount(0);
});

Then("l'agent a reçu pour seules réponses {texte}", async function (this: OctaveWorld, answers: string) {
  const view = agentView(this);
  await expect.poll(() => view.answers.join(", ")).toBe(answers);
});

When("j'appuie sur Entrée dans la vue {texte}", async function (this: OctaveWorld, _title: string) {
  await this.app.page.keyboard.press("Enter");
});

Then("le constat {texte} de la vue {texte} a le focus", async function (this: OctaveWorld, name: string, title: string) {
  await expect(shown(this, title).item(name)).toBeFocused();
});

Then("le bloc {texte} de la vue {texte} est en cours et immobile", async function (this: OctaveWorld, name: string, title: string) {
  const view = shown(this, title);
  await expect(view.block(name)).toHaveAttribute("data-state", "running");
  expect(await view.blockMotion(name)).toBe("none");
});

When("je clique sur le bloc {texte} de la vue {texte}", async function (this: OctaveWorld, name: string, title: string) {
  await (await shown(this, title).ready()).block(name).click();
});

Then("la vue {texte} a pour titre {texte}", async function (this: OctaveWorld, title: string, text: string) {
  await expect(shown(this, title).title).toHaveText(text);
});

Then("la vue {texte} donne {texte} pour {texte}", async function (this: OctaveWorld, title: string, value: string, name: string) {
  await expect(shown(this, title).card(name)).toContainText(value);
});

Then("la vue {texte} montre les points :", async function (this: OctaveWorld, title: string, table: DataTable) {
  await expect.poll(() => shown(this, title).pointLabels()).toEqual(table.raw().map(([label]) => label!));
});

Then("le point {texte} a la couleur de {texte} dans la vue {texte}", async function (this: OctaveWorld, label: string, name: string, title: string) {
  const view = shown(this, title);
  const color = await view.card(name).evaluate(card => getComputedStyle(card).borderTopColor);
  await expect(view.point(label)).toHaveCSS("background-color", color);
});

Then("la vue {texte} compte {texte} constats triés", async function (this: OctaveWorld, title: string, count: string) {
  await expect(shown(this, title).count).toHaveText(count);
});

Then("le constat ouvert de la vue {texte} est {texte}", async function (this: OctaveWorld, title: string, name: string) {
  await expect(shown(this, title).openItem).toHaveText([name]);
});

Then("l'agent a noté {texte} pour {texte}", async function (this: OctaveWorld, answer: string, name: string) {
  const view = agentView(this);
  await expect.poll(() => view.items.find(row => row.titre === name)?.avis).toBe(answer);
});

Then("l'agent a reçu la priorité {texte}", async function (this: OctaveWorld, name: string) {
  const view = agentView(this);
  await expect.poll(() => view.priorities).toEqual([name]);
});

Then("les colonnes de la vue {texte} sont côte à côte", async function (this: OctaveWorld, title: string) {
  await expect.poll(() => shown(this, title).columnsAligned()).toBe(true);
});

Then("les colonnes de la vue épinglée {texte} sont l'une sous l'autre", async function (this: OctaveWorld, title: string) {
  const view = new AssembledView(new PinnedWidgetsPanel(this.app.page).shownWidget(title));
  await expect.poll(() => view.columnsAligned()).toBe(false);
});
