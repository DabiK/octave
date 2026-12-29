// Étapes de l'indicateur du fournisseur et du panneau de ses quotas et de sa consommation (features/web/fournisseur.feature).
// Le moteur sert une analytique préparée (support/fake-provider-usage.ts) ; tout se vérifie dans la page.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ProviderPanel } from "../pages/provider-panel.ts";
import { announceLimits, consumed, noUsage, readUsageEndpoint } from "../support/fake-provider-usage.ts";
import type { ConsumptionRow, WindowRow } from "../support/fake-provider-usage.ts";
import type { OctaveWorld } from "../support/world.ts";

const panel = (world: OctaveWorld) => new ProviderPanel(world.app.page);

/** Texte attendu entier, où « … » tient la place d'un nombre qui dépend de l'heure. */
function shown(text: string): RegExp {
  const parts = text.split("…").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join("\\d+")}$`);
}

Given("des limites annoncées par ChatGPT il y a {int} secondes :", function (this: OctaveWorld, seconds: number, table: DataTable) {
  announceLimits(this, "openai", seconds, table.hashes() as unknown as WindowRow[]);
});

Given("la consommation de la session chez ChatGPT :", function (this: OctaveWorld, table: DataTable) {
  consumed(this, "openai", table.hashes() as unknown as ConsumptionRow[]);
});

Given("aucune limite ni consommation reçue des fournisseurs", function (this: OctaveWorld) {
  noUsage(this);
});

Given("le point d'usage d'OpenCode Go lu il y a {int} secondes :", function (this: OctaveWorld, seconds: number, table: DataTable) {
  readUsageEndpoint(this, "opencode-go", seconds, table.hashes() as unknown as WindowRow[]);
});

Given("le point d'usage d'OpenCode Go lu il y a {int} secondes, sans fenêtre : {texte}", function (this: OctaveWorld, seconds: number, reason: string) {
  readUsageEndpoint(this, "opencode-go", seconds, [], reason);
});

When("j'ouvre le panneau du fournisseur", async function (this: OctaveWorld) {
  await panel(this).open();
  await expect(panel(this).root).toBeVisible();
});

Then("l'indicateur du fournisseur affiche {texte}", async function (this: OctaveWorld, label: string) {
  await expect(panel(this).gauge).toHaveText(label);
});

Then("le panneau du fournisseur titre {texte}", async function (this: OctaveWorld, title: string) {
  await expect(panel(this).text(shown(title))).toBeVisible();
});

Then("le panneau du fournisseur dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).text(text)).toBeVisible();
});

When("une autre session change le compte ChatGPT et que {int} secondes passent", async function (this: OctaveWorld, seconds: number) {
  await panel(this).elapse(2);
  announceLimits(this, "openai", 0, []);
  await panel(this).elapse(seconds);
});

Then("le panneau du fournisseur propose de gérer les quotas dans ChatGPT", async function (this: OctaveWorld) {
  const link = panel(this).manageUsage;
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "https://chatgpt.com/settings/usage");
  await expect(link).toHaveAttribute("target", "_blank");
});

Then("le panneau du fournisseur montre ces fenêtres :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes() as { fenêtre: string; détail: string }[];
  await expect(panel(this).windowLabels).toHaveText(rows.map(row => row.fenêtre));
  await expect(panel(this).windowDetails).toHaveText(rows.map(row => shown(row.détail)));
});

Then("le panneau du fournisseur compte cette consommation :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes() as { modèle: string; appels: string; entrée: string; "dont cache lu": string; sortie: string }[];
  await expect(panel(this).consumptionModels).toHaveText(rows.map(row => row.modèle));
  for (const row of rows) await expect(panel(this).consumptionCells(row.modèle)).toHaveText([row.appels, row.entrée, row["dont cache lu"], row.sortie]);
});
