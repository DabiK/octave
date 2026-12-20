import type { OctavePage } from "./octave-page.ts";
import { SettingsPage } from "./settings.ts";

export class DiscoverySettings extends SettingsPage {
  async open(app: OctavePage) {
    await app.sidebar.settings.click();
    await this.section("Discover").click();
  }
  get panel() { return this.page.getByRole("group", { name: "Discover", exact: true }); }
  get status() { return this.panel.getByRole("status"); }
  get error() { return this.panel.getByRole("alert"); }
  get action() { return this.panel.getByRole("button"); }
}
