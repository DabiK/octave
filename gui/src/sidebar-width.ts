// Largeur de la barre latérale : réglée à la souris ou au clavier, gardée dans ce navigateur.

export const SIDEBAR_WIDTH = { min: 200, default: 264, max: 480 } as const;
/** Place laissée au fil : la barre ne s'élargit pas au-delà dans une fenêtre étroite. La feuille de style applique la même borne. */
const MAIN_MIN = 480;
const STEP = 16;
const KEY = "octave:sidebar-width";

interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
interface Root { style: { setProperty(name: string, value: string): void } }

/** Largeur entière entre les bornes, réduite si la fenêtre ne laisse pas sa place au fil, jamais sous le minimum. */
export function clampSidebarWidth(width: number, viewport = Infinity): number {
  const max = Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, viewport - MAIN_MIN));
  return Math.round(Math.min(max, Math.max(SIDEBAR_WIDTH.min, width)));
}

export function readSidebarWidth(storage: Storage | undefined): number {
  try {
    const value = storage?.getItem(KEY)?.trim();
    const width = value ? Number(value) : NaN;
    return Number.isFinite(width) ? clampSidebarWidth(width) : SIDEBAR_WIDTH.default;
  } catch { return SIDEBAR_WIDTH.default; }
}

/** Largeur après une touche sur la poignée ; `undefined` pour une touche qui ne la règle pas. */
export function sidebarKey(key: string, width: number): number | undefined {
  switch (key) {
    case "ArrowLeft": return width - STEP;
    case "ArrowRight": return width + STEP;
    case "Home": return SIDEBAR_WIDTH.min;
    case "End": return SIDEBAR_WIDTH.max;
    default: return undefined;
  }
}

/**
 * Pose `--sidebar-width` sur la racine du document. `viewport` donne la largeur de la fenêtre.
 * La préférence gardée n'est bornée que par 200 et 480 : une fenêtre étroite la réduit à l'affichage, sans l'oublier.
 */
export function createSidebarWidth(root: Root, storage: Storage | undefined, viewport: () => number) {
  let preference = readSidebarWidth(storage);
  let drag: { x: number; width: number; moved: boolean } | undefined;
  const listeners = new Set<(width: number) => void>();
  const get = () => clampSidebarWidth(preference, viewport());
  const notify = () => { for (const listener of listeners) listener(get()); };
  const apply = (next: number) => {
    preference = clampSidebarWidth(next, viewport());
    root.style.setProperty("--sidebar-width", `${preference}px`);
    notify();
  };
  const save = () => { try { storage?.setItem(KEY, String(preference)); } catch { /* Sans stockage, le choix vaut pour cette page. */ } };
  root.style.setProperty("--sidebar-width", `${preference}px`);
  return {
    /** Largeur affichée : la préférence, réduite si la fenêtre ne laisse pas sa place au fil. */
    get,
    /** Largeur la plus grande que la fenêtre actuelle permet. */
    max: () => clampSidebarWidth(Infinity, viewport()),
    /** Début d'un glissement de la poignée, à l'abscisse du pointeur. */
    begin(x: number) { drag = { x, width: get(), moved: false }; },
    /** Pendant le glissement : la barre suit le pointeur, rien n'est enregistré. */
    move(x: number) {
      if (!drag) return;
      if (x !== drag.x) drag.moved = true;
      apply(drag.width + x - drag.x);
    },
    /** Relâchement : la largeur n'est gardée que si la poignée a bougé. */
    end() {
      const moved = drag?.moved;
      drag = undefined;
      if (moved) save();
    },
    /** Touche : la largeur est réglée et gardée. */
    set(next: number) { apply(next); save(); },
    /** Retour à la largeur d'origine, choix effacé. */
    reset() {
      apply(SIDEBAR_WIDTH.default);
      try { storage?.removeItem(KEY); } catch { /* Rien à effacer. */ }
    },
    /** La fenêtre a changé de taille : la largeur affichée et sa borne suivent, la préférence reste. */
    refit: notify,
    subscribe(listener: (width: number) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type SidebarWidthControl = ReturnType<typeof createSidebarWidth>;
