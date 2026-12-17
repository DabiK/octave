// Étapes de l'indicateur de contexte et du panneau de sa répartition (features/web/contexte.feature).
// Le moteur se prépare par le journal et par la lecture qu'il sert ; tout se vérifie dans la page.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ContextPanel } from "../pages/context-panel.ts";
import { bindBreakdown, compact, gauge, measure } from "../support/context-reading.ts";
import type { OctaveWorld } from "../support/world.ts";

const panel = (world: OctaveWorld) => new ContextPanel(world.app.page);

Given("un principal dont le fournisseur a mesuré le contexte à {jetons} jetons sur {jetons}", function (this: OctaveWorld, tokens: number, window: number) {
  measure(this, gauge(tokens, window, "usage"));
});

Given("un worker dont le contexte est estimé à {jetons} jetons sur {jetons}", function (this: OctaveWorld, tokens: number, window: number) {
  measure(this, gauge(tokens, window, "estimate"), "child:1");
});

Given("une répartition estimée de ce contexte :", function (this: OctaveWorld, table: DataTable) {
  bindBreakdown(this, table.hashes() as { portion: string; jetons: string; éléments: string }[]);
});

When("une compaction du principal ramène son contexte à {jetons} jetons estimés", function (this: OctaveWorld, tokens: number) {
  compact(this, gauge(tokens, 400_000, "estimate"));
});

When("j'ouvre le panneau du contexte", async function (this: OctaveWorld) {
  await panel(this).open();
  await expect(panel(this).root).toBeVisible();
});

Then("l'indicateur de contexte affiche {texte}", async function (this: OctaveWorld, label: string) {
  await expect(panel(this).gauge).toHaveText(label);
});

Then("le panneau du contexte donne le total {texte}, {texte}", async function (this: OctaveWorld, total: string, origin: string) {
  await expect(panel(this).total).toHaveText([total, origin]);
});

Then("le panneau du contexte répartit ainsi :", async function (this: OctaveWorld, table: DataTable) {
  const rows = table.hashes() as { portion: string; éléments: string; jetons: string; part: string }[];
  await expect(panel(this).partNames).toHaveText(rows.map(row => row.portion));
  for (const row of rows) await expect(panel(this).partCells(row.portion)).toHaveText([row.éléments, row.jetons, row.part]);
});

Then("le panneau du contexte précise {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).text(text)).toBeVisible();
});
