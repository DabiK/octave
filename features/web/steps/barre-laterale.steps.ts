// Étapes de la largeur de la barre latérale : poignée à la souris et au clavier, fenêtre étroite (features/web/barre-laterale.feature).
import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { SidebarResizer } from "../pages/sidebar-resizer.ts";
import type { OctaveWorld } from "../support/world.ts";

const resizer = (world: OctaveWorld) => new SidebarResizer(world.app.page);

Then("la barre latérale mesure {int} pixels de large", async function (this: OctaveWorld, width: number) {
  await expect.poll(() => resizer(this).width()).toBe(width);
});

When(/^je tire le bord de la barre latérale de (\d+) pixels vers la (droite|gauche)$/, async function (this: OctaveWorld, distance: string, side: string) {
  await resizer(this).drag(side === "droite" ? Number(distance) : -Number(distance));
});

When(/^j'appuie (\d+) fois sur la flèche (droite|gauche) du clavier, sur le bord de la barre latérale$/, async function (this: OctaveWorld, times: string, side: string) {
  await resizer(this).press(side === "droite" ? "ArrowRight" : "ArrowLeft", Number(times));
});

When("je double-clique sur le bord de la barre latérale", async function (this: OctaveWorld) {
  await resizer(this).handle.dblclick();
});

When("la fenêtre passe à {int} pixels de large", async function (this: OctaveWorld, width: number) {
  const page = this.app.page;
  await page.setViewportSize({ width, height: page.viewportSize()?.height ?? 720 });
});

When("je replie la barre des conversations", async function (this: OctaveWorld) {
  await this.app.sidebar.collapse.click();
});

Then("aucun trait ne borde la barre des conversations repliée", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.expand).toBeVisible();
  expect(await this.app.sidebar.foldedEdges()).toEqual([]);
});

When("je redéplie la barre des conversations au clavier", async function (this: OctaveWorld) {
  await this.app.sidebar.expand.press("Enter");
  await expect(this.app.sidebar.collapse).toBeFocused();
});

Then("seule la commande de réouverture de la barre des conversations reste à gauche", async function (this: OctaveWorld) {
  await expect(this.app.sidebar.root).toBeHidden();
  await expect(resizer(this).handle).toBeHidden();
  await expect(this.app.sidebar.expand).toBeVisible();
  await expect(this.app.sidebar.expand).toHaveAttribute("aria-expanded", "false");
});

Then("le fil et le panneau de droite sont visibles côte à côte", async function (this: OctaveWorld) {
  await this.app.checkSplitWithoutSidebar();
});
