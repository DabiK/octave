// Page object racine : la page de session d'Octave, ouverte par le lien à clé unique du lanceur.
// Chaque zone de la page a son page object ; les étapes ne connaissent ni les classes CSS ni la structure du DOM.
import { expect } from "playwright/test";
import type { Page } from "playwright";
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
    await expect(this.sidebar.root.getByText("prête", { exact: true })).toBeVisible();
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
  get banner() { return this.page.getByRole("status").filter({ hasText: /moteur/i }); }

  /** Onglet des vues de la session : « Fil », « Cellules · 2 », « Variables », « Lots », « Branches ». */
  tab(name: string | RegExp) { return this.page.getByRole("navigation", { name: "Vues de la session" }).getByRole("button", { name }); }
}
