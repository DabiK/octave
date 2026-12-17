// Page object de la largeur de la barre latérale : son bord droit (poignée), à la souris et au clavier.
import type { Locator, Page } from "playwright";

export class SidebarResizer {
  readonly page: Page;
  readonly handle: Locator;
  readonly sidebar: Locator;

  constructor(page: Page) {
    this.page = page;
    this.handle = page.getByRole("separator", { name: "Largeur de la barre latérale", exact: true });
    this.sidebar = page.getByRole("navigation", { name: "Sessions et agents", exact: true });
  }

  /** Largeur affichée de la barre, en pixels. */
  async width(): Promise<number> { return Math.round((await this.sidebar.boundingBox())?.width ?? 0); }

  /** Tire la poignée de `dx` pixels (négatif : vers la gauche), puis la relâche. */
  async drag(dx: number): Promise<void> {
    const box = await this.handle.boundingBox();
    if (!box) throw new Error("Poignée de la barre latérale invisible.");
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.move(x + dx, y, { steps: 6 });
    await this.page.mouse.up();
  }

  /** Appuie `times` fois sur une touche, la poignée ayant le focus. */
  async press(key: string, times: number): Promise<void> {
    await this.handle.focus();
    for (let index = 0; index < times; index++) await this.handle.press(key);
  }
}
