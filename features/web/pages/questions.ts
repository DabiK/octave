// Page object du panneau des questions en attente, au-dessus de la saisie, et de leur trace dans le fil une fois closes.
import type { Locator, Page } from "playwright";

/** Ce que le fil garde d'une question close, d'après son issue. */
export const QUESTION_OUTCOMES = {
  "répondue": "Answer sent",
  "expirée": "Question expired without an answer",
  "close pendant la coupure": "Question closed while offline",
} as const;
export type QuestionOutcome = keyof typeof QUESTION_OUTCOMES;

export class QuestionsPanel {
  readonly page: Page;
  readonly root: Locator;
  /** « Question en attente », suivi de « · 1 sur 2 » quand plusieurs attendent. */
  readonly status: Locator;
  readonly next: Locator;
  readonly previous: Locator;
  readonly freeAnswer: Locator;
  readonly respondButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.root = page.getByRole("region", { name: "Pending questions" });
    this.status = this.root.getByRole("status");
    this.next = this.root.getByRole("button", { name: "Next question" });
    this.previous = this.root.getByRole("button", { name: "Previous question" });
    this.freeAnswer = this.root.getByLabel("Free-form answer");
    this.respondButton = this.root.getByRole("button", { name: "Answer", exact: true });
  }

  /** Question affichée, quelle qu'elle soit : un seul groupe à la fois dans le panneau. */
  get shown(): Locator { return this.root.getByRole("group"); }

  /** Question affichée, nommée par son texte. */
  question(text: string): Locator { return this.root.getByRole("group", { name: text, exact: true }); }

  /** Texte de la question affichée, sans ses options ni sa réponse libre. */
  questionText(text: string): Locator { return this.question(text).getByText(text, { exact: true }); }

  /** La carte d'un serveur proposé : où il mène, pourquoi, et qui le publie. */
  get proposal(): Locator { return this.shown; }

  /** Bouton d'une option de la question affichée. */
  option(name: string): Locator { return this.root.getByRole("button", { name, exact: true }); }

  /** Boutons d'option de la question affichée, dans l'ordre. */
  get options(): Locator { return this.root.getByRole("group").getByRole("button").filter({ hasNotText: "Answer" }); }

  /** Écrit une réponse libre et l'envoie. */
  async answerFreely(text: string): Promise<void> {
    await this.freeAnswer.fill(text);
    await this.respondButton.click();
  }

  /** Fil de la session, où restent les traces des questions closes. */
  private get thread(): Locator { return this.page.getByRole("region", { name: "Thread", exact: true }); }

  /** Message d'avancement publié par l'agent dans le fil (`user.notify`) : « Étape 12 ». */
  progress(text: string): Locator { return this.thread.getByText(text, { exact: true }); }

  /** Ligne du fil qui garde une question close : « Réponse transmise : « Version ? » ». */
  history(text: string, outcome: QuestionOutcome): Locator {
    return this.thread.getByText(`${QUESTION_OUTCOMES[outcome]}: “${text}”`, { exact: true });
  }

  /** Toutes les lignes du fil qui gardent cette question, quelle que soit son issue. */
  anyHistory(text: string): Locator { return this.thread.getByText(new RegExp(`: “${escape(text)}”$`)); }
}

function escape(text: string): string { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
