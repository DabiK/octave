// Prolongement du page object du fil : texte en cours d'écriture, réponses complètes, détail des cellules dépliées
// (code, état, sortie) et rechargement de la page. Le titre et l'état d'une cellule ne sont que des morceaux du nom
// de son bouton d'en-tête : aucun rôle ne les désigne, d'où leurs classes.
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import { exactly } from "./markdown.ts";
import type { OctavePage } from "./octave-page.ts";
import type { ThreadPanel } from "./thread.ts";

export class ThreadDetails {
  private readonly app: OctavePage;
  readonly thread: ThreadPanel;

  constructor(app: OctavePage) {
    this.app = app;
    this.thread = app.thread;
  }

  /** Réponse en cours d'écriture, relayée en direct avant que le journal ne publie le message. */
  get streaming(): Locator { return this.thread.root.getByRole("article", { name: "Responding", exact: true }); }

  /** Réponses complètes du fil, dans l'ordre. */
  get answers(): Locator { return this.thread.root.getByRole("article", { name: "Response", exact: true }); }

  /** Dernière réponse complète du fil. */
  get lastAnswer(): Locator { return this.answers.last(); }

  /** Mention d'une réponse encore réduite à l'extrait du journal. */
  get excerptNotices(): Locator { return this.thread.root.getByText(/^Log excerpt/); }

  get backgroundButtons() { return this.app.page.getByRole("button", { name: "Background", exact: true }); }

  async expectDelayedBackground() {
    const started = Date.now();
    await expect(this.backgroundButtons).toHaveCount(0);
    await expect(this.thread.root.getByRole("button", { name: "Background", exact: true })).toBeVisible({ timeout: 14000 });
    expect(Date.now() - started).toBeGreaterThan(8500);
  }

  async expectInterruptedWait() {
    const detail = this.app.page.getByRole("region", { name: "Cell details" });
    await expect(detail).toContainText("wait interrupted");
    await expect(detail).toContainText("A new message interrupted this wait");
    await expect(detail).not.toContainText(/Traceback|RuntimeError/);
    await expect(this.app.page.getByRole("button", { name: "Errors · 0" })).toBeVisible();
  }

  async backgroundInThread() {
    await this.thread.root.getByRole("button", { name: "Background", exact: true }).click({ timeout: 14000 });
  }

  async backgroundInDetail() {
    await this.app.page.locator(".detail-head").getByRole("button", { name: "Background" }).waitFor();
    await this.app.page.locator(".detail-head").getByRole("button", { name: "Background" }).click();
    await expect(this.backgroundButtons).toHaveCount(0);
  }

  /** En-têtes de toutes les cellules du fil. */
  get cellHeads(): Locator { return this.thread.root.getByRole("button", { name: /^Cell \d+/ }); }

  /** Titre d'une cellule, sans son état : « Cellule 3 en erreur · import elf ». */
  title(number: number): Locator { return this.thread.cell(number).locator(".ellipsis"); }

  /** État court à droite de l'en-tête : « en cours », « 0,4 s », « erreur · 0 s ». */
  state(number: number): Locator { return this.thread.cell(number).locator(".step-meta"); }

  /** Déplie une cellule repliée ; une cellule déjà dépliée le reste. */
  async unfold(number: number): Promise<void> {
    const head = this.thread.cell(number);
    if (await head.getAttribute("aria-expanded") !== "true") await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true");
  }

  /** Lignes de travail visibles sans rien déplier : étapes, cellules seules et groupes, hors messages et réponses. */
  get lines(): Locator { return this.thread.root.locator(".thread-items > .step"); }

