// Page object de l'accès à la page : écran d’une fenêtre sans droit, titre de la session ouverte.
import type { Locator, Page } from "playwright";

export class PageAccessView {
  readonly page: Page;
  /** Écran montré à une fenêtre qui n'a ni clé valable ni droit de réouverture. */
  readonly denied: Locator;
  /** Consigne de l'écran : relancer la fenêtre et reprendre la session. */
  readonly advice: Locator;

  constructor(page: Page) {
    this.page = page;
    this.denied = page.getByText("This window no longer has access to the session.", { exact: true });
    this.advice = page.getByText(/Restart Octave with npm run gui or octave --gui, then resume the session/);
  }

  /** Titre de la session affichée en haut du fil : son premier message, ou « Nouvelle session ». */
  get sessionTitle(): Locator { return this.page.getByRole("main").getByRole("heading", { level: 1 }); }
}
