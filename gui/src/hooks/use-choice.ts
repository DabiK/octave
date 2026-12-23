import { useRef, useState } from "preact/hooks";

/**
 * Choix écrits un par un, dans l'ordre : le dernier l'emporte. La page montre `wanted` avant la réponse du moteur, car au clavier
 * chaque flèche est un choix. Envoyés ensemble, un premier choix long à vérifier s'enregistrerait après le second.
 */
export function useChoice<T extends object>(write: (change: T) => Promise<unknown>): { wanted: Partial<T>; saving: boolean; choose(change: T): Promise<void> } {
  const [wanted, setWanted] = useState<Partial<T>>({});
  const [saving, setSaving] = useState(false);
  const next = useRef<T | undefined>(undefined), writing = useRef(false);
  const choose = async (change: T) => {
    setWanted(now => ({ ...now, ...change }));
    next.current = { ...next.current, ...change };
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      while (next.current) {
        const current: T = next.current;
        next.current = undefined;
        await write(current);
      }
    } finally {
      writing.current = false;
      setSaving(false);
      // Le store prévient la page une fois par image : rendu avant elle, l'accusé ferait revenir l'ancien réglage un instant.
      requestAnimationFrame(() => { if (!writing.current) setWanted({}); });
    }
  };
  return { wanted, saving, choose };
}
