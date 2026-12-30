// Page object des serveurs : la rubrique des réglages, le menu « Local » de la saisie et la fenêtre d'un déplacement.
import type { Locator, Page } from "playwright";

export class ServersView {
  readonly page: Page;
  constructor(page: Page) { this.page = page; }

  /** Pastille « Local » : où tourne la session. */
  get place(): Locator { return this.page.getByRole("region", { name: "Composer", exact: true }).getByRole("button", { name: "Local", exact: true }); }
  placeItem(name: string): Locator { return this.page.getByRole("menu", { name: "Where this session runs", exact: true }).getByRole("menuitem", { name }); }

  async check(host: string): Promise<void> {
    await this.page.getByLabel("Add a server", { exact: true }).fill(host);
    await this.page.getByRole("button", { name: "Check server", exact: true }).click();
  }
  server(host: string): Locator { return this.page.getByRole("list", { name: "Your servers", exact: true }).getByRole("group", { name: host, exact: true }); }
  /** Étape du guide d'installation, groupe nommé par son titre. */
  step(name: string): Locator { return this.page.getByRole("group", { name: new RegExp(`^${name}`) }); }

  /** La fenêtre reprend la main après le terminal. */
  async returnToApp(): Promise<void> { await this.page.evaluate(() => { window.dispatchEvent(new Event("focus")); }); }

  /** Voir le plan : la session ouverte se ferme d'abord. */
  get review(): Locator { return this.dialog.getByRole("button", { name: /^(Close and review|Review)$/ }); }
  get dialog(): Locator { return this.page.getByRole("dialog"); }
  get title(): Locator { return this.dialog.getByRole("heading", { level: 2 }); }
  button(name: string): Locator { return this.dialog.getByRole("button", { name, exact: true }); }
  /** Le second clic d'un double-clic, arrivé une fois la page changée. */
  async secondClick(target: Locator): Promise<void> {
    await target.hover();
    await this.page.mouse.down({ clickCount: 2 });
    await this.page.mouse.up({ clickCount: 2 });
  }
  /** Déplacement réduit : il se rouvre d'un clic. */
  capsule(text: string): Locator { return this.page.getByRole("button", { name: text }); }
  get banner(): Locator { return this.page.getByText(/The engine stopped/); }
}
