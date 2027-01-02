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
  get search(): Locator { return this.root.getByRole("searchbox", { name: "Search or paste" }); }
  /** Serveurs reconnus dans ce qui vient d'être collé. */
  get recognized(): Locator { return this.root.locator(".plugin-found").getByRole("region"); }
  /** La fenêtre qui accompagne un ajout, de l'accord à la fin. */
  get dialog(): Locator { return this.page.getByRole("dialog"); }
  choice(name: string): Locator { return this.dialog.getByRole("button", { name, exact }); }
  scope(name: string | RegExp): Locator { return this.dialog.getByRole("radio", { name }); }
  value(name: string): Locator { return this.dialog.getByLabel(name, { exact }); }
  function(name: string): Locator { return this.dialog.getByRole("checkbox", { name, exact }); }
  /** Colle comme au clavier : le texte n'est jamais tapé dans le champ. */
  async paste(text: string): Promise<void> {
    await this.search.evaluate((field, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, text);
  }
  async openFile(name: string, text: string): Promise<void> {
    await this.root.getByLabel("mcp.json file", { exact }).setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
  }
  /** Ouvre la page de l'éditeur, qui accepte et ramène à Octave. */
  async approveSignIn(): Promise<string> {
    const link = this.dialog.getByRole("link", { name: /^Open / });
    const [popup] = await Promise.all([this.page.context().waitForEvent("page"), link.click()]);
    await popup.waitForLoadState();
    const text = await popup.innerText("body");
    await popup.close();
    return text;
  }
  details(plugin: string, name: RegExp): Locator { return this.plugin(plugin).locator("summary").filter({ hasText: name }); }
  /** Les groupes du catalogue, dans l'ordre de lecture. */
  async shelves(): Promise<[string, string][]> {
    return Promise.all((await this.root.getByRole("region").filter({ has: this.page.getByRole("article") }).all()).map(async shelf =>
      [await shelf.getByRole("heading", { level: 2 }).innerText(), (await shelf.getByRole("article").getByRole("heading").allInnerTexts()).join(", ")]));
  }
  offer(name: string): Locator { return this.root.getByRole("article", { name, exact }); }
  add(name: string): Locator { return this.offer(name).getByRole("button", { name: new RegExp(`^(Add|Connect) ${name}$`) }); }
  /** Un serveur commencé à la main, pas encore ajouté ; le curseur quitte le champ. */
  async draftServer(name: string): Promise<void> {
    await this.advanced.click();
    await this.button("Add server").click();
    await this.field("Server name").fill(name);
    await this.field("Server name").blur();
  }
  get address() { return this.field("Server URL · HTTPS or HTTP on loopback"); }
  /** Une nouvelle adresse commencée dans la fiche d'un serveur, pas encore enregistrée. */
  async draftAddress(name: string, url: string): Promise<void> {
    await this.details(name, /^Technical details/).click();
    await this.pluginButton(name, "Edit").click();
    await this.address.fill(url);
  }
  /** Toutes les demandes au service échouent pendant ce temps. */
  async loseService(ms: number): Promise<void> {
    await this.page.route("**/api/bots", route => route.abort());
    await this.page.waitForTimeout(ms);
    await this.page.unroute("**/api/bots");
  }
  async importPlugins(json: string): Promise<void> {
    await this.advanced.click();
    await this.button("Import mcp.json").click();
    await this.field("Or paste JSON · masked").fill(json);
    await this.button("Import").click();
  }
  async connectJira() {
    await this.pluginChoice("Jira Cloud", /I approve contacting/).check();
    await this.pluginButton("Jira Cloud", "Connect").click();
    return this.plugin("Jira Cloud").getByRole("link", { name: /Open Atlassian/ }).getAttribute("href");
  }
  async readJira() {
    await this.root.getByRole("form", { name: "Try Jira Cloud get_issue" }).getByRole("button", { name: "Test tool" }).click();
  }
  async disconnectJira() {
    await this.pluginButton("Jira Cloud", "Disconnect").click();
    await this.pluginButton("Jira Cloud", "Confirm disconnect").click();
  }
  /** Une session ouverte ailleurs que dans cette page. */
  otherSession(plugin: string): Locator { return this.plugin(plugin).getByRole("switch", { name: new RegExp(`^Allow ${plugin} for (?!This session|every session|Bot)`) }); }
  async run(plugin: string, tool: string): Promise<void> {
    await this.root.getByRole("form", { name: `Try ${plugin} ${tool}`, exact }).getByRole("button", { name: "Test tool", exact }).click();
  }
  pluginChoice(name: string, choice: RegExp): Locator { return this.plugin(name).getByRole("checkbox", { name: choice }); }
  plugin(name: string): Locator { return this.root.getByRole("region", { name, exact }); }
  pluginButton(plugin: string, name: string): Locator { return this.plugin(plugin).getByRole("button", { name, exact }); }
  /** Dans le formulaire de modification, tant qu'il est ouvert. */
  serverName(plugin: string): Locator { return this.plugin(plugin).getByRole("textbox", { name: "Server name", exact }); }
  pluginQuery(name: string): Locator { return this.plugin(name).getByRole("textbox", { name: "Search for", exact }); }
  pluginResults(name: string): Locator { return this.plugin(name).getByRole("status"); }
}
