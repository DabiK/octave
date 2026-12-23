// Page object de l'introduction (la session Python, puis les agents) et des repères de la première session.
import type { Locator, Page } from "playwright";

export class IntroductionPage {
  readonly page: Page;
  constructor(page: Page) { this.page = page; }

  get root(): Locator { return this.page.getByRole("main", { name: "How Octave works", exact: true }); }
  title(text: string): Locator { return this.root.getByRole("heading", { level: 1, name: text, exact: true }); }
  button(name: string): Locator { return this.root.getByRole("button", { name, exact: true }); }
  get close(): Locator { return this.button("Close introduction"); }
  get fromSidebar(): Locator { return this.page.getByRole("navigation", { name: "Conversations" }).getByRole("button", { name: "How Octave works", exact: true }); }

  /** Noms gardés par la session Python à ce point de l'exemple. */
  get kept(): Locator { return this.root.getByRole("region", { name: "The Python session", exact: true }).getByRole("term"); }
  get summary(): Locator { return this.root.getByText("Summary of the conversation", { exact: true }); }
  /** Un groupe par agent lancé dans l'exemple. */
  get children(): Locator { return this.root.getByRole("group", { name: /^(Worker|Fork) \d$/ }); }

  /** Repère de la première session, nommé « Tip 1 of 3 ». */
  get tips(): Locator { return this.page.getByRole("region", { name: /^Tip \d of 3$/ }); }
  /** Annonce du premier repère, qui paraît sans être demandé. */
  get tipNotice(): Locator { return this.page.getByRole("status", { name: "Tips", exact: true }); }
  tip(number: number): Locator { return this.page.getByRole("region", { name: `Tip ${number} of 3`, exact: true }); }
}
