import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { FilesPanel } from "../pages/files-panel.ts";
import type { OctaveWorld } from "../support/world.ts";

const panel = (world: OctaveWorld) => new FilesPanel(world.app);

Given("un projet avec du code et un guide Markdown", function (this: OctaveWorld) {
  const folder = this.engine.log.identity.cwd;
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "icone.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  writeFileSync(join(folder, "src", "index.ts"), "const total = 42;\n");
  writeFileSync(join(folder, "guide.md"), "# Démarrage\n");
});

Given("un dépôt Git contenant une note {texte}", function (this: OctaveWorld, text: string) {
  const cwd = this.engine.log.identity.cwd;
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd });
  git("init", "-q");
  writeFileSync(join(cwd, "note.txt"), text);
  git("add", "--", "note.txt");
  git("-c", "user.name=Octave", "-c", "user.email=octave@example.test", "commit", "--no-gpg-sign", "-qm", "Note");
});

When("j'ouvre l'explorateur de fichiers", async function (this: OctaveWorld) {
  await panel(this).open();
});

When("je sélectionne {texte} dans l'explorateur", async function (this: OctaveWorld, name: string) {
  await panel(this).button(name).click();
});

When("je retourne à l'arborescence", async function (this: OctaveWorld) {
  await panel(this).button("Back to files").click();
});

When("j'affiche la source du fichier", async function (this: OctaveWorld) {
  await panel(this).button("Source").click();
});

When("je remplace le contenu du fichier par {texte} et l'enregistre", async function (this: OctaveWorld, text: string) {
  await panel(this).replace(text);
});

When("j'ouvre les changements Git du projet", async function (this: OctaveWorld) {
  await panel(this).button("Changes").click();
});

Then("le fichier affiche en couleur {texte}", async function (this: OctaveWorld, text: string) {
  await panel(this).checkColors(text);
});

Then("l'aperçu du fichier montre le titre {texte}", async function (this: OctaveWorld, name: string) {
  await expect(panel(this).heading(name)).toBeVisible();
});

Then("le fichier affiche le texte {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).source(text)).toBeVisible();
});

Then("le diff du projet retire {texte} et ajoute {texte}", async function (this: OctaveWorld, before: string, after: string) {
  await expect(panel(this).diff).toContainText(new RegExp(`-\\s*${before}`));
  await expect(panel(this).diff).toContainText(new RegExp(`\\+\\s*${after}`));
});

Then("les deux boutons du panneau sont côte à côte dans le fil", async function (this: OctaveWorld) {
  await panel(this).checkShortcuts();
});
When("j'ouvre les fichiers depuis le raccourci du fil", async function (this: OctaveWorld) {
  await panel(this).shortcut.click();
});
Then("l'image {texte} est visible dans le panneau", async function (this: OctaveWorld, name: string) {
  await panel(this).checkImage(name);
});
When("j'agrandis l'explorateur", async function (this: OctaveWorld) {
  await this.app.expandPanel.click();
});
Then("l'image {texte} et le dossier {texte} sont visibles ensemble", async function (this: OctaveWorld, image: string, directory: string) {
  await panel(this).checkImage(image);
  await expect(panel(this).button(directory)).toBeVisible();
});

When("je saisis {texte} dans le fichier sans enregistrer", async function (this: OctaveWorld, text: string) {
  await panel(this).button("Edit").click();
  await panel(this).editor.fill(text);
});
Then("la saisie du fichier contient encore {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).editor).toHaveValue(text);
});
