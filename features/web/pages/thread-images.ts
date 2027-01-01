// Images que l'agent montre au modèle : miniatures au bout des lignes du fil, carte au survol et image agrandie.
// La carte est décorative pour un lecteur d'écran, qui lit déjà le nom de la miniature : aucun rôle ne la désigne, d'où sa classe.
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import type { OctavePage } from "./octave-page.ts";

export class ThreadImages {
  private readonly app: OctavePage;
  constructor(app: OctavePage) { this.app = app; }

  thumbnail(name: string): Locator { return this.app.thread.root.getByRole("button", { name: `Enlarge ${name}`, exact: true }); }
  private get card(): Locator { return this.app.page.locator(".image-card"); }
  private get dialog(): Locator { return this.app.page.getByRole("dialog").filter({ has: this.app.page.getByRole("button", { name: "Close image", exact: true }) }); }

  /** `line` : bouton d'en-tête de la ligne ; ses miniatures sont juste à côté. */
  async expectOnLine(line: Locator, names: string[]): Promise<void> { await this.expectIn(line.locator(".."), names); }

  /** Les images que la ligne ne montre pas, comptées devant ses miniatures. */
  async expectOthers(line: Locator, count: number): Promise<void> {
    await expect(this.group(line.locator("..")).getByText(/^\+\d+$/).filter({ visible: true })).toHaveText(`+${count}`);
  }

  /** Rien ne passe à la ligne ni sous les miniatures, et le nom garde de la place. */
  async expectSideBySide(line: Locator): Promise<void> {
    const ends = await line.evaluate(head => [...head.children].map(part => part.getBoundingClientRect().right));
    // Après le chevron vient le nom de la ligne.
    expect((await line.locator("> *").nth(1).boundingBox())!.width).toBeGreaterThan(60);
    const { x } = (await this.group(line.locator("..")).boundingBox())!, { height } = (await line.boundingBox())!;
    expect(Math.max(...ends)).toBeLessThanOrEqual(x);
    expect(height).toBeLessThan(40);
  }

  private group(place: Locator): Locator { return place.getByRole("group", { name: "Images for the model" }); }

  async expectIn(place: Locator, names: string[]): Promise<void> {
    const thumbnails = this.group(place).getByRole("button");
    await expect(thumbnails).toHaveCount(names.length);
    for (const [index, name] of names.entries()) {
      await expect(thumbnails.nth(index)).toHaveAccessibleName(`Enlarge ${name}`);
      await this.expectDrawn(thumbnails.nth(index).locator("img"));
    }
  }

  async expectCard(name: string): Promise<void> {
    await expect(this.card).toHaveText(name);
    await this.expectDrawn(this.card.locator("img"));
    await expect(this.card).toBeInViewport({ ratio: 1 });
    // La souris traverse la carte : elle ne peut pas empêcher de cliquer la miniature.
    expect((await this.card.boundingBox())!.width).toBeGreaterThan(250);
  }

  async expectEnlarged(name: string): Promise<void> {
    await expect(this.dialog).toHaveAccessibleName(name);
    await this.expectDrawn(this.dialog.getByRole("img", { name, exact: true }));
    await expect(this.card).toHaveCount(0);
  }

  async closeWithEscape(): Promise<void> {
    await this.app.page.keyboard.press("Escape");
    await expect(this.dialog).toHaveCount(0);
  }

  /** Le navigateur a vraiment lu les pixels. */
  private async expectDrawn(image: Locator): Promise<void> {
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
}
