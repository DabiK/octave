import { useEffect, useState } from "preact/hooks";
import type { Project } from "../protocol/launcher.ts";

export interface FileDraft { text: string; version: string; crlf: boolean }

/** Le composant est identifié par son chemin. Une réponse tardive ne remplace jamais la suivante. */
export function useProjectData<T>(read: () => Promise<T>, revision: number) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let closed = false;
    read().then(data => { if (!closed) setResult({ data }); },
      error => { if (!closed) setResult({ error: error.message }); });
    return () => { closed = true; };
  }, [revision]);
  return result;
}

export function useProject(project: Project, turn: boolean) {
  const [revision, update] = useState(0);
  const refresh = () => update(n => n + 1);
  const git = useProjectData(() => project.changes(), revision);
  useEffect(() => {
    if (!turn) return;
    // Relire les répertoires ouverts à la fin du tour. Pendant le tour, la lecture reste à la demande.
    return refresh;
  }, [turn]);
  return { revision, refresh, git };
}