  /**
   * Relève à chaque image les sauts des lignes et celles qui s'ouvrent, jusqu'à `movements`. Une ligne qui glisse ne franchit en une
   * image qu'une partie du chemin qui lui reste, vers sa place ; elle saute quand elle s'en éloigne ou y arrive d'un coup.
   */
  async watchRows(): Promise<void> {
    await this.app.page.evaluate(() => {
      const report = { jump: 0, opened: 0, frames: 0 }, seen = new Map<Element, number>();
      (window as unknown as { rows: typeof report }).rows = report;
      let last = performance.now();
      const look = (now: number) => {
        // Une image très en retard cumule plusieurs pas d'un mouvement : elle ne dit rien d'un saut.
        const late = now - last > 60;
        last = now;
        report.frames++;
        for (const row of document.querySelectorAll(".thread-items > *")) {
          const { top } = row.getBoundingClientRect(), was = seen.get(row);
          seen.set(row, top);
          if (was !== undefined && !late) {
            const left = top - new DOMMatrix(getComputedStyle(row).transform).m42 - was, step = top - was;
            if (step * left < 0 || Math.abs(step) > Math.abs(left) * .8) report.jump = Math.max(report.jump, Math.abs(step));
          }
          if (row.querySelector('[aria-expanded="true"]')) report.opened++;
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  }
  async movements(): Promise<{ jump: number; opened: number; frames: number }> {
    return await this.app.page.evaluate(() => (window as unknown as { rows: { jump: number; opened: number; frames: number } }).rows);
  }

  /** Étape nommée ou groupe d'étapes, par le début de sa ligne. */
  line(name: string): Locator { return this.thread.root.locator(".group > .cell-heading > .step-head").filter({ hasText: new RegExp(`^${name}`) }); }

  /** Hauteur de la ligne entière, avec ce qui suit son bouton. */
  async rowHeight(name: string): Promise<number> { return (await this.line(name).locator("../..").boundingBox())!.height; }

  /** Groupes et étapes nommées encore repliés. */
  private get foldedGroups(): Locator { return this.thread.root.locator('.group > .cell-heading > .step-head[aria-expanded="false"]'); }

  /** Déplie les groupes et les étapes nommées, jusqu'à ce que chaque cellule du fil ait sa ligne. */
  async unfoldGroups(): Promise<void> { await this.unfoldEach(this.foldedGroups); }

  /**
   * Déplie toutes les cellules du fil. Le tour peut se terminer pendant ce temps : les cellules encore repliées rentrent alors dans
   * un groupe, à rouvrir, et celles déjà dépliées restent visibles. D'où une seule liste, relue à chaque clic, sans compte fixé d'avance.
   */
  async unfoldAll(): Promise<void> {
    await this.unfoldEach(this.foldedGroups.or(this.thread.root.getByRole("button", { name: /^Cell \d+/, expanded: false })));
  }

  private async unfoldEach(folded: Locator): Promise<void> {
    while (await folded.count()) await folded.first().click();
  }

  /** Code de la cellule dépliée. */
  code(number: number): Locator { return this.thread.cellBody(number).getByRole("figure", { name: "Code", exact: true }); }

  /** Fragment coloré du code de la cellule dépliée dont le texte est exactement `text`. */
  codeToken(number: number, text: string): Locator { return this.code(number).locator("span").filter({ hasText: exactly(text) }); }

  /** Sortie affichée de la cellule dépliée : le panneau des canaux, nommé par le canal choisi s'il est donné. */
  output(number: number, channel?: string): Locator {
    return this.thread.cellBody(number).getByRole("tabpanel", channel === undefined ? {} : { name: channel, exact: true });
  }

  /** Canaux de sortie proposés : « stdout », « erreur »… */
  channels(number: number): Locator {
    return this.thread.cellBody(number).getByRole("tablist", { name: "Output channels" }).getByRole("tab");
  }

  /** Phrase d'explication dans le corps de la cellule (sortie non observée, trop volumineuse…). */
  notice(number: number, text: RegExp): Locator { return this.thread.cellBody(number).getByText(text); }

  /** Carte d'échec d'un tour et sa raison. */
  get failures(): Locator { return this.thread.failures; }

  /** Recharge l'onglet comme la touche F5 : la page rouvre le moteur par son droit gardé dans le navigateur. */
  async reload(): Promise<void> {
    await this.app.page.reload();
    await this.app.composer.waitLive();
  }
}
