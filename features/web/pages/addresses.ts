import { expect } from "playwright/test";
import type { OctavePage } from "./octave-page.ts";

export class Addresses {
  readonly app: OctavePage;
  constructor(app: OctavePage) { this.app = app; }

  async check(address: string) {
    await expect(this.app.page).toHaveURL(new URL(address, this.app.page.url()).href);
  }

  async back() { await this.app.page.goBack(); }
  async forward() { await this.app.page.goForward(); }

  get cells() { return this.app.page.getByRole("region", { name: "Cell list" }); }
  get cellAgent() { return this.cells.getByRole("combobox", { name: "Agent", exact: true }); }
  get cellLabels() { return this.cells.locator(".cell-name .ellipsis"); }
  cell(number: number) { return this.cells.getByRole("button", { name: new RegExp(`^${number}\\b`) }); }
  detail(number: number) {
    return this.app.page.getByRole("region", { name: "Cell details" }).getByText(new RegExp(`^Cell ${number}\\b`));
  }
  get unknown() { return this.app.page.getByRole("heading", { name: "Unknown address" }); }
  get returnButton() { return this.app.page.getByRole("button", { name: "Return to session", exact: true }); }
}
