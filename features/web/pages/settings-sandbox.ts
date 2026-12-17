import type { OctavePage } from "./octave-page.ts";
import { SettingsPage } from "./settings.ts";

export class SandboxSettings extends SettingsPage {
  async open(app: OctavePage, reload = false) {
    if (reload) { await this.page.reload(); await app.composer.waitLive(); }
    await app.sidebar.settings.click();
    await this.section("Sandbox des sous-agents").click();
  }
  get session() { return this.page.getByRole("group", { name: "Sandbox de cette session" }); }
  get override() { return this.page.getByText(/OCTAVE_CHILD_SANDBOX impose/); }
  get access() { return this.page.getByText("Accès complet au dossier du projet et au web public, rien d’autre de la machine."); }
  get choice() { return this.page.getByRole("combobox", { name: "Sandbox par défaut" }); }
  get selected() { return this.choice.locator("option:checked"); }
  button(name: string) { return this.page.getByRole("button", { name, exact: true }); }
  get checks() { return this.page.getByRole("list", { name: "Prérequis" }).getByRole("listitem"); }
  status(name: string) { return this.page.getByRole("status", { name, exact: true }); }
}
