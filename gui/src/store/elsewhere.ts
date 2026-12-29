import { useEffect, useRef } from "preact/hooks";
import type { Launcher } from "../protocol/launcher.ts";

/**
 * Relit l'accueil quand une autre fenêtre ou un terminal a ouvert, fermé, renommé ou rangé une session. `known` : la marque de la
 * dernière lecture. Chaque marque ne demande qu'une lecture, même si elle échoue. Un onglet masqué ne demande rien, et rattrape à son retour.
 */
export function useElsewhere(launcher: Launcher | undefined, known: string | undefined, changed: () => void): void {
  const latest = useRef({ known, changed });
  latest.current = { known, changed };
  useEffect(() => {
    if (!launcher) return;
    let disposed = false, busy = false, asked: string | undefined, timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      clearTimeout(timer);
      if (busy || document.hidden || disposed) return;
      busy = true;
      let wait = 2000;
      try {
        const mark = await launcher.changes(), { known, changed } = latest.current;
        if (!disposed && known !== undefined && mark !== known && mark !== asked) { asked = mark; changed(); }
      } catch { wait = 12000; }
      finally {
        busy = false;
        if (!disposed) timer = setTimeout(look, wait);
      }
    };
    void look();
    document.addEventListener("visibilitychange", look);
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener("visibilitychange", look); };
  }, [launcher]);
}
