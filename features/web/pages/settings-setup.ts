// Page object de Settings → Setup : une ligne par capacité d'Octave, son état et le geste qui l'active.
import type { Locator, Page } from "playwright";

export class SetupSettings {
  readonly page: Page;
  constructor(page: Page) { this.page = page; }

  /** Phrase qui résume ce qui est prêt. */
  get summary(): Locator { return this.page.getByRole("status", { name: "Setup summary", exact: true }); }
  get capabilities(): Locator { return this.page.getByRole("list", { name: "Capabilities", exact: true }).getByRole("group"); }
  capability(name: string): Locator { return this.capabilities.and(this.page.getByRole("group", { name, exact: true })); }
  /** État lu par un lecteur d'écran : « On » ou « Off ». */
  state(name: string): Locator { return this.capability(name).getByText(/^(On|Off)$/); }
  button(name: string, label: string): Locator { return this.capability(name).getByRole("button", { name: label, exact: true }); }

  get errors(): Locator { return this.capabilities.getByRole("alert"); }

  /** Avis au-dessus de la saisie quand le modèle de la session n'a pas d'accès. */
  get sessionAlert(): Locator { return this.page.getByRole("alert").filter({ has: this.page.getByRole("button", { name: "Open settings", exact: true }) }); }

  /** À appeler avant le chargement : rend le focus à la fenêtre une fois, dès que l'avis entre dans la page et avant l'image suivante. */
  static async returnOnSessionAlert(page: Page): Promise<void> {
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        if (![...document.querySelectorAll("[role=alert] button")].some(button => button.textContent === "Open settings")) return;
        observer.disconnect();
        (window as unknown as { octaveReturned?: boolean }).octaveReturned = true;
        window.dispatchEvent(new Event("focus"));
      }).observe(document, { childList: true, subtree: true });
    });
  }
  /** Vrai une fois l'avis affiché et le retour à la fenêtre joué. */
  async returnedOnSessionAlert(): Promise<boolean> {
    return this.page.evaluate(() => (window as unknown as { octaveReturned?: boolean }).octaveReturned === true);
  }
}
