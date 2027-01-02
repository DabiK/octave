import type { ComponentChildren } from "preact";
import { useId, useLayoutEffect, useRef } from "preact/hooks";

/** Fenêtre au-dessus de la page. En se fermant, elle rend le focus à ce qui l'a ouverte. */
export function Modal({ title, mark, children, actions, onEscape }: { title: string; /** Dessin à côté du titre. */ mark?: ComponentChildren; children: ComponentChildren; actions: ComponentChildren; /** Absent : Échap ne ferme rien. */ onEscape?(): void }) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useId();
  useLayoutEffect(() => {
    const element = dialog.current!, from = document.activeElement;
    element.showModal();
    return () => { element.close(); if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} class="move-dialog" aria-labelledby={heading} onCancel={event => { event.preventDefault(); onEscape?.(); }}>
    <h2 id={heading}>{mark}{title}</h2>
    <div class="move-body">{children}</div>
    <div class="move-actions">{actions}</div>
  </dialog>;
}
