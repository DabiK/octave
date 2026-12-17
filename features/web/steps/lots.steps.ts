// Étapes de la vue Lots : la coordination de l'équipe se prépare côté moteur, puis se lit dans le panneau.
import { Given, Then, When } from "@cucumber/cucumber";
import type { DataTable } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { LotsPanel } from "../pages/lots.ts";
import { coordinationOf } from "../support/fake-coordination.ts";
import type { OctaveWorld } from "../support/world.ts";

const rights = { lecture: "read", ajout: "append", écriture: "write" } as const;
const lots = (world: OctaveWorld) => new LotsPanel(world.app);
/** Temps relatif affiché, à une minute près : l'horloge tourne entre la préparation et la lecture. Motif « (3|4|5) » pour 4. */
const aroundMinutes = (minutes: number) => `(${[minutes - 1, minutes, minutes + 1].filter(value => value > 0).join("|")})`;

Given("une équipe où la session a lancé le worker {texte}", function (this: OctaveWorld, name: string) {
  coordinationOf(this.engine).agent(name);
});

Given("le tableau de lots {texte} de l'équipe :", function (this: OctaveWorld, table: string, rows: DataTable) {
  for (const row of rows.hashes()) {
    coordinationOf(this.engine).addLot(table, { id: row.lot!, title: row.titre || undefined, owner: row["réservé par"] || undefined, version: Number(row.version) });
  }
});

Given("l'espace partagé {texte} de l'équipe en version {int}", function (this: OctaveWorld, space: string, version: number) {
  coordinationOf(this.engine).addSpace(space, version);
});

Given("les droits de {texte} sur les espaces de l'équipe :", function (this: OctaveWorld, worker: string, rows: DataTable) {
  for (const row of rows.hashes()) {
    const right = rights[row.droit as keyof typeof rights];
    if (!right) throw new Error(`Droit inconnu : ${row.droit}.`);
    coordinationOf(this.engine).grant(worker, row.espace!, right);
  }
});

Given("le message {texte} de la session à {texte}, reçu il y a {int} minutes", function (this: OctaveWorld, text: string, to: string, minutes: number) {
  coordinationOf(this.engine).send("session", to, text, minutes * 60_000);
});

Given("la progression {texte} annoncée par {texte} à l'équipe", function (this: OctaveWorld, text: string, worker: string) {
  coordinationOf(this.engine).report(worker, text);
});

Given("le rappel {texte} de la session dans {int} minutes", function (this: OctaveWorld, message: string, minutes: number) {
  coordinationOf(this.engine).remind("session", { message, kind: "minutes", dueAt: Date.now() + minutes * 60_000 });
});

Given("le rappel {texte} de la session au changement du lot {texte} de {texte}", function (this: OctaveWorld, message: string, lot: string, space: string) {
  coordinationOf(this.engine).remind("session", { message, kind: "change", space, lot });
});

Given("le rappel {texte} de la session avant sa remise", function (this: OctaveWorld, message: string) {
  coordinationOf(this.engine).remind("session", { message, kind: "finish" });
});

When("j'ouvre la vue des lots", async function (this: OctaveWorld) {
  await lots(this).open();
});

Then("le panneau des lots montre le tableau {texte} avec {int} réservé(s) et {int} libre(s) :", async function (this: OctaveWorld, space: string, reserved: number, free: number, rows: DataTable) {
  const panel = lots(this);
  const plural = (count: number) => count > 1 ? "s" : "";
  await expect(panel.tableHeading(space)).toContainText(`${reserved} réservé${plural(reserved)} · ${free} libre${plural(free)}`);
  const expected = rows.hashes();
  await expect(panel.lotIds(space)).toHaveText(expected.map(row => row.lot!));
  for (const row of expected) {
    await expect(panel.lot(space, row.lot!).getByRole("cell")).toHaveText([row.titre!, row["état"]!, row["propriétaire"]!, row.version!]);
  }
});

Then("le panneau des lots montre l'espace {texte} en version {int}", async function (this: OctaveWorld, space: string, version: number) {
  await expect(lots(this).spaces).toContainText(`${space} · v${version}`);
});

Then("le panneau des lots montre les droits de {texte} : {texte} et {texte}", async function (this: OctaveWorld, worker: string, first: string, second: string) {
  const row = lots(this).rightsOf(worker);
  await expect(row).toContainText(first);
  await expect(row).toContainText(second);
});

Then("le panneau des lots montre le message {texte} de la session à {texte}, reçu il y a {int} minutes à une minute près", async function (this: OctaveWorld, text: string, to: string, minutes: number) {
  const panel = lots(this);
  await expect(panel.entryLine(panel.messages, text)).toHaveText(new RegExp(`^session → ${to} · il y a ${aroundMinutes(minutes)} min$`));
});

Then("le panneau des lots montre la progression {texte} de {texte}", async function (this: OctaveWorld, text: string, worker: string) {
  const panel = lots(this);
  await expect(panel.entryLine(panel.messages, text)).toHaveText(`${worker} · progression`);
});

Then("le panneau des lots dit que le rappel {texte} de la session tombe dans {int} minutes à une minute près", async function (this: OctaveWorld, message: string, minutes: number) {
  const panel = lots(this);
  await expect(panel.entryLine(panel.reminders, message)).toHaveText(new RegExp(`^session · dans ${aroundMinutes(minutes)} min$`));
});

Then("le panneau des lots dit que le rappel {texte} de la session tombe {texte}", async function (this: OctaveWorld, message: string, due: string) {
  const panel = lots(this);
  await expect(panel.entryLine(panel.reminders, message)).toHaveText(`session · ${due}`);
});
