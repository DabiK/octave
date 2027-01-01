// Page object des bots : leur section dans la barre latérale, la création, et la place de la conversation tant qu'elle n'est pas ouverte.
import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";
import { ModelPicker } from "./model-picker.ts";

export class BotsPage {
  readonly page: Page;
  readonly section: Locator;
  /** Création d'un bot. */
  readonly birth: Locator;
  readonly model: ModelPicker;

  constructor(page: Page) {
    this.page = page;
    this.section = page.getByRole("navigation", { name: "Conversations" }).getByRole("region", { name: "Bots" });
    this.birth = page.getByRole("region", { name: "New bot" });
    this.model = new ModelPicker(page, "Model");
  }

  get newBot(): Locator { return this.section.getByRole("button", { name: "New bot", exact: true }); }
  get invitation(): Locator { return this.section.getByRole("button", { name: "Create an agent that remembers" }); }
  get reading(): Locator { return this.section.getByRole("status"); }
  get trouble(): Locator { return this.section.getByRole("alert"); }
  row(name: string): Locator { return this.section.getByRole("list", { name: "Your bots" }).getByRole("listitem").filter({ hasText: name }); }
  async open(name: string): Promise<void> { await this.row(name).getByRole("button").click(); }
  /** Pastille d'une ligne, comme « 4 decisions for you » ou « 2 unread ». */
  badge(name: string, label: string): Locator { return this.row(name).getByRole("img", { name: label, exact: true }); }

  get name(): Locator { return this.birth.getByRole("textbox", { name: "Name", exact: true }); }
  get role(): Locator { return this.birth.getByRole("textbox", { name: /^What is it for/ }); }
  /** Ce qui dépasse du formulaire, qui défile dans la page et non avec elle. */
  async overflow(): Promise<number> { return this.birth.evaluate(element => element.scrollHeight - element.clientHeight); }
  /** Étape en cours, dans le rappel en tête du formulaire. */
  get step(): Locator { return this.birth.getByRole("list", { name: "Steps" }).locator("[aria-current=step]"); }
  get next(): Locator { return this.birth.getByRole("button", { name: "Continue", exact: true }); }
  get back(): Locator { return this.birth.getByRole("button", { name: "Back", exact: true }); }
  get create(): Locator { return this.birth.getByRole("button", { name: "Create bot", exact: true }); }
  get skip(): Locator { return this.birth.getByRole("button", { name: "Skip for now", exact: true }); }
  example(name: string): Locator { return this.birth.getByRole("group", { name: "Examples" }).getByRole("button", { name, exact: true }); }
  get chooseFolder(): Locator { return this.birth.getByRole("button", { name: "Choose a folder", exact: true }); }
  get folderPath(): Locator { return this.birth.getByRole("textbox", { name: "Folder path" }); }
  get cancelFolder(): Locator { return this.birth.getByRole("button", { name: "Cancel", exact: true }); }
  sendingRule(name: string): Locator { return this.birth.getByRole("group", { name: "Sending rule" }).getByRole("button", { name, exact: true }); }
  /** La règle choisie se dit au lecteur d'écran, et se distingue de l'autre à l'œil. */
  async checkSendingRule(name: string): Promise<void> {
    const other = this.sendingRule(name === "Ask me first" ? "Send freely" : "Ask me first"), fill = (button: Locator) => button.evaluate(element => getComputedStyle(element).backgroundColor);
    await expect(this.sendingRule(name)).toHaveAttribute("aria-pressed", "true");
    await expect(other).toHaveAttribute("aria-pressed", "false");
    await this.page.getByRole("heading", { level: 1 }).hover();
    expect(await fill(this.sendingRule(name))).not.toBe(await fill(other));
  }
  /** Un canal de la dernière étape. */
  channel(name: string): Locator { return this.birth.getByRole("list", { name: "Channels" }).locator("> li").filter({ hasText: name }); }
  async link(app: string, token: string): Promise<void> {
    await this.channel(app).getByRole("button", { name: "Connect", exact: true }).click();
    await this.retoken(app, token);
  }
  async retoken(app: string, token: string): Promise<void> {
    const form = this.birth.getByRole("form", { name: `Connect ${app}` });
    await form.getByLabel("Bot token").fill(token);
    await form.getByRole("button", { name: "Connect", exact: true }).click();
  }
  /** Le logo d'un canal est décoratif, son nom est écrit à côté : il se trouve par sa classe. */
  static logo(channel: Locator): Locator { return channel.locator(".channel-logo"); }

  /** En-tête de la conversation d'un bot. */
  get title(): Locator { return this.page.getByRole("main").getByRole("heading", { level: 1 }); }
  /** Dans une fenêtre étroite, le nom du bot ouvre la liste des autres. */
  get switcher(): Locator { return this.page.getByRole("main").getByRole("combobox", { name: "Switch bot" }); }
  /** Dans une fenêtre étroite, sans barre latérale, l'en-tête d'une session ordinaire mène aux bots. */
  get narrowMenu(): Locator { return this.page.getByRole("main").getByRole("combobox", { name: "Open a bot" }); }
  /** Une option porte aussi le nombre de décisions qui attendent. */
  async pickNarrow(name: string): Promise<void> {
    const option = this.narrowMenu.locator("option", { hasText: name });
    await this.narrowMenu.selectOption((await option.getAttribute("value"))!);
  }
  get openPanel(): Locator { return this.page.getByRole("button", { name: /^Open bot panel/ }); }
  /** Zone qui remplace la conversation d'un bot arrêté, en panne ou qui se réveille. */
  get door(): Locator { return this.page.getByRole("region", { name: "Conversation" }); }
  async doorSays(text: string): Promise<void> { await expect(this.door).toContainText(text); }
}
