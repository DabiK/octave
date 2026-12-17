// Page object du fil de la session : messages, cellules, délégations, remises, échecs.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";

export class ThreadPanel {
  readonly page: Page;
  /** Région « Fil » affichée : celle de la session, d'un worker ou d'une session passée. */
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("region", { name: "Fil", exact: true });
  }

  /** Fil des sessions reprises, relu dans leurs journaux, au-dessus de celui de la session. */
  get earlier(): Locator { return this.root.getByRole("group", { name: "Avant la reprise", exact: true }); }

  /** Message de l'utilisateur dans le fil d'avant la reprise. */
  earlierMessage(text: string): Locator { return this.earlier.getByRole("article", { name: "Ton message", exact: true }).filter({ hasText: text }); }

  /** Réponse dans le fil d'avant la reprise. */
  earlierAnswer(text: string): Locator { return this.earlier.getByRole("article", { name: "Réponse", exact: true }).filter({ hasText: text }); }

  /** En-tête d'une cellule du fil d'avant la reprise, et son corps une fois dépliée. */
  earlierCell(number: number): Locator { return this.earlier.getByRole("button", { name: new RegExp(`^Cellule ${number}\\b`) }); }
  earlierCellBody(number: number): Locator { return this.earlier.getByRole("group", { name: new RegExp(`^Cellule ${number}\\b`) }); }

  /** Lien « Ouvrir dans Cellules » d'une cellule dépliée du fil d'avant la reprise. */
  earlierCellLink(number: number): Locator { return this.earlierCellBody(number).getByRole("button", { name: "Ouvrir dans Cellules" }); }

  /** Note du fil : raccord de reprise, avis de lecture… */
  note(text: string): Locator { return this.root.getByText(text, { exact: true }); }

  /** Messages, réponses et notes du fil, dans l'ordre de la page. */
  get entries(): Locator { return this.root.locator("article, [role=article], .aside"); }

  /** Message de l'utilisateur. */
  userMessage(text: string): Locator { return this.root.getByRole("article", { name: "Ton message", exact: true }).filter({ hasText: text }); }

  /** Réponse complète d'un agent, mise en forme en Markdown (le texte en cours d'écriture est à part). */
  answer(text: string): Locator { return this.root.getByRole("article", { name: "Réponse", exact: true }).filter({ hasText: text }); }

  /** En-tête repliable d'une cellule : « Cellule 2 », « Cellule 3 en erreur · … ». */
  cell(number: number): Locator {
    return this.root.getByRole("button", { name: new RegExp(`^Cellule ${number}\\b`) });
  }

  /** Corps d'une cellule dépliée : code, sortie et lien vers Cellules. Il porte le nom de son en-tête. */
  cellBody(number: number): Locator { return this.root.getByRole("group", { name: new RegExp(`^Cellule ${number}\\b`) }); }

  /** Carte d'un tour arrêté par une erreur. */
  get failures(): Locator { return this.root.getByRole("alert").filter({ hasText: "Le tour s’est arrêté" }); }

  /** Ligne « Réflexion… » pendant un tour. */
  get thinking(): Locator { return this.root.getByText("Réflexion…", { exact: true }); }

  /** Vrai quand le fil est plus haut que la zone qui l'affiche, donc qu'il faut le faire défiler pour tout lire. */
  async overflowsItsArea(): Promise<boolean> {
    const area = await this.area();
    return !area.page && area.content > area.height;
  }

  /** Remonte le fil jusqu'en haut à la molette, pointeur sur le fil, comme une personne qui relit le début. */
  async scrollToTop(): Promise<void> {
    await this.root.hover();
    for (let step = 0; step < 10; step++) await this.page.mouse.wheel(0, -2000);
    await expect.poll(async () => (await this.area()).top).toBe(0);
  }

  /** Zone qui fait défiler le fil : la plus proche qui défile autour de lui, ou la page elle-même s'il n'y en a pas. */
  private area(): Promise<{ top: number; height: number; content: number; page: boolean }> {
    return this.root.evaluate(thread => {
      let area = thread.parentElement;
      while (area && !/(auto|scroll)/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
      const box = area ?? document.scrollingElement ?? document.documentElement;
      return { top: box.scrollTop, height: box.clientHeight, content: box.scrollHeight, page: !area };
    });
  }
}
