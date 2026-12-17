// Page object de la rubrique Apparence des réglages, et teinte de la page telle qu'elle s'affiche.
import type { Locator, Page } from "playwright";
import type { OctavePage } from "./octave-page.ts";

/** Luminance relative d'une couleur CSS `rgb(…)` ou `rgba(…)`, entre 0 (noir) et 1 (blanc). */
export function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    .map(value => value / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Teinte du fond de la page, telle que la personne la voit. */
export async function pageTint(page: Page): Promise<"sombre" | "clair"> {
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  return luminance(background) < 0.5 ? "sombre" : "clair";
}

export class AppearanceSettings {
  readonly page: Page;
  private readonly app: OctavePage;

  constructor(app: OctavePage) {
    this.app = app;
    this.page = app.page;
  }

  /** Ouvre les réglages par la barre latérale, puis la rubrique Apparence. */
  async open(): Promise<void> {
    await this.app.sidebar.settings.click();
    await this.page.getByRole("navigation", { name: "Rubriques", exact: true }).getByRole("button", { name: "Apparence", exact: true }).click();
  }

  /** Choix du thème : « Système », « Sombre » ou « Clair ». */
  theme(name: string): Locator {
    return this.page.getByRole("radiogroup", { name: "Thème", exact: true }).getByRole("radio", { name, exact: true });
  }
}
