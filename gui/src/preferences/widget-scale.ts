// Taille des widgets épinglés : le cadre est mis en page à la largeur que réclame son contenu, puis affiché à une échelle,
// sans être remis en page. L'échelle se règle au bord gauche du panneau, à la souris ou au clavier, et reste dans ce navigateur.

/** Largeur de mise en page du cadre : celle du panneau d'origine (520 pixels moins ses marges), et au plus 1200 pixels. */
export const WIDGET_LAYOUT = { base: 464, max: 1200 } as const;
/** Échelle la plus petite, et le pas des flèches du clavier. */
export const WIDGET_SCALE = { min: 0.25, step: 0.05 } as const;
/** Le cadre affiché ne descend pas sous cette largeur : en dessous, ni le contenu ni l'en-tête ne se lisent. */
const SHOWN_MIN = 200;
const KEY = "octave:pinned-widgets-scale";

interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

/**
 * Largeur de mise en page d'un widget, d'après celle que réclame son contenu (`natural`, mesurée par le cadre) :
 * un contenu fluide prend la largeur d'origine, un bloc plus large la sienne, jusqu'au plafond.
 */
export function widgetLayoutWidth(natural: number | undefined): number {
  const width = natural !== undefined && Number.isFinite(natural) ? Math.ceil(natural) : 0;
  return Math.min(WIDGET_LAYOUT.max, Math.max(WIDGET_LAYOUT.base, width));
}

/** Échelle la plus petite pour cette mise en page : au moins 200 pixels affichés et 25 %. */
export function minWidgetScale(layout: number): number {
  return Math.min(1, Math.max(WIDGET_SCALE.min, SHOWN_MIN / layout));
}

/** Échelle bornée à cette mise en page, arrondie au centième ; le minimum est arrondi au-dessus, pour ne jamais passer sous lui. */
export function clampWidgetScale(scale: number, layout: number): number {
  const rounded = Math.round((Number.isFinite(scale) ? scale : 1) * 100) / 100;
  return Math.min(1, Math.max(Math.ceil(minWidgetScale(layout) * 100) / 100, rounded));
}

/**
 * Bornes et valeur du bord, en pour cent, d'après l'échelle affichée. Une fenêtre trop étroite peut réduire le widget
 * sous le minimum que le bord permet d'atteindre : la borne basse suit alors la valeur affichée.
 */
export function widgetScaleRange(shown: number, layout: number): { min: number; now: number } {
  const now = Math.round(shown * 100);
  return { min: Math.min(now, Math.round(clampWidgetScale(0, layout) * 100)), now };
}

/** Échelle gardée, ou `undefined` sans choix lisible : le widget est alors à sa taille, s'il tient. */
export function readWidgetScale(storage: Storage | undefined): number | undefined {
  try {
    const value = storage?.getItem(KEY)?.trim();
    const scale = value ? Number(value) : NaN;
    return Number.isFinite(scale) && scale > 0 ? Math.min(1, Math.max(WIDGET_SCALE.min, scale)) : undefined;
  } catch { return undefined; }
}

/**
 * Échelle après une touche sur le bord, depuis l'échelle affichée ; `undefined` pour une touche qui ne la règle pas.
 * Le bord est à gauche du panneau : la flèche gauche l'écarte et agrandit le widget, la flèche droite le réduit.
 */
export function widgetScaleKey(key: string, shown: number, layout: number): number | undefined {
  switch (key) {
    case "ArrowLeft": case "ArrowUp": return clampWidgetScale(shown + WIDGET_SCALE.step, layout);
    case "ArrowRight": case "ArrowDown": return clampWidgetScale(shown - WIDGET_SCALE.step, layout);
    case "Home": return clampWidgetScale(0, layout);
    case "End": return 1;
    default: return undefined;
  }
}

/**
 * Échelle choisie pour les widgets épinglés. Le glissement part de la largeur affichée du cadre : le bord suit le pointeur,
 * et la hauteur suit la largeur. Rien n'est gardé tant que le pointeur n'a pas bougé.
 */
export function createWidgetScale(storage: Storage | undefined) {
  let preference = readWidgetScale(storage);
  let drag: { x: number; shown: number; layout: number; moved: boolean; from: number | undefined } | undefined;
  /** Agrandir jusqu'à l'échelle déjà voulue garde ce choix : seule la place manquait. */
  const keeps = (next: number, wanted: number | undefined, layout: number) => next <= clampWidgetScale(wanted ?? 1, layout);
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const save = () => { try { storage?.setItem(KEY, String(preference)); } catch { /* Sans stockage, le choix vaut pour cette page. */ } };
  return {
    /** Échelle voulue pour cette mise en page : le choix gardé, ou 1. Le panneau la réduit encore si la place manque. */
    get: (layout: number) => clampWidgetScale(preference ?? 1, layout),
    /** Début d'un glissement : abscisse du pointeur, largeur affichée du cadre et sa largeur de mise en page. */
    begin(x: number, shown: number, layout: number) { drag = { x, shown, layout, moved: false, from: preference }; },
    move(x: number) {
      if (!drag || (x === drag.x && !drag.moved)) return;
      drag.moved = true;
      const next = clampWidgetScale((drag.shown - (x - drag.x)) / drag.layout, drag.layout);
      // Le bord ramené à gauche de son départ, ou à son départ, n'a pas réduit le widget.
      preference = x <= drag.x && keeps(next, drag.from, drag.layout) ? drag.from : next;
      notify();
    },
    end() {
      const changed = drag?.moved && preference !== drag.from;
      drag = undefined;
      if (changed) save();
    },
    /**
     * Touche : l'échelle est réglée et gardée. `shown` est l'échelle affichée, plus petite que celle voulue quand la place manque :
     * agrandir jusqu'à celle voulue ne changerait rien à l'écran, et le choix gardé ne baisse pas pour autant.
     */
    set(scale: number, layout: number, shown = scale) {
      const next = clampWidgetScale(scale, layout);
      if (next > shown && keeps(next, preference, layout)) return;
      preference = next;
      notify();
      save();
    },
    /** Retour à la taille d'origine, choix effacé. */
    reset() {
      preference = undefined;
      notify();
      try { storage?.removeItem(KEY); } catch { /* Rien à effacer. */ }
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type WidgetScaleControl = ReturnType<typeof createWidgetScale>;
