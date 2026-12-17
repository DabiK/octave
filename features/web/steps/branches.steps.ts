// Étapes de la vue Branches : les branches isolées se préparent côté moteur, le tour reste ouvert,
// puis la personne lit les fichiers et le diff, intègre ou abandonne une branche dans le panneau.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { BranchesPanel } from "../pages/branches.ts";
import { branchesOf, lineAddedPatch } from "../support/fake-branches.ts";
import type { FakeEngine } from "../support/fake-engine.ts";
import type { OctaveWorld } from "../support/world.ts";

const branches = (world: OctaveWorld) => new BranchesPanel(world.app);
/** Le panneau écrit les lignes retirées avec le signe moins typographique (U+2212) ; le trait d'union est accepté. */
const minus = (text: string) => text.replace(/-(?=\d)/g, "−");

/** Les branches n'existent que pendant un tour : le principal les lance au début du tour, qui reste ouvert jusqu'à la fin du scénario. */
function holdTurn(engine: FakeEngine): void {
  engine.turn = async (_prompt, current) => {
    branchesOf(current).launch();
    await current.wait("fin du tour des branches");
    return "Branches réglées.";
  };
}

Given("ces branches isolées, ouvertes pendant le tour :", function (this: OctaveWorld, rows: DataTable) {
  for (const row of rows.hashes()) {
    const files = row["fichiers modifiés"]!.split(",").map(file => file.trim()).filter(Boolean);
    if (row["état"] !== "terminée" && row["état"] !== "en cours") throw new Error(`État de branche inconnu : ${row["état"]}.`);
    branchesOf(this.engine).plan({ name: row.branche!, running: row["état"] === "en cours", files, patch: lineAddedPatch(row.branche!, files) });
  }
  holdTurn(this.engine);
});

Given("la branche isolée terminée {texte}, ouverte pendant le tour, dont le diff est :", function (this: OctaveWorld, name: string, patch: string) {
  const files = [...patch.matchAll(/^diff --git (?:"a\/(.+?)"|a\/(\S+))/gm)].map(match => match[1] ?? match[2]!);
  branchesOf(this.engine).plan({ name, running: false, files, patch: `${patch}\n` });
  holdTurn(this.engine);
});

When("j'ouvre la vue des branches", async function (this: OctaveWorld) {
  await branches(this).open();
});

Then("le panneau des branches liste les branches {texte}, {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string, third: string) {
  await expect(branches(this).choices).toHaveText([first, second, third]);
});

Then("le panneau des branches liste les branches {texte} et {texte}", async function (this: OctaveWorld, first: string, second: string) {
  await expect(branches(this).choices).toHaveText([first, second]);
});

Then("le panneau des branches montre la seule branche {texte}", async function (this: OctaveWorld, name: string) {
  const panel = branches(this);
  await expect(panel.title).toHaveText(`Branche ${name}`);
  await expect(panel.choices).toHaveCount(0);
});

Then("le panneau des branches montre la branche {texte} avec ces fichiers :", async function (this: OctaveWorld, name: string, rows: DataTable) {
  const panel = branches(this), expected = rows.hashes();
  await expect(panel.title).toHaveText(`Branche ${name}`);
  await expect(panel.files).toHaveCount(expected.length);
  for (const row of expected) await expect(panel.fileChange(row.fichier!)).toHaveText(minus(row.changement!));
});

Then("le panneau des branches compte {texte} sur toute la branche", async function (this: OctaveWorld, total: string) {
  await expect(branches(this).head).toContainText(minus(total));
});

When("je choisis la branche {texte}", async function (this: OctaveWorld, name: string) {
  const panel = branches(this);
  await panel.choice(name).click();
  await expect(panel.title).toHaveText(`Branche ${name}`);
});

Then("le panneau des branches dit que {texte} travaille encore, sans bouton pour l'intégrer", async function (this: OctaveWorld, name: string) {
  const panel = branches(this);
  await expect(panel.title).toHaveText(`Branche ${name}`);
  await expect(panel.stillRunning).toBeVisible();
  await expect(panel.mergeButton).toHaveCount(0);
  await expect(panel.discardButton).toHaveCount(0);
});

When("je demande d'intégrer la branche au projet", async function (this: OctaveWorld) {
  await branches(this).mergeButton.click();
});

When("je demande d'abandonner la branche", async function (this: OctaveWorld) {
  await branches(this).discardButton.click();
});

Then("le panneau des branches demande {texte}", async function (this: OctaveWorld, question: string) {
  await expect(branches(this).question(question)).toBeVisible();
});

When("je confirme l'intégration de la branche", async function (this: OctaveWorld) {
  const panel = branches(this);
  await expect(panel.question("Appliquer ces changements au projet ?")).toBeVisible();
  await panel.confirmMergeButton.click();
});

When("je confirme l'abandon de la branche", async function (this: OctaveWorld) {
  const panel = branches(this);
  // Le bouton qui confirme porte le même nom que celui qui demande : la question doit être affichée avant le clic.
  await expect(panel.question("Supprimer la copie et ses changements ?")).toBeVisible();
  await panel.discardButton.click();
});

Then("le panneau des branches signale {texte}", async function (this: OctaveWorld, message: string) {
  await expect(branches(this).alert).toHaveText(message);
});

When("j'ouvre le fichier {texte} de la branche", async function (this: OctaveWorld, path: string) {
  await branches(this).file(path).click();
});

Then("le diff de {texte} retire {texte} et ajoute {texte}", async function (this: OctaveWorld, path: string, removed: string, added: string) {
  const panel = branches(this);
  await expect(panel.diffLines(path, "remove")).toHaveText([`− ${removed}`]);
  await expect(panel.diffLines(path, "add")).toHaveText([`+ ${added}`]);
});

Then("le panneau des branches dit que {texte} est binaire, sans aperçu", async function (this: OctaveWorld, path: string) {
  const panel = branches(this);
  await expect(panel.file(path)).toHaveAttribute("aria-current", "true");
  await expect(panel.binaryNotice).toBeVisible();
  await expect(panel.diff(path)).toHaveCount(0);
});
