import type { Page } from "playwright";

export class Communications {
  readonly page: Page;
  constructor(page: Page) { this.page = page; }

  get capsule() { return this.page.getByRole("button", { name: "Show update in thread" }); }
  message(text: string) {
    return this.page.getByRole("article", { name: "Octave update" }).filter({ hasText: text });
  }
}
