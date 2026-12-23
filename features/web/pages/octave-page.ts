// Page object racine : la page de session d'Octave, ouverte par le lien à clé unique du lanceur.
// Chaque zone de la page a son page object ; les étapes ne connaissent ni les classes CSS ni la structure du DOM.
import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";
import { ComposerPanel } from "./composer.ts";
import { SidebarPanel } from "./sidebar.ts";
import { ThreadPanel } from "./thread.ts";

export class OctavePage {
  readonly page: Page;
  readonly thread: ThreadPanel;
  readonly composer: ComposerPanel;
  readonly sidebar: SidebarPanel;

  constructor(page: Page) {
    this.page = page;
    this.thread = new ThreadPanel(page);
    this.composer = new ComposerPanel(page);
    this.sidebar = new SidebarPanel(page);
  }

  /** Ouvre le lien et attend que la page soit en direct avec le moteur : la saisie invite à écrire. */
  async goto(link: string): Promise<void> {
    await this.page.goto(link);
    await this.composer.waitLive();
  }

  async visit(address: string): Promise<void> {
    await this.page.goto(new URL(address, this.page.url()).href);
  }

  async reload(): Promise<void> {
    await this.page.reload();
    // Le fil peut être masqué ou ouvert sur un agent sans zone de saisie.
    await expect(this.sidebar.ready).toBeVisible();
  }

  /** Recharge pendant un tour : la session n'est pas au repos, la saisie sert à réorienter. */
  async reloadDuringTurn(): Promise<void> {
    await this.page.reload();
    await expect(this.composer.message).toHaveAttribute("placeholder", /^Steer this turn/);
  }

  /** Titre de la session, en haut de la page : le premier message de la conversation. */
  get title() { return this.page.getByRole("heading", { level: 1 }); }

  /**
   * Ce qui dépasse de la fenêtre et ferait défiler la page elle-même, en pixels. Seules les zones de la page
   * (barre latérale, fil, listes) défilent : la page entière tient dans la fenêtre, à 0 sur les deux axes.
   */
  async pageOverflow(): Promise<{ vertical: number; horizontal: number }> {
    return this.page.evaluate(() => {
      const root = document.scrollingElement ?? document.documentElement;
      return { vertical: root.scrollHeight - root.clientHeight, horizontal: root.scrollWidth - root.clientWidth };
    });
  }

  /** Change la hauteur de la fenêtre, sans toucher à sa largeur. */
  async setWindowHeight(height: number): Promise<void> {
    await this.page.setViewportSize({ width: this.page.viewportSize()?.width ?? 1280, height });
  }

  /** Bandeau d'état de la connexion (absent quand tout va bien). */
  get banner() { return this.page.getByRole("status").filter({ hasText: /engine/i }); }

  get btwInput() { return this.sessionPanel.getByRole("textbox", { name: "Side message" }); }
  get btwThread() { return this.sessionPanel.getByRole("log", { name: "Side chat" }); }
  get btwMessage() { return this.thread.root.getByRole("article", { name: "Message from BTW" }); }
  async forwardBtw(text: string, reply = false) {
    await this.btwInput.fill(text);
    await this.sessionPanel.getByRole("button", { name: reply ? "Ask main" : "Send to main" }).click({ timeout: 3500 });
  }
  get endBtw() { return this.sessionPanel.getByRole("button", { name: "End side chat" }); }
  async askBtw(text: string) {
    const input = this.btwInput;
    await input.fill(text);
    await input.press("Enter");
  }
  get sessionPanel() { return this.page.getByRole("complementary", { name: "Session panel" }); }
  get openPanel() { return this.page.getByRole("button", { name: "Open session panel" }); }
  get expandPanel() { return this.sessionPanel.getByRole("button", { name: "Expand panel" }); }
  get restorePanel() { return this.sessionPanel.getByRole("button", { name: "Restore panel" }); }
  get closePanel() { return this.sessionPanel.getByRole("button", { name: "Close panel" }); }

  async checkNoFloatingTools() {
    await expect(this.page.getByRole("button", { name: /^(Cells|Workflows)(?: ·|$)/ })).toHaveCount(0);
  }

  get newTab() { return this.sessionPanel.getByRole("button", { name: "New tab", exact: true }); }
  get openTabs() { return this.sessionPanel.getByRole("navigation", { name: "Session views" }).locator("button[aria-current]"); }
  card(name: string | RegExp) { return this.sessionPanel.getByRole("region", { name: "Open" }).getByRole("button", { name }); }
  closeTab(name: string) { return this.sessionPanel.getByRole("button", { name: `Close ${name} tab`, exact: true }); }

  async previousTab() {
    await this.openTabs.and(this.page.locator('[aria-current="page"]')).press("ArrowLeft");
  }

  async checkCards() {
    for (const name of ["Cells", "Agents", "Files", "Workflows", "Variables", "Lots", "Branches"]) {
      await expect(this.card(name)).toBeVisible();
    }
    await expect(this.openTabs).toHaveCount(0);
  }

  /**
   * Joue `event` une fois, entre la lecture de la page et le premier geste ou la première attente qui suit, dès que `target` est affiché.
   * À appeler juste avant le geste visé : une étape glissée entre les deux déclencherait `event` trop tôt.
   */
  async beforeNextGesture(target: Locator, event: () => Promise<void>): Promise<void> {
    await this.page.addLocatorHandler(target, event, { times: 1, noWaitAfter: true });
  }

  /**
   * Ouvre une vue du panneau, d'où qu'on parte. Un agent ou un workflow qui démarre ouvre le panneau tout seul : si la cible d'un geste
   * disparaît entre sa lecture et le clic, on repart de ce que la page montre.
   */
  async openView(name: string | RegExp) {
    const click = (target: Locator) => target.click({ timeout: 2000 });
    await expect(async () => {
      if (!await this.sessionPanel.isVisible()) await click(this.openPanel);
      if (await this.tab(name).isVisible()) return click(this.tab(name));
      if (!await this.card(name).isVisible()) await click(this.newTab);
      await click(this.card(name));
    }).toPass({ timeout: 15_000 });
  }

  async checkSplitWithoutSidebar() {
    await expect(this.thread.root).toBeVisible();
    await expect(this.sessionPanel).toBeVisible();
    await expect.poll(async () => {
      const [toggle, thread, panel] = await Promise.all([this.sidebar.expand.boundingBox(), this.thread.root.boundingBox(), this.sessionPanel.boundingBox()]);
      return !!(toggle && thread && panel && thread.x >= toggle.x + toggle.width && thread.x + thread.width <= panel.x + 1);
    }).toBe(true);
    expect(await this.pageOverflow()).toEqual({ vertical: 0, horizontal: 0 });
  }

  async checkPanelLayout(expanded: boolean) {
    await expect(this.sidebar.root).toBeVisible();
    await expect(this.thread.root).toBeVisible({ visible: !expanded });
    await expect(this.composer.area).toBeVisible({ visible: !expanded });
    const left = expanded ? this.sidebar.root : this.thread.root;
    await expect.poll(async () => {
      const before = await left.boundingBox(), panel = await this.sessionPanel.boundingBox();
      if (!before || !panel) return false;
      const gap = panel.x - before.x - before.width;
      return (expanded ? Math.abs(gap) < 1 : gap >= -1) && Math.abs(panel.x + panel.width - this.page.viewportSize()!.width) < 1;
    }).toBe(true);
    expect(await this.pageOverflow()).toEqual({ vertical: 0, horizontal: 0 });
  }

  tab(name: string | RegExp) { return this.openTabs.and(this.page.getByRole("button", { name })); }
}
