import { useEffect, useState } from "preact/hooks";
import { Check, Copy, Warning } from "./icons.tsx";

type CopyState = "idle" | "done" | "failed";

/**
 * Bouton qui copie `text` dans le presse-papiers. Un court instant, son icône devient une coche ou un avertissement,
 * et son nom « Copié » ou « Copie impossible », annoncé aussi aux lecteurs d'écran.
 */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<CopyState>("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async () => {
    // Sans presse-papiers (contexte non sécurisé, droit refusé), l'écriture échoue et le bouton le dit.
    try { await navigator.clipboard.writeText(text); setState("done"); } catch { setState("failed"); }
  };
  const name = state === "done" ? "Copié" : state === "failed" ? "Copie impossible" : label;
  return (
    <>
      <button type="button" class={`icon-btn ${state}`} aria-label={name} title={name} onClick={copy}>
        {state === "done" ? <Check size={15} /> : state === "failed" ? <Warning size={15} /> : <Copy />}
      </button>
      <span class="sr-only" role="status">{state === "idle" ? "" : name}</span>
    </>
  );
}
