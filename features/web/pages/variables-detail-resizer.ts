// Page object de la largeur du détail de la vue Variables : son bord gauche (poignée), à la souris et au clavier.
import type { Locator, Page } from "playwright";

export class VariablesDetailResizer {
  readonly page: Page;
  readonly handle: Locator;
  readonly detail: Locator;
  readonly list: Locator;

  constructor(page: Page) {
    this.page = page;
    this.handle = page.getByRole("separator", { name: "Largeur du détail de la variable", exact: true });
    this.detail = page.getByRole("region", { name: "Détail de la variable", exact: true });
    this.list = page.getByRole("region", { name: "Variables Python", exact: true });
  }

  /** Largeur affichée du détail, en pixels. */
  async detailWidth(): Promise<number> { return Math.round((await this.detail.boundingBox())?.width ?? 0); }
  /** Largeur affichée de la liste des variables, en pixels. */
  async listWidth(): Promise<number> { return Math.round((await this.list.boundingBox())?.width ?? 0); }

  private async center(): Promise<{ x: number; y: number }> {
    const box = await this.handle.boundingBox();
    if (!box) throw new Error("Poignée du détail des variables invisible.");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  /** Tire la poignée de `dx` pixels (négatif : vers la gauche), puis la relâche. */
  async drag(dx: number): Promise<void> {
    const { x, y } = await this.center();
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.move(x + dx, y, { steps: 6 });
    await this.page.mouse.up();
  }

  /** Appuie sur la poignée et la relâche sans bouger le pointeur. */
  async pressWithoutDrag(): Promise<void> {
    const { x, y } = await this.center();
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.up();
  }

  /** Appuie `times` fois sur une touche, la poignée ayant le focus. */
  async press(key: string, times: number): Promise<void> {
    await this.handle.focus();
    for (let index = 0; index < times; index++) await this.handle.press(key);
  }
}
