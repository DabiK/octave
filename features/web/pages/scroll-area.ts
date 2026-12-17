// Zone qui défile autour d'un élément de la page : la plus proche, l'élément lui-même compris. Les zones de la page
// (fil, question en attente, réglages, accueil…) défilent chacune pour soi ; la page elle-même, jamais.
import type { Locator } from "playwright";

export interface ScrollArea {
  /** Position de défilement, hauteur visible et hauteur du contenu, en pixels. */
  top: number;
  height: number;
  content: number;
  /** Vrai quand aucune zone ne défile autour de l'élément : c'est alors la page elle-même. */
  page: boolean;
}

/** Mesure la zone qui fait défiler `element`. */
export function scrollAreaOf(element: Locator): Promise<ScrollArea> {
  return element.evaluate(node => {
    let area: Element | null = node;
    while (area && !/(auto|scroll)/.test(getComputedStyle(area).overflowY)) area = area.parentElement;
    const box = area ?? document.scrollingElement ?? document.documentElement;
    return { top: box.scrollTop, height: box.clientHeight, content: box.scrollHeight, page: !area };
  });
}

/** Vrai quand `element` est dans une zone de la page plus basse que son contenu, donc qu'il faut la faire défiler. */
export async function overflowsItsArea(element: Locator): Promise<boolean> {
  const area = await scrollAreaOf(element);
  return !area.page && area.content > area.height;
}
