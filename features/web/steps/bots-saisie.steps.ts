// Étapes des réponses lentes, des saisies en cours et du focus dans les vues d'un bot.
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import type { BotCall } from "../../../gui/src/protocol/bots.ts";
import type { BotTab } from "../pages/bot-panel.ts";
import { fakeBots } from "../support/fake-bots.ts";
import type { OctaveWorld } from "../support/world.ts";
import { bots, panel, relaunched } from "./bots.steps.ts";

const slowly = async (world: OctaveWorld, action: string, button: RegExp) => {
  fakeBots(world).hold(action as BotCall["action"]);
  const asked = world.app.page.waitForRequest(request => request.url().endsWith("/api/bots") && !!request.postData()?.includes(`"action":"${action}"`));
  await panel(world).button(button).click();
  await asked;
};
When("j'enregistre, et le service tarde à répondre à {texte}", async function (this: OctaveWorld, action: string) { await slowly(this, action, /^(Create|Save)$/); });
When("je crée l'objectif {texte} fini quand {texte}, et le service tarde à répondre à {texte}", async function (this: OctaveWorld, title: string, doneWhen: string, action: string) {
  await panel(this).button("New goal").click();
  await panel(this).newGoal.fill(title);
  await panel(this).form("New goal").getByLabel("It is done when", { exact: true }).fill(doneWhen);
  await slowly(this, action, /^Create goal$/);
});
When("je règle {texte} sur {texte}, et le service tarde à répondre", async function (this: OctaveWorld, label: string, value: string) {
  fakeBots(this).hold("update");
  await panel(this).send(label, value);
});
Given("un service qui refuse de changer un réglage : {texte}", function (this: OctaveWorld, reason: string) { fakeBots(this).refusals.set("update", reason); });
When("la consolidation du bot {texte} passe à {texte} depuis une autre fenêtre", function (this: OctaveWorld, name: string, time: string) { fakeBots(this).consolidateAt(name, time); });
When("je tape {texte} dans {texte}, puis je quitte la fenêtre", async function (this: OctaveWorld, value: string, label: string) { await panel(this).setLeavingWindow(label, value); });
When("j'ouvre les réglages et je règle aussitôt {texte} sur {texte}", async function (this: OctaveWorld, label: string, value: string) { await panel(this).setAtOnce(label, value); });
When("le service répond enfin à {texte}", async function (this: OctaveWorld, action: string) {
  const answered = this.app.page.waitForResponse(response => !!response.request().postData()?.includes(`"action":"${action}"`));
  fakeBots(this).release(action as BotCall["action"]);
  await answered;
  // Le temps que la page réagisse à la réponse, si elle le fait.
  await this.app.page.waitForTimeout(400);
});
Then("la conversation reste remplacée par {texte}", async function (this: OctaveWorld, text: string) { await bots(this).doorSays(text); });
Then("la vue {texte} du bot reste affichée", async function (this: OctaveWorld, view: BotTab) { await panel(this).checkShown(view); });

When("j'écris {texte} dans {texte}", async function (this: OctaveWorld, text: string, label: string) { await panel(this).field(label).fill(text); });
When("j'ajoute {texte} dans {texte}", async function (this: OctaveWorld, text: string, label: string) {
  await panel(this).field(label).press("End");
  await panel(this).field(label).pressSequentially(` ${text}`);
});
Then("{texte} contient encore {texte}", async function (this: OctaveWorld, label: string, text: string) { await expect(panel(this).field(label)).toHaveValue(text); });
Then("l'objectif en cours d'envoi ne se modifie plus", async function (this: OctaveWorld) { await expect(panel(this).newGoal).toBeDisabled(); });

Then("la saisie d'un objectif est refermée", async function (this: OctaveWorld) { await expect(panel(this).newGoal).toBeHidden(); });
Then("{texte} reste ouvert dans le panneau", async function (this: OctaveWorld, name: string) { await expect(panel(this).button(name)).toHaveAttribute("aria-expanded", "true"); });

When("je crée une adresse à appeler {texte}", async function (this: OctaveWorld, name: string) {
  await panel(this).button("New automation").click();
  const form = panel(this).form("New automation");
  await form.getByRole("button", { name: "When called", exact: true }).click();
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel(/^What should/).fill("Classe la demande.");
  await form.getByRole("button", { name: "Create", exact: true }).press("Enter");
  await expect(panel(this).card(name)).toBeVisible();
});
Then("les secrets de {texte} sont montrés", async function (this: OctaveWorld, names: string) {
  await expect(panel(this).secret.getByRole("heading")).toHaveText(names.split(", ").map(name => `${name} is ready`));
});
When("je dis avoir gardé le secret de {texte}", async function (this: OctaveWorld, name: string) { await panel(this).secret.filter({ hasText: `${name} is ready` }).getByRole("button", { name: "I’ve saved the secret" }).click(); });

When("je choisis {texte} au clavier", async function (this: OctaveWorld, name: string) { await panel(this).button(name).press("Enter"); });
Then("le focus est sur {texte}", async function (this: OctaveWorld, name: string) { await expect(panel(this).button(name)).toBeFocused(); });
Then("le focus est dans l'encart du secret", async function (this: OctaveWorld) { await expect(panel(this).secret).toBeFocused(); });

When("le moteur du bot {texte} tombe entre mon message {texte} et le brouillon {texte}", async function (this: OctaveWorld, name: string, sent: string, draft: string) {
  const { composer } = this.app;
  relaunched.set(this, fakeBots(this).named(name).bot.sessionId!);
  fakeBots(this).ignoreMessages(name);
  await composer.message.fill(sent);
  await composer.message.press("Enter");
  await expect(composer.message).toHaveValue("");
  await composer.message.fill(draft);
  await fakeBots(this).crash(name);
});
Then("la zone de saisie contient exactement {texte} puis {texte}", async function (this: OctaveWorld, first: string, second: string) { await expect(this.app.composer.message).toHaveValue(`${first}\n${second}`); });
Given("un vieux texte {texte} gardé sans session dans le navigateur", async function (this: OctaveWorld, text: string) {
  await this.app.page.evaluate(value => localStorage.setItem("octave:brouillon:", value), text);
});

Given("le bot {texte} a tout écrit après un message extérieur", function (this: OctaveWorld, name: string) { fakeBots(this).swayed(name); });
Then("la décision {texte} prévient {texte}", async function (this: OctaveWorld, text: string, warning: string) {
  await panel(this).allDecisions();
  await expect(panel(this).decision(text)).toContainText(warning);
});
Then("le message à envoyer prévient {texte}", async function (this: OctaveWorld, warning: string) { await expect(panel(this).decision(/^Message to send/).first()).toContainText(warning); });
Given("un passage du bot {texte} qui n'a rien trouvé à changer", function (this: OctaveWorld, name: string) { fakeBots(this).misread(name, [], "Nothing to change."); });
Then("le panneau dit une seule fois {texte}", async function (this: OctaveWorld, text: string) { await expect(panel(this).root.getByText(text)).toHaveCount(1); });
