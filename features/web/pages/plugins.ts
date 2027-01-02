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
  /** Les groupes du catalogue, dans l'ordre de lecture. */
  async shelves(): Promise<[string, string][]> {
    return Promise.all((await this.root.getByRole("region").filter({ has: this.page.getByRole("article") }).all()).map(async shelf =>
      [await shelf.getByRole("heading", { level: 2 }).innerText(), (await shelf.getByRole("article").getByRole("heading").allInnerTexts()).join(", ")]));
  }
  offer(name: string): Locator { return this.root.getByRole("article", { name, exact }); }
  add(name: string): Locator { return this.offer(name).getByRole("button", { name: new RegExp(`^(Add|Connect) ${name}$`) }); }
  /** Le nom d'un plugin installé ouvre et referme sa fiche. Celle d'un bot reste ouverte. */
  fold(name: string): Locator { return this.plugin(name).getByRole("heading", { level: 3 }).getByRole("button", { name, exact }); }
  get opened(): Locator { return this.root.getByRole("heading", { level: 3 }).getByRole("button", { expanded: true }); }
  async open(name: string): Promise<void> { if (await this.fold(name).getAttribute("aria-expanded") === "false") await this.fold(name).click(); }
  /** Un clic à l'endroit où l'état est écrit, comme une personne, quel que soit l'élément qui le reçoit. */
  async clickState(name: string): Promise<void> {
    const { x, y, width, height } = (await this.plugin(name).locator(".plugin-state").first().boundingBox())!;
    await this.page.mouse.click(x + width / 2, y + height / 2);
  }
  botSwitches(plugin: string): Locator { return this.plugin(plugin).getByRole("switch", { name: new RegExp(`^Allow ${plugin} for Bot · `) }); }
  picker(plugin: string): Locator { return this.plugin(plugin).getByRole("combobox", { name: "Function", exact }); }
  /** Chaque relecture de la liste attend ce temps ; le reste répond normalement. */
  async delayList(ms: number): Promise<void> {
    await this.page.route("**/api/bots", async route => {
      if (route.request().postDataJSON()?.action === "plugins") await new Promise(done => { setTimeout(done, ms); });
      await route.continue().catch(() => {});
    });
  }
  /** La réponse du service au prochain choix de fonctions. */
  saved() { return this.page.waitForResponse(reply => reply.url().endsWith("/api/bots") && reply.request().postDataJSON()?.action === "plugin-connect"); }
  state(name: string): Locator { return this.plugin(name).locator(".plugin-top"); }
  /** Les fonctions d'une fiche : celles qui lisent seulement, puis les autres. */
  functions(plugin: string, group: "Only reads" | "Can change something"): Locator { return this.plugin(plugin).getByRole("group", { name: group, exact }); }
  tool(plugin: string, name: string): Locator { return this.plugin(plugin).getByRole("checkbox", { name, exact }); }
  scopeOf(plugin: string, name: "Every session" | "Only some"): Locator { return this.plugin(plugin).getByRole("group", { name: `Who can use ${plugin}`, exact }).getByRole("button", { name, exact }); }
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
    await this.open(name);
    await this.pluginButton(name, "Technical details").click();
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
    await this.run("Jira Cloud", "get_issue");
  }
  async disconnectJira() {
    await this.pluginButton("Jira Cloud", "Disconnect").click();
    await this.pluginButton("Jira Cloud", "Confirm disconnect").click();
  }
  thisSession(plugin: string): Locator { return this.plugin(plugin).getByRole("switch", { name: new RegExp(`^Allow ${plugin} for This session`) }); }
  /** Une session ouverte ailleurs que dans cette page. */
  otherSession(plugin: string): Locator { return this.plugin(plugin).getByRole("switch", { name: new RegExp(`^Allow ${plugin} for (?!This session|Bot)`) }); }
  async run(plugin: string, tool: string): Promise<void> {
    await this.open(plugin);
    await this.picker(plugin).selectOption(tool);
    await this.root.getByRole("form", { name: `Try ${plugin} ${tool}`, exact }).getByRole("button", { name: "Run", exact }).click();
  }
  pluginChoice(name: string, choice: RegExp): Locator { return this.plugin(name).getByRole("checkbox", { name: choice }); }
  plugin(name: string): Locator { return this.root.getByRole("region", { name, exact }); }
  pluginButton(plugin: string, name: string): Locator { return this.plugin(plugin).getByRole("button", { name, exact }); }
  /** Dans le formulaire de modification, tant qu'il est ouvert. */
  serverName(plugin: string): Locator { return this.plugin(plugin).getByRole("textbox", { name: "Server name", exact }); }
  pluginQuery(name: string): Locator { return this.plugin(name).getByRole("textbox", { name: "Search for", exact }); }
  pluginResults(name: string): Locator { return this.plugin(name).getByRole("status"); }
}
