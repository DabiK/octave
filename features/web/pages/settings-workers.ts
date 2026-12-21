import type { BrowserContext } from "playwright";
import { OctavePage } from "./octave-page.ts";
import { SettingsPage } from "./settings.ts";

export class WorkerSettings extends SettingsPage {
  static async secondWindow(context: BrowserContext, link: string) {
    const page = await context.newPage();
    const app = new OctavePage(page);
    await app.goto(link);
    const settings = new WorkerSettings(page);
    await settings.open(app);
    return settings;
  }
  get otherProviders() { return this.panel.getByRole("checkbox", { name: /Allow other providers/ }); }
  get discard() { return this.panel.getByRole("button", {name:"Discard"}); }
  async open(app: OctavePage) {
    await app.sidebar.settings.click();
    await this.section("Worker models").click();
  }
  async reopen() {
    await this.section("Providers").click();
    await this.panel.waitFor({ state: "hidden" });
    await this.section("Worker models").click();
  }
  get panel() { return this.page.getByRole("region", { name: "Automatic worker selection" }); }
  get status() { return this.panel.getByRole("status"); }
  get search() { return this.panel.getByRole("searchbox"); }
  get save() { return this.panel.getByRole("button", { name: "Save globally" }); }
  get all() { return this.panel.getByRole("button", { name: "Allow all" }); }
  get clear() { return this.panel.getByRole("button", { name: "Clear all" }); }
  model(id: string) { return this.panel.getByRole("checkbox", { name: id, exact: true }); }
}
