// Page object des widgets épinglés : le bouton « Widgets · N » du fil, son panneau, ses onglets nommés,
// le widget affiché, mesuré à l'écran, et le bord gauche qui le réduit ou l'agrandit.
import type { Locator, Page } from "playwright";

export interface Size { width: number; height: number }

export class PinnedWidgetsPanel {
  readonly page: Page;
  readonly toggle: Locator;
  readonly panel: Locator;
  readonly handle: Locator;

  constructor(page: Page) {
    this.page = page;
    this.toggle = page.locator(".peek").getByRole("button", { name: /^Widgets · / });
    this.panel = page.getByRole("region", { name: "Pinned widgets", exact: true });
    this.handle = page.getByRole("separator", { name: "Pinned widget size", exact: true });
  }

  /** Onglets du panneau, un par widget épinglé, dans l'ordre. */
  get tabs(): Locator { return this.panel.getByRole("tab"); }
  tab(name: string): Locator { return this.panel.getByRole("tab", { name, exact: true }); }
  /** Onglet du widget affiché. */
  get selectedTab(): Locator { return this.panel.getByRole("tab", { selected: true }); }

  /** Vrai quand l'onglet se voit en entier dans sa rangée, qui défile quand les onglets débordent. */
  async tabInView(name: string): Promise<boolean> {
    return this.tab(name).evaluate(tab => {
      const box = tab.getBoundingClientRect(), row = tab.parentElement!.getBoundingClientRect();
      return box.left >= row.left - 0.5 && box.right <= row.right + 0.5;
    });
  }
  /** Widgets affichés dans le panneau. */
  get shown(): Locator { return this.panel.getByRole("tabpanel"); }
  shownWidget(name: string): Locator { return this.panel.getByRole("tabpanel", { name, exact: true }); }
  /** Le cadre isolé du widget affiché. */
  get frame(): Locator { return this.shown.locator("iframe"); }

  /**
   * Choisit l'onglet `name` et ramène son widget dans le fil dès que la page l'a dessiné, dans la même tâche :
   * les effets de ce dessin attendent encore, comme sur une page lente. Une souris pilotée arrive trop tard pour cela.
   */
  async returnOnceShown(name: string): Promise<void> {
    await this.panel.evaluate((panel, name) => new Promise<void>((resolve, reject) => {
      const observer = new MutationObserver(() => {
        const shown = panel.querySelector('[role="tabpanel"]');
        if (document.getElementById(shown?.getAttribute("aria-labelledby") ?? "")?.textContent !== name) return;
        observer.disconnect();
        const back = [...shown!.querySelectorAll("button")].find(button => button.textContent === "Return to thread");
        if (!back) { reject(new Error(`Widget « ${name} » affiché sans « Return to thread ».`)); return; }
        back.focus();
        back.click();
        resolve();
      });
      observer.observe(panel, { childList: true, subtree: true });
      const tab = [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === name);
      if (tab) tab.click(); else reject(new Error(`Aucun onglet « ${name} ».`));
    }), name);
  }

  /** Choisit l'onglet `name` dès que l'onglet `added` apparaît, dans la même tâche ; `add` le fait apparaître. */
  async chooseOnceAdded(name: string, added: string, add: () => void): Promise<void> {
    const chosen = await this.panel.evaluateHandle((panel, [name, added]) => {
      const tab = (title: string) => [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === title);
      return { done: new Promise<void>(resolve => {
        const observer = new MutationObserver(() => {
          if (!tab(added!)) return;
          observer.disconnect();
          tab(name!)!.click();
          resolve();
        });
        observer.observe(panel, { childList: true, subtree: true });
      }) };
    }, [name, added]);
    add();
    await chosen.evaluate(({ done }) => done);
  }

