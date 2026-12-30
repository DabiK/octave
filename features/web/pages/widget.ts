import type { Locator } from "playwright";
import { expect } from "playwright/test";

/** Le même widget, dans le fil ou dans le panneau des épinglés. */
export class WidgetView {
  readonly root: Locator;
  constructor(root: Locator) { this.root = root; }

  get title(): Locator { return this.root.locator(".widget-head > .ellipsis"); }
  get input(): Locator { return this.root.frameLocator("iframe").getByRole("textbox"); }
  get expand(): Locator { return this.root.getByRole("button", { name: "Full screen", exact: true }); }
  get restore(): Locator { return this.root.getByRole("button", { name: "Exit full screen", exact: true }); }

  /**
   * Quitte le plein écran et attend que l'en-tête reçoive la souris : juste après la sortie, Chromium l'envoie encore là où
   * elle tombait sur la dernière image affichée, dont le cadre couvrait l'écran, et un clic sur l'en-tête s'y perd.
   * Le titre en témoigne, et non le bouton, qui peut rester survolé depuis le clic de sortie.
   */
  async leaveFullscreen(): Promise<void> {
    await this.restore.click();
    await expect(this.expand).toBeVisible();
    await expect(async () => {
      await this.title.hover();
      expect(await this.title.evaluate(title => title.matches(":hover"))).toBe(true);
    }).toPass({ intervals: [50], timeout: 10_000 });
  }

  async fillsScreen(): Promise<boolean> {
    return this.root.evaluate(widget => {
      const frame = widget.querySelector("iframe")!.getBoundingClientRect();
      return document.fullscreenElement === widget && frame.width >= innerWidth - 32 && frame.height >= innerHeight - 80;
    });
  }
}
