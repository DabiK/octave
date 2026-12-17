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

/** Pose `--sidebar-width` sur la racine du document. `viewport` donne la largeur de la fenêtre au moment du réglage. */
export function createSidebarWidth(root: Root, storage: Storage | undefined, viewport: () => number) {
  let width = clampSidebarWidth(readSidebarWidth(storage), viewport());
  const listeners = new Set<(width: number) => void>();
  const apply = (next: number) => {
    width = clampSidebarWidth(next, viewport());
    root.style.setProperty("--sidebar-width", `${width}px`);
    for (const listener of listeners) listener(width);
  };
  root.style.setProperty("--sidebar-width", `${width}px`);
  return {
    get: () => width,
    /** Pendant le glissement : la barre suit le pointeur, rien n'est enregistré. */
    preview: apply,
    /** Fin du glissement ou touche : la largeur est gardée pour la prochaine ouverture. */
    set(next: number) {
      apply(next);
      try { storage?.setItem(KEY, String(width)); } catch { /* Sans stockage, le choix vaut pour cette page. */ }
    },
    /** Retour à la largeur d'origine, choix effacé. */
    reset() {
      apply(SIDEBAR_WIDTH.default);
      try { storage?.removeItem(KEY); } catch { /* Rien à effacer. */ }
    },
    subscribe(listener: (width: number) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type SidebarWidthControl = ReturnType<typeof createSidebarWidth>;
