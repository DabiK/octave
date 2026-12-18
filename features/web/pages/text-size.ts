// Taille du texte d'un élément de la page, telle que le navigateur la calcule, en pixels CSS.
import type { Locator } from "playwright";

export function fontSize(element: Locator): Promise<number> {
  return element.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
}
