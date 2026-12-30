import { Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { ServerSettings } from "../pages/server-settings.ts";
import type { OctaveWorld } from "../support/world.ts";

const view = (world: OctaveWorld) => new ServerSettings(world.app.page);
When("je demande l’action serveur {texte}", async function (this: OctaveWorld, label: string) { await view(this).request(label).click(); });
When("je confirme l’action serveur {texte}", async function (this: OctaveWorld, label: string) { await view(this).confirm(label).click(); });
Then("le serveur {texte} est en connexion manuelle", async function (this: OctaveWorld, host: string) { await expect(view(this).server(host)).toContainText("Manual only"); });
Then("les connexions automatiques au serveur {texte} sont activées", async function (this: OctaveWorld, host: string) { await expect(view(this).disable(host)).toBeEnabled(); });
When("je désactive les connexions automatiques au serveur {texte}", async function (this: OctaveWorld, host: string) { await view(this).disable(host).click(); });
