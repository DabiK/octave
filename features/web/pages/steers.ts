// Page object des réorientations : envoi pendant un tour par la saisie, bulle en attente dans le fil,
// bulle lue par l'agent, et retour dans la zone de saisie d'une réorientation que le tour n'a pas lue.
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import type { OctavePage } from "./octave-page.ts";

export class SteersView {
  private readonly app: OctavePage;

  constructor(app: OctavePage) { this.app = app; }

  /** Réoriente le tour en cours par le bouton « Réorienter », puis attend que la page l'affiche en attente. */
  async steer(text: string): Promise<void> {
    const { composer } = this.app;
    await expect(composer.steerButton).toBeAttached();
    await composer.message.fill(text);
    await composer.steerButton.click();
    await expect(this.pending(text)).toBeVisible();
  }

  /** Bulle d'une réorientation acceptée que l'agent n'a pas encore lue. */
  pending(text: string): Locator {
    return this.app.thread.root.getByRole("status").filter({ hasText: "Réorientation en attente" }).filter({ hasText: text });
  }

  /** Toutes les réorientations en attente. */
  get allPending(): Locator { return this.app.thread.root.getByRole("status").filter({ hasText: "Réorientation en attente" }); }

  /** Bulle d'une réorientation lue par l'agent pendant le tour, devenue un message ordinaire. */
  read(text: string): Locator {
    return this.app.thread.root.locator(".bubble:not(.pending)").filter({ hasText: "Réorientation pendant le tour" }).filter({ hasText: text });
  }

  /** Avis de la saisie quand une réorientation non lue y revient. */
  get returnedNotice(): Locator { return this.app.composer.notice(/Le tour s’est terminé avant de lire ta réorientation/); }
}
