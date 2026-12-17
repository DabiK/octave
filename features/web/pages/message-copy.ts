// Page object des boutons Copier du fil : un sous chaque message envoyé, un sous chaque réponse complète, et le
// presse-papiers du navigateur tel qu'une autre application le lirait. Le bouton change de nom après un clic
// (« Copié », « Copie impossible ») : on le retrouve sous son message, quel que soit son état. Le tour qui réunit un
// message et son bouton n'a pas de rôle, d'où sa classe ; le message et la réponse sont des articles nommés.
import type { Locator, Page } from "playwright";
import type { OctavePage } from "./octave-page.ts";
import type { ThreadPanel } from "./thread.ts";

const ANY_STATE = /^(Copier le message|Copier la réponse|Copier l’extrait|Copié|Copie impossible)$/;

export class MessageCopy {
  readonly page: Page;
  private readonly thread: ThreadPanel;

  constructor(app: OctavePage) {
    this.page = app.page;
    this.thread = app.thread;
  }

  /** Bouton de copie sous mon message qui contient `text`. */
  ofMessage(text: string): Locator {
    return this.thread.root.locator(".turn.user").filter({ has: this.page.getByRole("article", { name: "Ton message", exact: true }).filter({ hasText: text }) })
      .getByRole("button", { name: ANY_STATE });
  }

  /** Texte affiché de mon message, sans la mention « Extrait du journal » : un morceau de l'article, d'où la classe. */
  shownMessage(text: string): Locator { return this.thread.userMessage(text).locator(".pre-wrap"); }

  /** Bouton de copie sous la réponse complète qui contient `text`. */
  ofAnswer(text: string): Locator {
    return this.thread.root.locator(".turn.assistant").filter({ has: this.page.getByRole("article", { name: "Réponse", exact: true }).filter({ hasText: text }) })
      .getByRole("button", { name: ANY_STATE });
  }

  /** Boutons au repos sous les messages envoyés. */
  get messageButtons(): Locator { return this.thread.root.getByRole("button", { name: "Copier le message", exact: true }); }

  /** Boutons au repos sous les réponses. */
  get answerButtons(): Locator { return this.thread.root.getByRole("button", { name: "Copier la réponse", exact: true }); }

  /** Texte du presse-papiers, lu par la page avec le droit accordé au contexte. */
  async clipboard(): Promise<string> {
    return this.page.evaluate(() => navigator.clipboard.readText());
  }
}
