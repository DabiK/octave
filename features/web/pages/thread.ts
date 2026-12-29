// Page object du fil de la session : messages, cellules, délégations, remises, échecs.
import type { FrameLocator, Locator, Page } from "playwright";
import { expect } from "playwright/test";
import { scrollAreaOf } from "./scroll-area.ts";

export class ThreadPanel {
  readonly page: Page;
  /** Région « Fil » affichée : celle de la session, d'un worker ou d'une session passée. */
  readonly root: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("region", { name: "Thread", exact: true });
  }

  /** Widget affiché dans le fil, désigné par son titre. */
  widget(title: string): Locator { return this.root.getByRole("region", { name: `Widget ${title}`, exact: true }); }

  /** Épingle un widget du fil par son bouton. */
  async pinWidget(title: string): Promise<void> { await this.widget(title).getByRole("button", { name: "Pin", exact: true }).click(); }

  /** Contenu du widget du fil, dans son cadre isolé : ce que la personne y voit et y clique. */
  widgetContent(title: string): FrameLocator { return this.widget(title).frameLocator("iframe"); }

  /** Lignes des tours lancés par un horaire, un objectif ou un appel extérieur. */
  get eventWakes(): Locator { return this.root.getByRole("note", { name: "Turn started by an event", exact: true }); }

  /** Notes des tours lancés par un widget, et non par un message de la personne. */
  get wakes(): Locator { return this.root.getByRole("note", { name: "Turn started by a widget", exact: true }); }

  /** Fil des sessions reprises, relu dans leurs journaux, au-dessus de celui de la session. */
  get earlier(): Locator { return this.root.getByRole("group", { name: "Before resuming", exact: true }); }

  /** Message de l'utilisateur dans le fil d'avant la reprise. */
  earlierMessage(text: string): Locator { return this.earlier.getByRole("article", { name: "Your message", exact: true }).filter({ hasText: text }); }

  /** Réponse dans le fil d'avant la reprise. */
  earlierAnswer(text: string): Locator { return this.earlier.getByRole("article", { name: "Response", exact: true }).filter({ hasText: text }); }

  /** En-tête d'une cellule du fil d'avant la reprise, et son corps une fois dépliée. */
  earlierCell(number: number): Locator { return this.earlier.getByRole("button", { name: new RegExp(`^Cell ${number}\\b`) }); }
  earlierCellBody(number: number): Locator { return this.earlier.getByRole("group", { name: new RegExp(`^Cell ${number}\\b`) }); }

  /** Lien « Ouvrir dans Cellules » d'une cellule dépliée du fil d'avant la reprise. */
  earlierCellLink(number: number): Locator { return this.earlierCellBody(number).getByRole("button", { name: "Open in Cells" }); }

  /** Widget vivant du fil d'avant la reprise, désigné par son titre. */
  earlierWidget(title: string): Locator { return this.earlier.getByRole("region", { name: `Widget ${title}`, exact: true }); }

  /** Texte affiché dans le cadre du widget vivant d'avant la reprise. */
  earlierWidgetText(title: string, text: string): Locator { return this.earlierWidget(title).frameLocator("iframe").getByText(text, { exact: true }); }

  /** Vrai quand le widget d'avant la reprise suit immédiatement la cellule `number` dans le fil. */
  async earlierWidgetUnderCell(title: string, number: number): Promise<boolean> {
    return await this.earlier.evaluate((root, { title, number }) => {
      const cell = [...root.querySelectorAll(".step")].find(step => step.querySelector("button")?.textContent?.startsWith(`Cell ${number}`));
      const widget = [...root.querySelectorAll("section.widget")].find(section => section.getAttribute("aria-label") === `Widget ${title}`);
      return !!cell && !!widget && cell.nextElementSibling === widget;
    }, { title, number });
  }

  /** Repère inerte d'un widget du fil d'avant la reprise, désigné par son titre. */
  earlierMarker(title: string): Locator { return this.earlier.locator(".aside").filter({ hasText: `Widget “${title}”` }); }

  /** Tous les repères d'un widget dans le fil, session reprise comprise. */
  markers(title: string): Locator { return this.root.locator(".aside").filter({ hasText: `Widget “${title}”` }); }

  /** Vrai quand le repère du widget suit immédiatement la cellule `number` dans le fil d'avant la reprise. */
  async earlierMarkerUnderCell(title: string, number: number): Promise<boolean> {
    return await this.earlier.evaluate((root, { title, number }) => {
      const cell = [...root.querySelectorAll(".step")].find(step => step.querySelector("button")?.textContent?.startsWith(`Cell ${number}`));
      const marker = [...root.querySelectorAll(".aside")].find(aside => aside.textContent?.includes(`Widget “${title}”`));
      return !!cell && !!marker && cell.nextElementSibling === marker;
    }, { title, number });
  }

  /** Ligne du widget épinglé vivant dans le fil d'avant la reprise. */
  earlierPinnedWidget(title: string): Locator { return this.earlier.getByText(`Widget “${title}” pinned to the right of the thread`); }

  /** Texte visible n'importe où dans le fil, même en partie d'un bloc. */
  text(value: string): Locator { return this.root.getByText(value); }

  /** Note du fil : raccord de reprise, avis de lecture… */
  note(text: string): Locator { return this.root.getByText(text, { exact: true }); }

  /** Messages, réponses et notes du fil, dans l'ordre de la page. */
  get entries(): Locator { return this.root.locator("article, [role=article], .aside"); }

  /** Tous les messages de l'utilisateur du fil. */
  get userMessages(): Locator { return this.root.getByRole("article", { name: "Your message", exact: true }); }

  /** Message de l'utilisateur. */
  userMessage(text: string): Locator { return this.root.getByRole("article", { name: "Your message", exact: true }).filter({ hasText: text }); }

  /** Réponse complète d'un agent, mise en forme en Markdown (le texte en cours d'écriture est à part). */
  answer(text: string): Locator { return this.root.getByRole("article", { name: "Response", exact: true }).filter({ hasText: text }); }

  /** En-tête repliable d'une cellule : « Cellule 2 », « Cellule 3 en erreur · … ». */
  cell(number: number): Locator {
    return this.root.getByRole("button", { name: new RegExp(`^Cell ${number}\\b`) });
  }

  /** Corps d'une cellule dépliée : code, sortie et lien vers Cellules. Il porte le nom de son en-tête. */
  cellBody(number: number): Locator { return this.root.getByRole("group", { name: new RegExp(`^Cell ${number}\\b`) }); }

  /** Carte d'un tour arrêté par une erreur. */
  get failures(): Locator { return this.root.getByRole("alert").filter({ hasText: "The turn stopped" }); }

  /** Ligne « Réflexion… » pendant un tour. */
  get thinking(): Locator { return this.root.getByText("Thinking…", { exact: true }); }

  /** Remonte le fil jusqu'en haut à la molette, pointeur sur le fil, comme une personne qui relit le début. */
  async scrollToTop(): Promise<void> {
    await this.root.hover();
    for (let step = 0; step < 10; step++) await this.page.mouse.wheel(0, -2000);
    await expect.poll(async () => (await scrollAreaOf(this.root)).top).toBe(0);
  }
}
