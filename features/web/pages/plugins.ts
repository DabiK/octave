// L’entrée globale est dans la barre latérale ou, sur petit écran, dans la page visible.
import type { Locator, Page } from "playwright";

const exact = true;

export class PluginsPage {
  readonly page: Page;
  readonly root: Locator;
  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("main", { name: "Plugins", exact });
  }
  get entry(): Locator { return this.page.getByRole("button", { name: "Plugins", exact }); }
  get title(): Locator { return this.root.getByRole("heading", { name: "Plugins", exact }); }
  get target(): Locator { return this.root.getByRole("combobox", { name: "Manage plugins for", exact }); }
  get selected(): Locator { return this.target.locator("option:checked"); }
  button(name: string): Locator { return this.root.getByRole("button", { name, exact }); }
  field(label: string): Locator { return this.root.getByLabel(label, { exact }); }
  switch(label: string): Locator { return this.root.getByRole("switch", { name: label, exact }); }
  get advanced(): Locator { return this.root.getByText("Advanced", { exact }); }
  get listings(): Locator { return this.root.getByRole("article"); }
  get search(): Locator { return this.root.getByRole("searchbox", { name: "Search plugins" }); }
  get categories(): Locator { return this.root.getByRole("group", { name: "Categories" }).getByRole("button"); }
  async importPlugins(json: string): Promise<void> {
    await this.advanced.click();
    await this.button("Import mcp.json").click();
    await this.field("Or paste JSON · masked").fill(json);
    await this.field("New recovery phrase").fill("fictional demo phrase");
    await this.field("Repeat recovery phrase").fill("fictional demo phrase");
    await this.button("Import").click();
  }
  pluginChoice(name: string, choice: RegExp): Locator { return this.plugin(name).getByRole("checkbox", { name: choice }); }
  plugin(name: string): Locator { return this.root.getByRole("region", { name, exact }); }
  pluginButton(plugin: string, name: string): Locator { return this.plugin(plugin).getByRole("button", { name, exact }); }
  pluginQuery(name: string): Locator { return this.plugin(name).getByRole("textbox", { name: "Search for", exact }); }
  pluginResults(name: string): Locator { return this.plugin(name).getByRole("status"); }
}
