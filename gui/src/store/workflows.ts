import { useEffect, useState } from "preact/hooks";
import type { Launcher } from "../protocol/launcher.ts";
import type { Workflows } from "../protocol/workflows.ts";

/** Pas de chevauchement de lectures, arrêt de la surveillance dans un onglet masqué. */
export function useWorkflows(launcher: Launcher | undefined, open: boolean, turn: boolean) {
  const [data, setData] = useState<Workflows>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!launcher) return;
    let disposed = false, busy = false, timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      clearTimeout(timer);
      if (busy || document.hidden || disposed) return;
      busy = true;
      let active = false;
      try {
        const value = await launcher.workflows();
        active = value.runs.some(run => run.status === "running");
        if (!disposed) { setData(value); setError(false); }
      } catch { if (!disposed) setError(true); }
      finally {
        busy = false;
        if (!disposed) timer = setTimeout(refresh, open ? (active ? 500 : 1000) : active || turn ? 2000 : 12000);
      }
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [launcher, open, turn]);
  return { data, error };
}
