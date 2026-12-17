// Page object d'une réponse mise en forme (complète ou en cours d'écriture) : titres, listes, emphase, code,
// tableau, citation et liens, lus par leurs rôles accessibles ; les balises ne servent qu'à défaut de rôle.
import type { Locator } from "playwright";

export class MarkdownView {
  readonly root: Locator;

  constructor(root: Locator) { this.root = root; }

  heading(name: string): Locator { return this.root.getByRole("heading", { name, exact: true }); }
  strong(text: string): Locator { return this.root.getByRole("strong").filter({ hasText: exactly(text) }); }
  emphasis(text: string): Locator { return this.root.getByRole("emphasis").filter({ hasText: exactly(text) }); }
  /** Gras et italique à la fois : un italique dans un gras. */
  strongEmphasis(text: string): Locator { return this.root.getByRole("strong").getByRole("emphasis").filter({ hasText: exactly(text) }); }
  /** Tout gras ou italique de la réponse. */
  get anyEmphasis(): Locator { return this.root.locator("strong, em"); }
  /** Code dans une phrase (hors bloc de code). */
  inlineCode(text: string): Locator { return this.root.locator(":not(pre) > code").filter({ hasText: exactly(text) }); }

  /** Premier bloc de chaque élément d'une liste, sans ses sous-listes. */
  private items(list: Locator): Locator { return list.locator(":scope > li > :first-child"); }
  /** Éléments de la première liste à puces de premier niveau. */
  get bulletItems(): Locator { return this.items(this.root.locator(":scope > ul").first()); }
  /** Éléments de la liste imbriquée sous l'élément `parent`. */
  nestedItems(parent: string): Locator {
    const item = this.root.locator("li").filter({ has: this.root.page().locator(":scope > :first-child", { hasText: exactly(parent) }) });
    return this.items(item.locator(":scope > ul, :scope > ol"));
  }
  /** Première liste numérotée de premier niveau. */
  get orderedList(): Locator { return this.root.locator(":scope > ol").first(); }
  get orderedItems(): Locator { return this.items(this.orderedList); }

  get quote(): Locator { return this.root.getByRole("blockquote"); }

  get table(): Locator { return this.root.getByRole("table"); }
  get tableRows(): Locator { return this.table.getByRole("row"); }
  columnHeader(name: string): Locator { return this.table.getByRole("columnheader", { name, exact: true }); }

  /** Bloc de code et son étiquette de langage, texte simple dans le bloc : aucun rôle, d'où la classe `md-lang`. */
  codeBlock(lang: string): Locator {
    return this.root.locator("pre").filter({ has: this.root.page().locator(".md-lang", { hasText: exactly(lang) }) });
  }
  codeBlockText(lang: string): Locator { return this.codeBlock(lang).locator("code"); }
  /** Fragment coloré d'un bloc de code dont le texte est exactement `text`. */
  codeToken(lang: string, text: string): Locator { return this.codeBlockText(lang).locator("span").filter({ hasText: exactly(text) }); }
  /** Code du premier bloc écrit sans langage. */
  get plainCodeBlock(): Locator {
    return this.root.locator("pre").filter({ hasNot: this.root.page().locator(".md-lang") }).first().locator("code");
  }

  get links(): Locator { return this.root.getByRole("link"); }
  link(name: string): Locator { return this.root.getByRole("link", { name, exact: true }); }

  /** Éléments de page qu'un HTML interprété aurait créés. */
  get htmlElements(): Locator { return this.root.locator("b, img, script, iframe"); }
}

export function exactly(text: string): RegExp {
  return new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
}
