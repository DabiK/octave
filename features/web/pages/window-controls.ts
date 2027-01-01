// Page object des boutons de la fenêtre de bureau, posés par macOS sur la page : place laissée, alignement, et zones qui déplacent la fenêtre.
// Sert aussi à l'essai de la vraie fenêtre (desktop/test/fenetre.test.mjs).
import { expect } from "playwright/test";
import type { Locator, Page } from "playwright";
import { windowFrame } from "../../../desktop/rules.mjs";

const frame = windowFrame("darwin");
/** Les trois boutons, mesurés sous macOS 26 : 60 pixels sur 14. */
const SIZE = { width: 60, height: 14 };
const at = frame.trafficLightPosition ?? { x: 0, y: 0 };
/** Zone des boutons, avec un peu d'air autour. */
const ZONE = { left: at.x - 6, top: at.y - 6, right: at.x + SIZE.width + 6, bottom: at.y + SIZE.height + 6 };

export class WindowControls {
  readonly page: Page;

  constructor(page: Page) { this.page = page; }

  /** Joue dans un navigateur la zone qu'Electron annonce à la page. À appeler avant son chargement. */
  static async simulate(page: Page): Promise<void> {
    // Les boutons, puis la même marge à droite qu'à gauche.
    await page.addInitScript(({ x, height }) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`:root { --controls-x: ${x}px; --controls-height: ${height}px; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }, { x: at.x * 2 + SIZE.width, height: frame.titleBarOverlay?.height ?? 0 });
  }

  /** Textes, images et commandes visibles qui passent sous les boutons de la fenêtre, dont la taille ne suit pas le zoom de la page. */
  async covered(zoom = 1): Promise<string[]> {
    return this.page.evaluate(async zone => {
      // Un panneau qui arrive passe d'abord à côté des boutons : mesurer sa place finale.
      await Promise.all(document.getAnimations().filter(item => item.effect?.getComputedTiming().endTime !== Infinity).map(item => item.finished.catch(() => {})));
      const found = new Set<string>();
      const shown = (element: Element, rect: DOMRect) => {
        let { left, top, right, bottom } = rect;
        // Seule la partie que laissent voir les zones qui défilent compte.
        for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
          if (getComputedStyle(node).overflow === "visible" || (node === element && !element.childNodes.length)) continue;
          const clip = node.getBoundingClientRect();
          left = Math.max(left, clip.left); top = Math.max(top, clip.top); right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
        }
        return right > left && bottom > top && right > zone.left && left < zone.right && bottom > zone.top && top < zone.bottom;
      };
      const visible = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest(".sr-only");
      for (const element of document.querySelectorAll("#app :is(button, a, input, select, textarea, svg, img, .brand, .brand-small)")) {
        if (visible(element) && shown(element, element.getBoundingClientRect())) found.add(element.getAttribute("aria-label") ?? (element.textContent?.trim() || element.tagName));
      }
      const texts = document.createTreeWalker(document.querySelector("#app")!, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const parent = node.parentElement!;
        if (!node.textContent?.trim() || !visible(parent)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some(rect => shown(parent, rect))) found.add(node.textContent.trim());
      }
      return [...found];
    }, { left: ZONE.left / zoom, top: ZONE.top / zoom, right: ZONE.right / zoom, bottom: ZONE.bottom / zoom });
  }

  async checkClear(zoom = 1): Promise<void> {
    await expect.poll(() => this.covered(zoom)).toEqual([]);
  }

  /** La page lève dès sa zone principale : seul son message d'erreur s'affiche. */
  static async breakPage(page: Page): Promise<void> {
    await page.addInitScript(() => {
      const create = Document.prototype.createElementNS;
      Document.prototype.createElementNS = function (this: Document, ...args: Parameters<Document["createElementNS"]>) {
        if (args[1] === "main") throw new Error("Zone principale refusée par l'essai");
        return create.apply(this, args);
      } as Document["createElementNS"];
    });
  }

  get failure(): Locator { return this.page.getByRole("alert").filter({ hasText: "The Octave view could not load" }); }

  /** Commande de la barre latérale et titre de la session, centrés sur la ligne des boutons. */
  async checkAligned(): Promise<void> {
    const middle = at.y + SIZE.height / 2;
    for (const target of [this.page.getByRole("button", { name: /^(Collapse|Expand) conversations sidebar$/ }), this.page.getByRole("heading", { level: 1 })]) {
      await expect.poll(async () => {
        const box = await target.boundingBox();
        return box ? Math.abs(box.y + box.height / 2 - middle) : Infinity;
      }).toBeLessThanOrEqual(1);
    }
  }

  /**
   * Ce que la fenêtre ferait d'un appui en haut de la page. Comme Electron, lit les zones `app-region` dans l'ordre du document :
   * la dernière qui contient le point l'emporte, quel que soit l'élément affiché au-dessus.
   */
  async dragging(): Promise<{ moves: boolean; stuck: string[] }> {
    return this.page.evaluate(() => {
      const regions: { drag: boolean; left: number; top: number; right: number; bottom: number }[] = [];
      const read = (style: CSSStyleDeclaration) => style.getPropertyValue("app-region") || style.getPropertyValue("-webkit-app-region");
      for (const element of document.querySelectorAll("body, body *")) {
        if (!element.checkVisibility()) continue;
        const own = read(getComputedStyle(element)), before = getComputedStyle(element, "::before");
        if (own === "drag" || own === "no-drag") { const { left, top, right, bottom } = element.getBoundingClientRect(); regions.push({ drag: own === "drag", left, top, right, bottom }); }
        // La bande du haut de la page est un pseudo-élément fixe, sans boîte à lire.
        if (read(before) === "drag") regions.push({ drag: true, left: 0, top: 0, right: innerWidth, bottom: parseFloat(before.height) || 0 });
      }
      const moves = (x: number, y: number) => regions.reduce((drag, item) => x >= item.left && x < item.right && y >= item.top && y < item.bottom ? item.drag : drag, false);
      const stuck = [...document.querySelectorAll("button, a, input, select, textarea")].filter(element => {
        if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const box = element.getBoundingClientRect(), x = box.left + box.width / 2;
        // Une commande cachée par le défilement de sa liste ne se clique pas.
        return [box.top + 2, box.top + box.height / 2, box.bottom - 2].some(y => element.contains(document.elementFromPoint(x, y)) && moves(x, y));
      }).map(element => element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.tagName);
      return { moves: [0.15, 0.5, 0.85].every(part => moves(innerWidth * part, 4)), stuck };
    });
  }

  async checkDragging(): Promise<void> {
    await expect.poll(() => this.dragging()).toEqual({ moves: true, stuck: [] });
  }

  /** Dans un navigateur : aucune bande ne déplace la fenêtre, et la marque, la commande de la barre latérale et le titre touchent les bords comme sans app. */
  async checkAbsent(): Promise<void> {
    expect(await this.dragging()).toEqual({ moves: false, stuck: [] });
    const corner = async (target: Locator) => { const box = await target.boundingBox(); return box && [Math.round(box.x), Math.round(box.y)]; };
    const sidebar = this.page.getByRole("navigation", { name: "Conversations" }), title = this.page.getByRole("heading", { level: 1 });
    expect(await corner(sidebar)).toEqual([0, 0]);
    expect((await corner(sidebar.locator(".brand")))?.[1]).toBe(14);
    expect((await corner(title))?.[0]).toBe(264 + 20);
    await this.page.getByRole("button", { name: "Collapse conversations sidebar" }).click();
    await expect.poll(() => corner(this.page.getByRole("button", { name: "Expand conversations sidebar" }))).toEqual([8, 14]);
    expect((await corner(title))?.[0]).toBe(48 + 20);
  }
}