  /**
   * Choisit l'onglet `name` dès que l'onglet `added` apparaît, l'image suivante de la page étant retenue jusque-là.
   * Le panneau, redessiné seul par une touche sur son bord, montre alors l'onglet avant que le reste de la page suive ;
   * un widget qui annonce sa taille au même moment fait pareil.
   */
  async chooseBeforeNextFrame(name: string, added: string, add: () => void): Promise<void> {
    const chosen = await this.panel.evaluateHandle((panel, [name, added]) => {
      const tab = (title: string) => [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === title);
      const nextFrame = window.requestAnimationFrame, held: FrameRequestCallback[] = [];
      window.requestAnimationFrame = callback => held.push(callback);
      return { done: new Promise<void>(resolve => {
        const timer = setInterval(() => {
          if (!tab(added!)) { panel.querySelector('[role="separator"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); return; }
          clearInterval(timer);
          tab(name!)!.click();
          window.requestAnimationFrame = nextFrame;
          for (const callback of held) nextFrame(callback);
          // Les effets de l'image retenue passent après elle : la page n'est redessinée qu'à la suivante.
          nextFrame(() => nextFrame(() => setTimeout(resolve)));
        }, 5);
      }) };
    }, [name, added]);
    add();
    await chosen.evaluate(({ done }) => done);
  }

  /** Texte affiché dans le cadre du widget `name` du panneau. */
  shownText(name: string, text: string): Locator { return this.shownWidget(name).frameLocator("iframe").getByText(text, { exact: true }); }

  /** Échelle du cadre à l'écran : sa largeur affichée sur sa largeur de mise en page. */
  async scale(): Promise<number> {
    return this.frame.evaluate((frame: HTMLIFrameElement) => frame.getBoundingClientRect().width / frame.offsetWidth);
  }

  /** Largeur réservée à la barre de défilement du panneau : 0 quand le système superpose ses barres. */
  async gutter(): Promise<number> {
    return this.panel.locator(".peek-list").evaluate((list: HTMLElement) => list.offsetWidth - list.clientWidth);
  }

  /** Taille d'un élément du widget dans son propre cadre, en pixels de mise en page. */
  async layoutSize(selector: string): Promise<Size> {
    return this.shown.frameLocator("iframe").locator(selector).evaluate(element => {
      const box = element.getBoundingClientRect();
      return { width: box.width, height: box.height };
    });
  }

  /** Taille d'un élément du widget telle qu'on la voit : sa taille dans le cadre, à l'échelle du cadre. */
  async shownSize(selector: string): Promise<Size> {
    const [scale, size] = [await this.scale(), await this.layoutSize(selector)];
    return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
  }

  /**
   * Vrai quand l'élément se voit en entier : il tient dans le cadre sans le faire défiler, et le cadre, réduit ou non,
   * tient dans le panneau sans être rogné.
   */
  async isWhole(selector: string): Promise<boolean> {
    const inside = await this.shown.frameLocator("iframe").locator(selector).evaluate(element => {
      const box = element.getBoundingClientRect(), root = document.documentElement;
      return box.left >= 0 && box.top >= 0 && box.right <= root.clientWidth + 0.5 && box.bottom <= root.clientHeight + 0.5 && root.scrollWidth <= root.clientWidth;
    });
    const clipped = await this.frame.evaluate((frame: HTMLIFrameElement) => {
      const box = frame.getBoundingClientRect();
      const fits = (outer: DOMRect) => box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5 && box.bottom <= outer.bottom + 0.5 && box.top >= outer.top - 0.5;
      const panel = frame.closest("section")?.getBoundingClientRect(), holder = frame.parentElement?.getBoundingClientRect();
      return !panel || !holder || !fits(panel) || !fits(holder);
    });
    return inside && !clipped;
  }

  /** Tire le bord gauche du panneau de `dx` pixels (négatif : vers la gauche), puis le relâche. */
  async drag(dx: number): Promise<void> {
    const box = await this.handle.boundingBox();
    if (!box) throw new Error("Bord des widgets épinglés invisible.");
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.move(x + dx, y, { steps: 6 });
    await this.page.mouse.up();
  }

  /** Appuie `times` fois sur une touche, le bord ayant le focus. */
  async press(key: string, times: number): Promise<void> {
    await this.handle.focus();
    for (let index = 0; index < times; index++) await this.handle.press(key);
  }
}
