// Étapes de l'onglet Workflows (features/web/workflows.feature) : traces @observe écrites sur disque et lues par le vrai lanceur.
import { randomUUID } from "node:crypto";
import { Given, Then, When } from "@cucumber/cucumber";
import { expect } from "playwright/test";
import { WorkflowsPanel } from "../pages/workflows-panel.ts";
import { PAGE_FOLDER, homeLauncher } from "../support/home-launcher.ts";
import { writeWorkflowRun } from "../support/workflows.ts";
import type { OctaveWorld } from "../support/world.ts";

const panel = (world: OctaveWorld) => new WorkflowsPanel(world.app);
const pageFolder = (world: OctaveWorld) => homeLauncher(world).path(PAGE_FOLDER);

Given("une exécution {texte} de la session de la page", function (this: OctaveWorld, name: string) {
  const active = this.engines.get("principal") ?? this.engine;
  writeWorkflowRun(pageFolder(this), name, active.log.identity.sessionId);
});

Given("une exécution {texte} d'une autre session du dossier", function (this: OctaveWorld, name: string) {
  writeWorkflowRun(pageFolder(this), name, randomUUID());
});

Given("une ancienne exécution à plat {texte}", function (this: OctaveWorld, name: string) {
  writeWorkflowRun(pageFolder(this), name);
});

Given("une exécution {texte} de la session {texte}", function (this: OctaveWorld, name: string, message: string) {
  writeWorkflowRun(pageFolder(this), name, homeLauncher(this).pastId(message));
});

When("j'ouvre l'onglet Workflows", async function (this: OctaveWorld) {
  await panel(this).open();
});

Then("l'onglet Workflows montre l'exécution {texte}", async function (this: OctaveWorld, name: string) {
  await expect(panel(this).run(name)).toBeVisible();
});

Then("l'onglet Workflows ne montre pas l'exécution {texte}", async function (this: OctaveWorld, name: string) {
  await expect(panel(this).run(name)).toHaveCount(0);
});

Then("l'onglet Workflows dit {texte}", async function (this: OctaveWorld, text: string) {
  await expect(panel(this).text(text)).toBeVisible();
});

Given("une exécution en cours {texte} de la session de la page", function (this: OctaveWorld, name: string) {
  const launcher = homeLauncher(this);
  const started = Date.now() / 1000;
  const step = { id: 1, kind: "workflow", name, status: "running", depth: 0, started };
  launcher.workflows = async () => ({
    runs: [{ id: "live", name, origin: "python", started, status: "running", steps: [step], truncated: false }],
    ignored: 0, archived: 0,
  });
});
