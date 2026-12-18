// Page object des réflexions du fil : une section repliable par message de l'agent, reçue en direct seulement.
// Son en-tête se nomme « Réflexion en cours » pendant le message, puis « Réflexion N mots ».
import type { Locator } from "playwright";
import type { ThreadPanel } from "./thread.ts";

export class ThreadThoughts {
  private readonly thread: ThreadPanel;

  constructor(thread: ThreadPanel) { this.thread = thread; }

  /** En-têtes des réflexions, dans l'ordre du fil. */
  get heads(): Locator { return this.thread.root.getByRole("button", { name: /^Réflexion\b/ }); }

  /** Corps des réflexions dépliées ; chacun porte le nom de son en-tête. */
  get bodies(): Locator { return this.thread.root.getByRole("group", { name: /^Réflexion\b/ }); }

  /** En-têtes repliables des réflexions et des cellules, dans l'ordre du fil. */
  get steps(): Locator { return this.thread.root.getByRole("button", { name: /^(Réflexion|Cellule \d+)\b/ }); }

  /** Déplie la première réflexion du fil. */
  async unfoldFirst(): Promise<void> { await this.heads.first().click(); }
}
