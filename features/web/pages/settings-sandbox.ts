import type { OctavePage } from "./octave-page.ts";
import { SettingsPage } from "./settings.ts";

export class SandboxSettings extends SettingsPage {
  async open(app: OctavePage, reload = false) {
    if (reload) await app.reload();
    await app.sidebar.settings.click();
    await this.section("Subagent sandbox").click();
  }
  get session() { return this.page.getByRole("group", { name: "Session sandbox" }); }
  get override() { return this.page.getByText(/OCTAVE_CHILD_SANDBOX forces/); }
  get access() { return this.page.getByText("Full access to the project folder and the public web. No other access to this machine."); }
  get choice() { return this.page.getByRole("combobox", { name: "Default sandbox" }); }
  get vmOption() { return this.choice.getByRole("option", { name: "Gondolin VM" }); }
  get localAccess() { return this.page.getByText(/Local workers run with your account permissions, without isolation/); }
  get selected() { return this.choice.locator("option:checked"); }
  button(name: string) { return this.page.getByRole("button", { name, exact: true }); }
  get checks() { return this.page.getByRole("list", { name: "Prerequisites" }).getByRole("listitem"); }
  status(name: string) { return this.page.getByRole("status", { name, exact: true }); }
}
