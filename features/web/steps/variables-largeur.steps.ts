// Étapes de la largeur du détail de la vue Variables : bord gauche du détail à la souris et au clavier
// (features/web/variables-largeur.feature). La fenêtre, la barre latérale et la réouverture ont leurs étapes ailleurs.
import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { VariablesDetailResizer } from "../pages/variables-detail-resizer.ts";
import type { OctaveWorld } from "../support/world.ts";

const resizer = (world: OctaveWorld) => new VariablesDetailResizer(world.app.page);

Then("le détail des variables mesure {int} pixels de large", async function (this: OctaveWorld, width: number) {
  await expect.poll(() => resizer(this).detailWidth()).toBe(width);
});

Then("la liste des variables mesure {int} pixels de large", async function (this: OctaveWorld, width: number) {
  await expect.poll(() => resizer(this).listWidth()).toBe(width);
});

When(/^je tire le bord du détail des variables de (\d+) pixels vers la (droite|gauche)$/, async function (this: OctaveWorld, distance: string, side: string) {
  await resizer(this).drag(side === "droite" ? Number(distance) : -Number(distance));
});

When(/^j'appuie (\d+) fois sur la flèche (droite|gauche) du clavier, sur le bord du détail des variables$/, async function (this: OctaveWorld, times: string, side: string) {
  await resizer(this).press(side === "droite" ? "ArrowRight" : "ArrowLeft", Number(times));
});

When("j'appuie sur le bord du détail des variables sans le tirer", async function (this: OctaveWorld) {
  await resizer(this).pressWithoutDrag();
});

When("je double-clique sur le bord du détail des variables", async function (this: OctaveWorld) {
  await resizer(this).handle.dblclick();
});
