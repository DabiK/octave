// Étapes des serveurs et du déplacement d'une session (features/web/serveurs.feature).
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { PastSessionView } from "../pages/past-session.ts";
import { ServersView } from "../pages/servers.ts";
import { SessionList } from "../pages/session-list.ts";
import { READY, fakeServers } from "../support/fake-servers.ts";
import type { OctaveWorld } from "../support/world.ts";

const view = (world: OctaveWorld) => new ServersView(world.app.page);

Given("le serveur {texte} prêt", function (this: OctaveWorld, host: string) { fakeServers(this).ready(host); });
Given("le serveur {texte} sans Octave", function (this: OctaveWorld, host: string) {
  const { hello: _absent, ...facts } = READY;
  fakeServers(this).machines.set(host, { ...facts, octave: false, moves: false, boot: false });
});
Given("le serveur {texte} joint en root, avec Octave dans le compte {texte}", function (this: OctaveWorld, host: string, account: string) {
  const { hello: _absent, ...facts } = READY, { machines } = fakeServers(this);
  machines.set(host, { ...facts, user: "root", root: true, octave: false, moves: false, boot: false, account: true, accountOctave: true });
  machines.set(`${account}@${host}`, READY);
});

When("je choisis {texte} dans le menu « Local »", async function (this: OctaveWorld, name: string) {
  await view(this).place.click();
  await view(this).placeItem(name).click();
});
Then("le menu « Local » demande d'abord un message avant de continuer sur {texte}", async function (this: OctaveWorld, host: string) {
  await view(this).place.click();
  const item = view(this).placeItem(`Continue on ${host}`);
  await expect(item).toBeDisabled();
  await expect(item).toContainText("Send a message first");
});

When("je vérifie le serveur {texte}", async function (this: OctaveWorld, host: string) { await view(this).check(host); });
Then("l'étape {texte} est {texte}", async function (this: OctaveWorld, step: string, state: string) {
  await expect(view(this).step(step).getByRole("heading")).toContainText(state);
});
Then("l'étape {texte} propose la commande {texte}", async function (this: OctaveWorld, step: string, command: string) {
  await expect(view(this).step(step).getByText(command, { exact: true })).toBeVisible();
});
Then("le serveur {texte} est prêt", async function (this: OctaveWorld, host: string) { await expect(view(this).server(host)).toContainText("Ready"); });
Then("le serveur {texte} n'est pas prêt", async function (this: OctaveWorld, host: string) { await expect(view(this).server(host)).toContainText("Not ready"); });
Then("la liste des serveurs ne montre pas {texte}", async function (this: OctaveWorld, host: string) { await expect(view(this).server(host)).toHaveCount(0); });
When("je passe au compte {texte}", async function (this: OctaveWorld, host: string) { await this.app.page.getByRole("button", { name: `Use ${host}`, exact: true }).click(); });
When("j'ouvre l'étape {texte} dans le terminal et qu'elle installe Octave sur {texte}", async function (this: OctaveWorld, step: string, host: string) {
  const servers = fakeServers(this);
  await view(this).step(step).getByRole("button", { name: "Open in Terminal", exact: true }).click();
  await expect.poll(() => servers.terminals).toEqual([expect.stringContaining("install.sh")]);
  servers.machines.set(host, READY);
});
When("je reviens dans l'app", async function (this: OctaveWorld) { await view(this).returnToApp(); });

