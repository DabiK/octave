import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";

/** La saisie visible, sur l'accueil ou dans le fil. */
export class Attachments {
  readonly area: Locator;

  constructor(page: Page) {
    this.area = page.getByRole("region", { name: /^(Home|Composer)$/ });
  }

  get files(): Locator { return this.area.getByRole("list", { name: "Attachments" }); }
  remove(name: string): Locator { return this.files.getByRole("button", { name: `Remove ${name}`, exact: true }); }

  async choose(files: { name: string; buffer: Buffer }[]): Promise<void> {
    const chooser = this.area.page().waitForEvent("filechooser");
    await this.area.getByRole("button", { name: "Attach files", exact: true }).click({ timeout: 4000 });
    await (await chooser).setFiles(files.map(file => ({ ...file, mimeType: "application/octet-stream" })));
  }

  /** Un vrai PNG dans le presse-papiers de l'événement, sans modifier celui du système. */
  async pasteImage(): Promise<void> {
    await this.area.getByRole("textbox", { name: /^(Message|First message)/ }).evaluate(input => {
      const png = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([Uint8Array.from(png, char => char.charCodeAt(0))], "capture.png", { type: "image/png" }));
      input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
  }

  async drop(name: string): Promise<void> {
    await this.area.getByRole("textbox", { name: "Message", exact: true }).evaluate((input, name) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["a,1"], name, { type: "text/csv" }));
      for (const type of ["dragover", "drop"]) input.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }, name);
  }

  async expectPreview(): Promise<void> {
    const image = this.files.getByRole("img", { name: "Preview of capture.png" });
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty("naturalWidth", 1);
  }
}
