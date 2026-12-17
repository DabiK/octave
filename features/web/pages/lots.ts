// Page object de la vue Lots : tableaux de lots, espaces, droits, messages, progressions et rappels de l'équipe.
import type { Locator, Page } from "playwright";
import { expect } from "playwright/test";
import type { OctavePage } from "./octave-page.ts";

export class LotsPanel {
  readonly page: Page;
  readonly app: OctavePage;

  constructor(app: OctavePage) {
    this.app = app;
    this.page = app.page;
  }

  async open(): Promise<void> {
    await this.app.tab("Lots").click();
    await expect(this.page.getByRole("button", { name: /^(Relire|Lecture…)$/ })).toBeVisible();
  }

  /** Section d'un tableau de lots, nommée par son espace. */
  table(space: string): Locator { return this.page.getByRole("region", { name: `Lots de ${space}`, exact: true }); }
  /** Titre de la section : « Lots partagés espace : jobs 1 réservé · 1 libre ». */
  tableHeading(space: string): Locator { return this.table(space).getByRole("heading"); }
  /** Identifiants des lots du tableau, un par ligne. */
  lotIds(space: string): Locator { return this.table(space).getByRole("rowheader"); }
  lot(space: string, id: string): Locator {
    return this.table(space).getByRole("row").filter({ has: this.page.getByRole("rowheader", { name: id, exact: true }) });
  }

  get spaces(): Locator { return this.page.getByRole("region", { name: "Espaces partagés" }); }
  get rights(): Locator { return this.page.getByRole("region", { name: "Droits sur les espaces" }); }
  rightsOf(agent: string): Locator {
    return this.rights.getByRole("row").filter({ has: this.page.getByRole("rowheader", { name: agent, exact: true }) });
  }

  get messages(): Locator { return this.page.getByRole("region", { name: "Messages de l'équipe" }); }
  get reminders(): Locator { return this.page.getByRole("region", { name: "Rappels" }); }

  /** Entrée d'un message, d'une progression ou d'un rappel : texte, puis ligne d'origine. Aucun rôle ne les sépare, d'où la classe. */
  entry(section: Locator, text: string): Locator {
    return section.locator(".message-row").filter({ has: this.page.getByText(text, { exact: true }) });
  }
  entryLine(section: Locator, text: string): Locator { return this.entry(section, text).locator(".sub"); }
}
