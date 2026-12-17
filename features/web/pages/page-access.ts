// Page object de l'accès à la page : écran « pas encore accès » d'un navigateur sans droit, titre de la session ouverte.
import type { Locator, Page } from "playwright";

export class PageAccessView {
  readonly page: Page;
  /** Écran montré à un navigateur qui n'a ni clé valable ni droit de réouverture. */
  readonly denied: Locator;
  /** Consigne de l'écran : demander un lien au terminal du lanceur. */
  readonly advice: Locator;

  constructor(page: Page) {
    this.page = page;
    this.denied = page.getByText("Ce navigateur n’a pas encore accès à cette session.", { exact: true });
    this.advice = page.getByText(/appuie sur Entrée et ouvre le lien dans ce navigateur/);
  }

  /** Titre de la session affichée en haut du fil : son premier message, ou « Nouvelle session ». */
  get sessionTitle(): Locator { return this.page.getByRole("main").getByRole("heading", { level: 1 }); }
}
