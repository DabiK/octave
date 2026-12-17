// Apparence de la page : choisie dans les réglages, gardée dans ce navigateur. « Système » suit le réglage du système.

export type Theme = "system" | "dark" | "light";
export const THEMES: readonly Theme[] = ["system", "dark", "light"];
export const THEME_LABEL: Record<Theme, string> = { system: "Système", dark: "Sombre", light: "Clair" };
const KEY = "octave:theme";

interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void }
interface Media { matches: boolean; addEventListener(type: "change", listener: () => void): void; removeEventListener(type: "change", listener: () => void): void }
interface Root { dataset: Record<string, string | undefined>; style: { colorScheme: string } }

export function readTheme(storage: Storage | undefined): Theme {
  try { const value = storage?.getItem(KEY); return THEMES.includes(value as Theme) ? value as Theme : "system"; } catch { return "system"; }
}
/** Préférence du système, si le navigateur sait la suivre. Sans elle, la page reste sombre en « Système ». */
export function systemMedia(scope: { matchMedia?: unknown }): Media | undefined {
  try {
    if (typeof scope.matchMedia !== "function") return undefined;
    const media = (scope.matchMedia as (query: string) => Partial<Media>)("(prefers-color-scheme: light)");
    return typeof media?.addEventListener === "function" ? media as Media : undefined;
  } catch { return undefined; }
}
export const resolveTheme = (theme: Theme, prefersLight: boolean): "dark" | "light" => theme === "system" ? (prefersLight ? "light" : "dark") : theme;

/** Applique l'apparence sur la racine du document et suit le système tant que « Système » est choisi. */
export function createTheme(root: Root, storage: Storage | undefined, media: Media | undefined) {
  let theme = readTheme(storage);
  const listeners = new Set<(theme: Theme) => void>();
  const apply = () => {
    const resolved = resolveTheme(theme, media?.matches ?? false);
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
  };
  media?.addEventListener("change", apply);
  apply();
  return {
    get: () => theme,
    set(next: Theme) {
      theme = next;
      try { storage?.setItem(KEY, next); } catch { /* Sans stockage, le choix vaut pour cette page. */ }
      apply();
      for (const listener of listeners) listener(next);
    },
    subscribe(listener: (theme: Theme) => void) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
export type ThemeControl = ReturnType<typeof createTheme>;
