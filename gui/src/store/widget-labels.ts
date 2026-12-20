// Noms des onglets des widgets épinglés : le titre de chaque widget, rendu unique. Ligne d'un tour lancé par des widgets.
import { plural } from "../lib/format.ts";
import type { WidgetInfo } from "./state.ts";

/** Ligne du fil d'un tour lancé par des widgets : leurs titres et le nombre de leurs événements, jamais leur contenu. */
export function wakeLine(widgets: { title: string; events: number }[]): string {
  const parts = widgets.map(({ title, events }) => `“${title}” (${plural(events, "event")})`);
  const names = parts.length > 1 ? `widgets ${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : `widget ${parts[0] ?? ""}`;
  return `Turn started by ${names}, without a message from you`;
}

/**
 * Le titre de chaque widget, numéroté à partir du deuxième quand plusieurs se ressemblent : « Widget », « Widget (2) ».
 * Un numéro déjà pris, par exemple par un widget titré « Widget (2) », passe au suivant : deux onglets n'ont jamais le même nom.
 */
export function widgetLabels(widgets: Pick<WidgetInfo, "title">[]): string[] {
  const used = new Set<string>(), counts = new Map<string, number>();
  return widgets.map(({ title }) => {
    let count = counts.get(title) ?? 0, label: string;
    do {
      count++;
      label = count === 1 ? title : `${title} (${count})`;
    } while (used.has(label));
    counts.set(title, count);
    used.add(label);
    return label;
  });
}
