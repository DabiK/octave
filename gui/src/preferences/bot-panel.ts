// Panneau d'un bot : fermé, ou la dernière vue montrée. Gardé dans ce navigateur, pour tous les bots.
import { BOT_VIEWS } from "../app/route.ts";
import type { BotView } from "../app/route.ts";

const KEY = "octave:bot-panel";
/** Largeur de fenêtre à partir de laquelle la conversation et le panneau tiennent côte à côte, avec la barre des sessions. */
const ROOM = 1080;

interface Storage { getItem(key: string): string | null; setItem(key: string, value: string): void }

export function createBotPanel(storage: Storage | undefined, viewport: () => number) {
  let view: BotView = "memory", open = true;
  try {
    const [name, state] = (storage?.getItem(KEY) ?? "").split(" ");
    view = BOT_VIEWS.find(item => item === name) ?? view;
    open = state !== "closed";
  } catch { /* Stockage refusé : le choix vaut pour cette page. */ }
  return {
    /** Vue à ouvrir avec la conversation. Rien dans une fenêtre étroite, où le panneau la cacherait. */
    get(): BotView | undefined { return open && viewport() >= ROOM ? view : undefined; },
    /** Dernière vue montrée, pour rouvrir le panneau là où il était. */
    last(): BotView { return view; },
    set(next: BotView | undefined): void {
      open = next !== undefined;
      view = next ?? view;
      try { storage?.setItem(KEY, open ? view : `${view} closed`); } catch { /* Même repli. */ }
    },
  };
}
export type BotPanelControl = ReturnType<typeof createBotPanel>;
