import { expect } from "playwright/test";
import { textColors } from "./code-colors.ts";
import type { OctavePage } from "./octave-page.ts";

export class FilesPanel {
  readonly app: OctavePage;

  constructor(app: OctavePage) { this.app = app; }

  get shortcut() { return this.app.page.getByRole("button", { name: "Open files", exact: true }); }
  async checkShortcuts() {
    await expect(this.shortcut).toBeVisible();
    const a = await this.shortcut.boundingBox(), b = await this.app.openPanel.boundingBox();
    expect(a!.y).toEqual(b!.y);
    expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x);
  }
  async checkImage(name: string) {
    const image = this.app.sessionPanel.getByRole("img", { name });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }

  open() { return this.app.openView(/^Files$/); }
  button(name: string) { return this.app.sessionPanel.getByRole("button", { name, exact: true }); }
  heading(name: string) { return this.app.sessionPanel.getByRole("heading", { name, exact: true }); }
  source(text: string) { return this.app.sessionPanel.locator("pre").filter({ hasText: text }); }
  get editor() { return this.app.sessionPanel.getByRole("textbox", { name: "Edit file" }); }
  get diff() { return this.app.sessionPanel.getByLabel("File diff", { exact: true }); }

  async checkColors(text: string) {
    const source = this.source(text);
    await expect(source).toBeVisible();
    await expect.poll(async () => (await textColors(source)).length).toBeGreaterThan(1);
  }

  async replace(text: string) {
    await this.button("Edit").click();
    const area = this.editor;
    await area.fill(text);
    await this.button("Save").click();
    await expect(area).toBeHidden();
  }
}