When("je demande à continuer la session passée {texte} sur un serveur", async function (this: OctaveWorld, title: string) {
  await new SessionList(this.app.sidebar).chooseSessionOption(title, "Continue on a server");
});
When("je demande à voir ce qui part", async function (this: OctaveWorld) { await view(this).review.click(); });
Then("la fenêtre montre ce qui part, et que {texte} reste ici", async function (this: OctaveWorld, file: string) {
  await expect(view(this).dialog.getByRole("heading", { name: "Goes there", exact: true })).toBeVisible();
  await expect(view(this).dialog.getByRole("checkbox", { name: file })).not.toBeChecked();
});
When("j'ajoute {texte} et j'accepte le déplacement", async function (this: OctaveWorld, file: string) {
  await view(this).dialog.getByRole("checkbox", { name: file }).check();
  await view(this).button("Move with 1 extra item").click();
});
When("j'ajoute {texte} et j'accepte le déplacement d'un double-clic", async function (this: OctaveWorld, file: string) {
  await view(this).dialog.getByRole("checkbox", { name: file }).check();
  await view(this).button("Move with 1 extra item").click();
  await view(this).secondClick(view(this).button("Move session"));
  // La page a relu le déplacement : un accord donné par ce clic se verrait.
  const servers = fakeServers(this), { reads } = servers;
  await expect.poll(() => servers.reads).toBeGreaterThan(reads + 1);
});
When("j'accepte le déplacement", async function (this: OctaveWorld) { await view(this).button("Move session").click(); });
When("le fichier {texte} disparaît du projet", function (this: OctaveWorld, file: string) { fakeServers(this).unreadable = file; });
Given("un déplacement vers {texte} dont la fin s'est perdue", function (this: OctaveWorld, host: string) { fakeServers(this).lose(host); });
Then("la fenêtre du déplacement dit {texte}", async function (this: OctaveWorld, text: string) { await expect(view(this).dialog).toContainText(text); });
When("je ferme le résultat du déplacement", async function (this: OctaveWorld) { await view(this).button("Close").click(); });
Then("aucune fenêtre de déplacement ne revient", async function (this: OctaveWorld) {
  await expect(view(this).place).toBeVisible();
  await expect(view(this).dialog).toHaveCount(0);
});
When("je réduis la fenêtre du déplacement", async function (this: OctaveWorld) { await view(this).button("Hide").click(); });
Then("l'envoi vers {texte} reste visible, sans annoncer de panne", async function (this: OctaveWorld, host: string) {
  await expect(view(this).capsule("Sending the session… 20 KB of 54 KB")).toBeVisible();
  await expect(this.app.composer.message).toHaveAttribute("placeholder", `This session is moving to ${host}`);
  await expect(view(this).banner).toHaveCount(0);
});
When("le serveur a tout reçu", function (this: OctaveWorld) { fakeServers(this).arrive(); });
Then("la fenêtre donne la commande pour continuer sur {texte}", async function (this: OctaveWorld, host: string) {
  await expect(view(this).title).toHaveText(`Now on ${host}`);
  await expect(view(this).dialog.getByText(new RegExp(`^ssh -t ${host} .*--resume`))).toBeVisible();
});
Then("{texte} est parti avec la session", function (this: OctaveWorld, file: string) { expect(fakeServers(this).included).toEqual([file]); });
When("je ferme la fenêtre du déplacement", async function (this: OctaveWorld) { await view(this).button("Done").click(); });
Then("la session relue {texte} dit qu'elle est sur {texte}", async function (this: OctaveWorld, message: string, host: string) {
  const past = new PastSessionView(this.app.page);
  await expect(past.userMessage(message)).toHaveCount(1);
  await expect(past.root.getByText(`Moved to ${host}`)).toBeVisible();
});
When("je garde la session ici puis je la rouvre", async function (this: OctaveWorld) {
  await view(this).button("Keep it here").click();
  await view(this).button("Reopen it here").click();
});

Then("le menu « Local » demande d’enregistrer les fichiers avant de continuer sur {texte}", async function (this: OctaveWorld, host: string) {
  await view(this).place.click();
  const item = view(this).placeItem(`Continue on ${host}`);
  await expect(item).toBeDisabled();
  await expect(item).toContainText("Save your file edits first");
});

Given("un retour de {texte} avec un conflit Git", function (this: OctaveWorld, host: string) { fakeServers(this).reviewReturn(host); });
Then("je peux choisir un worktree mais pas encore écraser le conflit", async function (this: OctaveWorld) {
  await expect(view(this).button("Use separate worktree")).toBeEnabled();
  await expect(view(this).button("Overwrite conflicts")).toBeDisabled();
});
