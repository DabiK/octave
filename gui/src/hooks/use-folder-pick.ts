import { useEffect, useRef, useState } from "preact/hooks";

/** La fenêtre de choix du système. Quand elle ne s'ouvre pas, comme sur un serveur sans écran, `onFail` : la personne tape le chemin. */
export function useFolderPick(pick: (signal: AbortSignal) => Promise<string | undefined>, onPick: (folder: string) => void, onFail: () => void) {
  const [open, setOpen] = useState(false), [error, setError] = useState<string>();
  const picking = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => picking.current?.abort(), []);
  return {
    open, error, cancel: () => picking.current?.abort(),
    async choose(): Promise<void> {
      const controller = picking.current = new AbortController();
      setError(undefined); setOpen(true);
      try { const chosen = await pick(controller.signal); if (chosen) onPick(chosen); }
      catch (cause) { if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : "Folder picker unavailable. Enter the path."); onFail(); } }
      finally { if (picking.current === controller) { picking.current = undefined; setOpen(false); } }
    },
  };
}
