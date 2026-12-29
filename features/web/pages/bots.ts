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
  get create(): Locator { return this.birth.getByRole("button", { name: "Create", exact: true }); }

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
