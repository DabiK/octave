// Étapes de la vue Variables : les Python simulés se préparent côté moteur, une cellule pousse l'instantané en direct,
// puis la personne lit la liste, les repères et le détail dans le panneau.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { VariablesPanel } from "../pages/variables.ts";
import { coordinationOf } from "../support/fake-coordination.ts";
import { pythonsOf } from "../support/fake-pythons.ts";
import type { OctaveWorld } from "../support/world.ts";

const variables = (world: OctaveWorld) => new VariablesPanel(world.app);
const rowsOf = (table: DataTable) => table.hashes().map(row => ({ name: row.nom!, type: row.type!, preview: row["aperçu"]! }));
const TURN_GATE = "fin du tour suivi par les variables";

Given("le Python de la session qui contient :", function (this: OctaveWorld, table: DataTable) {
  pythonsOf(this.engine).set("main", rowsOf(table));
});

Given("le Python du worker {texte} qui contient :", function (this: OctaveWorld, name: string, table: DataTable) {
  // Le worker est admis par la session : son nom apparaît dans le menu « Python de : ».
  pythonsOf(this.engine).set(coordinationOf(this.engine).agent(name), rowsOf(table));
});

Given("un tour de la session qui reste ouvert entre ses cellules", function (this: OctaveWorld) {
  this.engine.turn = async (_prompt, engine) => {
    await engine.wait(TURN_GATE);
    return "Calcul terminé.";
  };
});

When("une cellule de la session change ces variables :", async function (this: OctaveWorld, table: DataTable) {
  const rows = rowsOf(table), pythons = pythonsOf(this.engine);
  pythons.set("main", rows);
  this.engine.cell(rows.map(row => `${row.name} = …`).join("\n"));
  await pythons.cellEnded("main");
});

When("la session termine le tour resté ouvert", function (this: OctaveWorld) {
  this.engine.open(TURN_GATE);
});

When("j'envoie le message {texte} depuis le fil", async function (this: OctaveWorld, text: string) {
  await this.app.tab("Fil").click();
  await this.app.composer.send(text);
  await expect(this.app.thread.userMessage(text)).toHaveCount(1);
});

When("j'ouvre la vue des variables", async function (this: OctaveWorld) {
  await variables(this).open();
});

When("j'ouvre la variable {texte}", async function (this: OctaveWorld, name: string) {
  await variables(this).openVariable(name);
});

When("je relis les variables", async function (this: OctaveWorld) {
  await variables(this).reread.click();
});

When("je choisis le Python de {texte}", async function (this: OctaveWorld, name: string) {
  await variables(this).pythonOf.selectOption({ label: name });
});

Then("le panneau des variables montre :", async function (this: OctaveWorld, table: DataTable) {
  const panel = variables(this), expected = table.hashes();
  await expect(panel.rows).toHaveCount(expected.length);
  for (const row of expected) await expect(panel.cells(row.nom!)).toHaveText([row.type!, row.taille!, row["aperçu"]!]);
});

Then("le détail de la variable {texte} est ouvert, de type {texte}", async function (this: OctaveWorld, name: string, type: string) {
  const panel = variables(this);
  await expect(panel.detailTitle).toHaveText(name);
  await expect(panel.detailType).toHaveText(type);
});

Then("aucune variable n'est ouverte dans le panneau des variables", async function (this: OctaveWorld) {
  const panel = variables(this);
  await expect(panel.detailEmpty).toBeVisible();
  await expect(panel.detailTitle).toHaveCount(0);
});

Then("le panneau des variables suit le tour et attend la prochaine cellule", async function (this: OctaveWorld) {
  await expect(variables(this).liveStatus).toContainText("en attente de la prochaine cellule");
});

Then("le panneau des variables ne repère aucune variable", async function (this: OctaveWorld) {
  await expect(variables(this).marks).toHaveCount(0);
});

Then("le panneau des variables repère {texte} et {texte} comme nouvelles ou modifiées", async function (this: OctaveWorld, first: string, second: string) {
  const panel = variables(this);
  await expect(panel.mark(first)).toBeVisible();
  await expect(panel.mark(second)).toBeVisible();
  await expect(panel.marks).toHaveCount(2);
});

Then("le panneau des variables repère seulement {texte} comme nouvelle ou modifiée", async function (this: OctaveWorld, name: string) {
  const panel = variables(this);
  await expect(panel.mark(name)).toBeVisible();
  await expect(panel.marks).toHaveCount(1);
});

Then("le panneau des variables annonce un instantané de {int} noms dont {int} nouveaux ou modifiés", async function (this: OctaveWorld, names: number, changed: number) {
  // L'heure de l'instantané change à chaque exécution : seule sa forme est vérifiée.
  await expect(variables(this).liveStatus).toHaveText(new RegExp(`instantané de \\d{2}:\\d{2}:\\d{2} · ${names} noms · ${changed} nouveaux ou modifiés$`));
});

Then("le détail de la variable {texte} montre toujours {texte}, lu avant le tour", async function (this: OctaveWorld, name: string, value: string) {
  const panel = variables(this);
  await expect(panel.detailTitle).toHaveText(name);
  await expect(panel.detailValue).toHaveText(value);
  await expect(panel.detailFromBefore).toBeVisible();
});
