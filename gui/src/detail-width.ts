// Largeur du détail de la vue Variables : réglée à la souris ou au clavier, gardée dans ce navigateur.
// La poignée est sur le bord gauche du détail : tirée vers la gauche, elle l'élargit.

export const DETAIL_WIDTH = { min: 280, default: 420, max: 2400 } as const;
/** Place laissée à la liste des variables. La feuille de style applique la même borne. */
const LIST_MIN = 320;
const STEP = 24;
const KEY = "octave:variables-detail-width";
const PROPERTY = "--variables-detail-width";

interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
interface Root { style: { setProperty(name: string, value: string): void; removeProperty(name: string): void } }

/** Largeur entière entre les bornes, réduite si la zone (`container`, liste et détail) ne laisse pas sa place à la liste, jamais sous le minimum. */
export function clampDetailWidth(width: number, container = Infinity): number {
  const max = Math.max(DETAIL_WIDTH.min, Math.min(DETAIL_WIDTH.max, container - LIST_MIN));
  return Math.round(Math.min(max, Math.max(DETAIL_WIDTH.min, width)));
}

/** Largeur gardée, ou `undefined` sans choix lisible : la feuille de style garde alors la largeur d'origine. */
export function readDetailWidth(storage: Storage | undefined): number | undefined {
  try {
    const value = storage?.getItem(KEY)?.trim();
    const width = value ? Number(value) : NaN;
    return Number.isFinite(width) ? clampDetailWidth(width) : undefined;
  } catch { return undefined; }
}

/** Largeur après une touche sur la poignée ; `undefined` pour une touche qui ne la règle pas. Les flèches déplacent la poignée. */
export function detailKey(key: string, width: number): number | undefined {
  switch (key) {
    case "ArrowLeft": return width + STEP;
    case "ArrowRight": return width - STEP;
    case "Home": return DETAIL_WIDTH.min;
    case "End": return DETAIL_WIDTH.max;
    default: return undefined;
  }
}

/**
 * Pose `--variables-detail-width` sur la racine du document, seulement quand une largeur a été choisie.
 * Les méthodes reçoivent la largeur de la zone qui porte la liste et le détail : la préférence gardée n'est bornée que par 280 et 2400,
 * une zone étroite la réduit à l'affichage sans l'oublier.
 */
export function createDetailWidth(root: Root, storage: Storage | undefined) {
  let preference = readDetailWidth(storage);
  let drag: { x: number; width: number; container: number; moved: boolean } | undefined;
  const listeners = new Set<() => void>();
  const show = () => {
    if (preference === undefined) root.style.removeProperty(PROPERTY);
    else root.style.setProperty(PROPERTY, `${preference}px`);
    for (const listener of listeners) listener();
  };
  const save = () => { try { storage?.setItem(KEY, String(preference)); } catch { /* Sans stockage, le choix vaut pour cette page. */ } };
  /** Largeur affichée, au calcul de la feuille de style : le choix, ou 420 px et au plus 40 % de la zone, jamais sous 280 px ; la liste garde sa place si la zone le permet. */
  const get = (container: number) => Math.round(Math.min(preference ?? Math.max(DETAIL_WIDTH.min, Math.min(DETAIL_WIDTH.default, container * 0.4)),
    Math.max(DETAIL_WIDTH.min, container - LIST_MIN)));
  show();
  return {
    get,
    /** Largeur la plus grande que la zone actuelle permet. */
    max: (container: number) => clampDetailWidth(Infinity, container),
    /** Début d'un glissement de la poignée, à l'abscisse du pointeur. */
    begin(x: number, container: number) { drag = { x, width: get(container), container, moved: false }; },
    /** Pendant le glissement : le détail suit le pointeur, rien n'est enregistré. */
    move(x: number) {
      // Tant que le pointeur n'a pas bougé horizontalement, la largeur d'origine reste celle de la feuille de style.
      if (!drag || (x === drag.x && !drag.moved)) return;
      drag.moved = true;
      preference = clampDetailWidth(drag.width - (x - drag.x), drag.container);
      show();
    },
    /** Relâchement : la largeur n'est gardée que si la poignée a bougé. */
    end() {
      const moved = drag?.moved;
      drag = undefined;
      if (moved) save();
    },
    /** Touche : la largeur est réglée et gardée. */
    set(next: number, container: number) { preference = clampDetailWidth(next, container); show(); save(); },
    /** Retour à la largeur d'origine, choix effacé. */
    reset() {
      preference = undefined;
      show();
      try { storage?.removeItem(KEY); } catch { /* Rien à effacer. */ }
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type DetailWidthControl = ReturnType<typeof createDetailWidth>;
