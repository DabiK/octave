// Notifications du système pour les bots. La liste de l'activité garde tout : ici, seulement ce que le service laisse passer.
import type { FreshNotification } from "../protocol/bots.ts";

export type Permission = "granted" | "default" | "denied" | "absent";
export const permission = (): Permission => typeof Notification === "undefined" ? "absent" : Notification.permission;
export async function askPermission(): Promise<Permission> {
  try { return typeof Notification === "undefined" ? "absent" : await Notification.requestPermission(); } catch { return "denied"; }
}

/** `tag` : deux fenêtres ouvertes ne l'affichent qu'une fois. Une fenêtre qu'on regarde montre déjà le non-lu. */
export function showFresh(items: readonly FreshNotification[], open: (item: FreshNotification) => void): void {
  if (permission() !== "granted" || document.hasFocus()) return;
  for (const item of items) {
    if (!item.desktop) continue;
    try {
      const shown = new Notification(item.title, { body: item.text, tag: item.id });
      shown.onclick = () => { window.focus(); shown.close(); open(item); };
    } catch { return; /* Certains navigateurs n'acceptent les notifications que d'un service worker. */ }
  }
}
