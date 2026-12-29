// Page object d'une vue assemblée par l'agent (ui.view) : ses composants, lus et cliqués dans le cadre isolé de son widget.
import type { FrameLocator, Locator } from "playwright";
import { expect } from "playwright/test";

export class AssembledView {
  readonly frame: FrameLocator;
  /** `widget` : le widget qui porte la vue, dans le fil ou épinglé. */
  constructor(widget: Locator) { this.frame = widget.frameLocator("iframe"); }

  /** Attend que le cadre reçoive la souris : juste après son apparition, Chromium l'envoie encore à la page et le clic se perd. */
  async ready(): Promise<this> {
    const view = this.frame.locator(".o-view");
    await expect(async () => {
      await view.hover();
      expect(await view.evaluate(element => element.matches(":hover"))).toBe(true);
    }).toPass({ intervals: [50], timeout: 10_000 });
    return this;
  }

  get title(): Locator { return this.frame.getByRole("heading", { level: 2 }); }
  /** Carte désignée par son nom. */
  card(name: string): Locator { return this.frame.locator(".o-item-card").filter({ has: this.frame.getByText(name, { exact: true }) }); }
  /** Noms des barres dessinées dans une carte. */
  barsIn(card: string): Locator { return this.card(card).locator(".o-bars-text"); }
  choiceIn(card: string, name: string): Locator { return this.card(card).getByRole("button", { name, exact: true }); }
  tab(name: string): Locator { return this.frame.getByRole("button", { name, exact: true }); }
  get points(): Locator { return this.frame.locator(".o-dots").getByRole("img"); }
  point(label: string): Locator { return this.frame.locator(".o-dots").getByRole("img", { name: label, exact: true }); }

  /** Noms lus à voix haute des points, dans l'ordre, espaces insécables ramenées à des espaces. */
  async pointLabels(): Promise<string[]> {
    return this.points.evaluateAll(points => points.map(point => point.getAttribute("aria-label")!.replace(/\s/g, " ")));
  }

  get count(): Locator { return this.frame.locator(".o-count"); }
  get openItem(): Locator { return this.frame.locator('.o-item-head[aria-expanded="true"] .o-item-name'); }
  item(name: string): Locator { return this.frame.locator(".o-item-head").filter({ has: this.frame.getByText(name, { exact: true }) }); }
  /** Double-clique une réponse, et vérifie que celle de l'élément suivant est bien arrivée sous la souris : sinon l'essai ne prouverait rien. */
  async doubleAnswer(name: string): Promise<void> {
    const before = (await this.choice(name).boundingBox())!, middle = before.y + before.height / 2;
    await this.choice(name).dblclick();
    const after = (await this.choice(name).boundingBox())!;
    expect(after.y, "la réponse suivante commence au-dessus de la souris").toBeLessThan(middle);
    expect(after.y + after.height, "et finit en dessous").toBeGreaterThan(middle);
  }
  /** Repère de pliage dessiné au bout de chaque ligne : « ouvert », « fermé », ou « aucun ». */
  async foldMarks(): Promise<string[]> {
    return this.frame.locator(".o-item-head").evaluateAll(heads => heads.map(head => {
      const mark = getComputedStyle(head, "::after");
      return mark.content === "none" ? "aucun" : new DOMMatrix(mark.transform).b > 0 ? "ouvert" : "fermé";
    }));
  }
  choice(name: string): Locator { return this.frame.locator(".o-item .o-body").getByRole("button", { name, exact: true }); }
  /** Bloc de la carte, désigné par le début de son nom : le fichier. */
  block(name: string): Locator { return this.frame.locator(".o-map").getByRole("button", { name: new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ",") }); }

  /** Couleur du contour d'un bloc, et celle d'une variable du thème, écrites de la même façon. */
  async blockRing(name: string): Promise<string> { return this.block(name).evaluate(block => /^rgba?\([^)]*\)/.exec(getComputedStyle(block).boxShadow)?.[0] ?? "aucun"); }
  async themeColor(variable: string): Promise<string> {
    return this.frame.locator(".o-view").evaluate((view, name) => { const probe = view.ownerDocument.createElement("i"); probe.style.color = `var(${name})`; view.ownerDocument.body.append(probe); const { color } = getComputedStyle(probe); probe.remove(); return color; }, variable);
  }

  /** Animation du repère « en cours » d'un bloc, `none` quand il est immobile. */
  async blockMotion(name: string): Promise<string> { return this.block(name).evaluate(block => getComputedStyle(block, "::before").animationName); }

  /** Vrai quand les colonnes de la vue commencent à la même hauteur. */
  async columnsAligned(): Promise<boolean> {
    return this.frame.locator(".o-columns").evaluate(columns => new Set([...columns.children].map(column => Math.round(column.getBoundingClientRect().top))).size === 1);
  }
}
