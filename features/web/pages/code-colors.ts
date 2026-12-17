// Couleurs du code telles qu'on les voit : couleur d'un fragment, fond réellement peint derrière lui, et contraste
// entre les deux (formule WCAG). La coloration se vérifie à l'œil, pas par les classes qui la produisent.
import type { Locator } from "playwright";
import { expect } from "playwright/test";
import { luminance } from "./settings-appearance.ts";

export interface ShownColor {
  /** Couleur du texte, `rgb(…)`. */
  color: string;
  /** Premier fond opaque derrière le texte, en remontant les ancêtres. */
  background: string;
}

/** Couleur et fond affichés d'un élément. */
export async function shownColor(element: Locator): Promise<ShownColor> {
  return element.evaluate(node => {
    let background = "rgb(255, 255, 255)";
    for (let current: Element | null = node; current; current = current.parentElement) {
      const paint = getComputedStyle(current).backgroundColor;
      if (paint !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(paint)) { background = paint; break; }
    }
    return { color: getComputedStyle(node).color, background };
  });
}

/** Couleurs distinctes du texte d'un bloc, sur tous ses fragments. */
export async function textColors(block: Locator): Promise<string[]> {
  return block.evaluate(node => [...new Set([node, ...node.querySelectorAll("*")].map(element => getComputedStyle(element).color))]);
}

/** Rapport de contraste entre deux couleurs, de 1 à 21 ; 4,5 est le minimum WCAG AA pour du texte. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Chaque fragment existe, s'affiche dans une couleur à lui, autre que celle du texte ordinaire du bloc,
 * et reste lisible sur le fond peint derrière lui.
 */
export async function expectColoredTokens(block: Locator, tokens: Locator[]): Promise<void> {
  for (const token of tokens) await expect(token).toHaveCount(1);
  const base = await shownColor(block);
  const shown = await Promise.all(tokens.map(shownColor));
  expect(new Set(shown.map(token => token.color)).size, "une couleur par fragment").toBe(tokens.length);
  for (const token of shown) {
    expect(token.color, "le fragment ressort du texte ordinaire").not.toBe(base.color);
    expect(contrast(token.color, token.background), `contraste de ${token.color} sur ${token.background}`).toBeGreaterThanOrEqual(4.5);
  }
}
