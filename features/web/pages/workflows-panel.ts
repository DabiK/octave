// Page object de l'onglet Workflows du panneau de session et de ses exécutions lues sur disque.
import type { Locator } from "playwright";
import type { OctavePage } from "./octave-page.ts";
import { expect } from "playwright/test";

export class WorkflowsPanel {
  readonly app: OctavePage;
  readonly panel: Locator;

  constructor(app: OctavePage) {
    this.app = app;
    this.panel = app.sessionPanel.getByRole("region", { name: "Conversation workflows", exact: true });
  }

  /** Ouvre l'onglet et attend que la lecture du dossier soit terminée. */
  async open(): Promise<void> {
    await this.app.openView(/^Workflows/);
    await expect(this.panel).toBeVisible();
    await expect(this.panel.getByRole("status")).toHaveText("Live tracking");
  }

  /** Entrée d'une exécution nommée `name` dans la liste du panneau. */
  run(name: string): Locator { return this.panel.getByRole("button").filter({ hasText: name }); }

  /** Texte exact affiché dans le panneau. */
  text(value: string): Locator { return this.panel.getByText(value, { exact: true }); }
}
