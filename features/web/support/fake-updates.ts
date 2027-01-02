// Pont de mise à jour de l'app de bureau (desktop/preload.cjs), joué par le scénario : versions annoncées et demandes reçues.
// Comme desktop/main.mjs, il refuse une demande tant que la précédente n'a pas répondu.
import type { Page } from "playwright";

const INSTALLED = "a".repeat(40), PUBLISHED = "b".repeat(40);

export class FakeUpdates {
  /** Dernier commit de `main` sur GitHub. */
  target: string;
  /** Raison d'une vérification impossible : hors ligne, copie modifiée… */
  refusal?: string;
  /** Copie téléchargée, sans dépôt Git. */
  release = false;
  /** Vérifications terminées, et confirmations d'installation montrées à la personne, qui les annule toutes. */
  checks = 0;
  confirmations = 0;
  private busy = false;

  constructor(published: boolean) { this.target = published ? PUBLISHED : INSTALLED; }

  publish(): void { this.target = PUBLISHED; }

  async prepare(page: Page): Promise<void> {
    await page.exposeFunction("bureauSimule", (action: string) => this.answer(action));
    await page.addInitScript(() => {
      const ask = (action: string) => () => (window as unknown as { bureauSimule(action: string): Promise<unknown> }).bureauSimule(action);
      Object.defineProperty(window, "octaveUpdates", { value: { version: ask("version"), check: ask("check"), install: ask("install") } });
    });
  }

  private async answer(action: string): Promise<unknown> {
    if (this.busy) return { error: "An update is already in progress." };
    this.busy = true;
    try {
      await new Promise(done => setTimeout(done, 30));
      if (action === "version") return { version: "0.1.0", installed: INSTALLED, head: INSTALLED, dirty: false, ...(this.release ? { release: true } : {}) };
      if (action === "install") { this.confirmations++; return { cancelled: true }; }
      this.checks++;
      return this.refusal ? { error: this.refusal } : { before: INSTALLED, target: this.target };
    } finally { this.busy = false; }
  }
}
