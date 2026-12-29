import type { Locator } from "playwright";

/** Le même widget, dans le fil ou dans le panneau des épinglés. */
export class WidgetView {
  readonly root: Locator;
  constructor(root: Locator) { this.root = root; }

  get input(): Locator { return this.root.frameLocator("iframe").getByRole("textbox"); }
  get expand(): Locator { return this.root.getByRole("button", { name: "Full screen", exact: true }); }
  get restore(): Locator { return this.root.getByRole("button", { name: "Exit full screen", exact: true }); }

  async fillsScreen(): Promise<boolean> {
    return this.root.evaluate(widget => {
      const frame = widget.querySelector("iframe")!.getBoundingClientRect();
      return document.fullscreenElement === widget && frame.width >= innerWidth - 32 && frame.height >= innerHeight - 80;
    });
  }
}
