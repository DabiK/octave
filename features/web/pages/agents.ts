// Capsule, liste et conversations du panneau Agents.
import type { Locator, Page } from "playwright";
import type { OctavePage } from "./octave-page.ts";

export class AgentsView {
  readonly page: Page;
  private readonly app: OctavePage;

  constructor(app: OctavePage) {
    this.app = app;
    this.page = app.page;
  }

  async openList() {
    await this.app.openView(/^Agents/);
    const back = this.app.sessionPanel.getByRole("button", { name: "All agents", exact: true });
    if (await back.isVisible()) await back.click();
  }

  get capsule() { return this.page.getByRole("button", { name: /^Show agents/ }); }
  get result() { return this.app.sessionPanel.getByRole("article", { name: "Agent result" }); }
  get emphasis() { return this.result.locator(".md strong"); }
  async fits(name: string) {
    return this.capsule.getByText(name, { exact: true }).evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
  }

  row(name: string) {
    return this.app.sessionPanel.getByRole("button").filter({ has: this.page.getByText(name, { exact: true }) });
  }
  rowState(name: string) { return this.row(name).locator(".agent-status"); }
  get rowNames() { return this.app.sessionPanel.locator(".agent-name"); }
  get children() { return this.app.sessionPanel.getByRole("navigation", { name: "Subagents" }); }
  get childNames() { return this.children.locator(".agent-name"); }
  child(name: string) { return this.children.getByRole("button").filter({ has: this.page.getByText(name, { exact: true }) }); }
  parent(name: string) {
    return this.app.sessionPanel.getByRole("navigation", { name: "Agent path" }).getByRole("button", { name, exact: true });
  }
  get workerThread() { return this.app.sessionPanel.getByRole("region", { name: "Agent thread" }); }
  get title() { return this.app.sessionPanel.getByRole("heading", { level: 2 }); }
  get readOnly() { return this.app.sessionPanel.getByText(/^Read only/); }
  get pastAgents() { return this.page.getByRole("main", { name: "Past session" }).getByRole("button", { name: /^Agents/ }); }
  async openHandoff(name: string) { await this.handoff(name).getByRole("button", { name: "Open chat" }).click(); }

  /** Ligne repliable du fil : « A délégué à revue-contrat » ou « A ouvert la branche essai-parseur », avec le modèle. */
  delegation(name: string, kind: "délégation" | "branche" = "délégation"): Locator {
    const label = kind === "branche" ? `Opened branch ${name}` : `Delegated to ${name}`;
    return this.app.thread.root.getByRole("button", { name: new RegExp(`^${escape(label)}(\\s|$)`) });
  }

  /** Le fil connaît la délégation : sa ligne, ou le groupe replié qui compte ses agents. */
  delegated(name: string): Locator {
    return this.delegation(name).or(this.app.thread.root.locator(".group > .step-head").filter({ hasText: /\d agents?/ })).first();
  }

  /** Carte de remise d'un agent dans le fil, article « Remise de … » : « revue-contrat a terminé », « ouvrier a échoué »… */
  handoff(name: string): Locator { return this.page.getByRole("article", { name: `Handoff from ${name}`, exact: true }); }

  /** Consigne reçue par un worker, en tête de sa conversation : elle s'affiche comme un message, mais s'annonce autrement. */
  instruction(text: string): Locator { return this.workerThread.getByRole("article", { name: "Instruction", exact: true }).filter({ hasText: text }); }

  /** Le bloc des entrées et ses voisins en direct forment une seule suite, dans l'ordre de lecture. */
  entries(worker: boolean): Locator {
    const thread = worker ? this.workerThread : this.app.thread.root;
    return thread.locator(":scope > .thread-items > *, :scope > :not(.thread-items)");
  }

  /** Ligne d'activité en bas du fil ouvert : « Thinking… », « ouvrier is working… » ou un nouvel essai en attente. */
  activityLine(text: string): Locator {
    return this.app.thread.root.or(this.workerThread).getByText(text, { exact: true });
  }

  /** Ligne d'attente d'un nouvel essai, en bas du fil de l'agent concerné. */
  get retryNotice(): Locator { return this.page.getByRole("status").filter({ hasText: /^Retry / }); }
}

function escape(text: string): string { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
