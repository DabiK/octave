// Page object de la zone de saisie : message, envoi ou réorientation, arrêt du tour, avis.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";

export class ComposerPanel {
  readonly page: Page;
  /** Zone de saisie entière : message, barre et avis. */
  readonly area: Locator;
  readonly message: Locator;
  readonly sendButton: Locator;
  readonly steerButton: Locator;
  readonly stopButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.area = page.getByRole("region", { name: "Zone de saisie", exact: true });
    this.message = page.getByLabel("Message", { exact: true });
    this.sendButton = page.getByRole("button", { name: "Envoyer", exact: true });
    this.steerButton = page.getByRole("button", { name: "Réorienter", exact: true });
    this.stopButton = page.getByRole("button", { name: "Arrêter le tour", exact: true });
  }

  /** En direct et au repos, la saisie invite à écrire un message. */
  async waitLive(): Promise<void> {
    await expect(this.message).toHaveAttribute("placeholder", "Écris un message");
  }

  /** Écrit puis valide par Entrée, comme un utilisateur au clavier. */
  async send(text: string): Promise<void> {
    await this.message.fill(text);
    await this.message.press("Enter");
  }

  /** Avis affiché au-dessus de la saisie (refus, réorientation revenue…). */
  notice(text: string | RegExp): Locator {
    return this.area.getByText(text);
  }
}
