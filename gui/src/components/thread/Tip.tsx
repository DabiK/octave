import { useId, useLayoutEffect, useRef } from "preact/hooks";

/** Repères de la première session : la cellule, ce que Python garde, puis la demande suivante. */
const TIPS = [
  ["This is the only tool it has", "The agent wrote this Python and ran it in your folder. Every cell stays readable, with its real output."],
  ["This is what it keeps", "The model reads what a cell prints. The full values stay here in Python, ready for your next message."],
  ["Ask a second question", "The agent can use what is already in Python instead of starting over. While it works, you can keep writing: it reads your message at its next decision."],
] as const;
export type TipNumber = 1 | 2 | 3;

export function Tip({ number, onNext, onEnd }: { number: TipNumber; onNext(): void; onEnd(): void }) {
  const [title, text] = TIPS[number - 1]!, name = useId();
  // « Next » retire le bouton qui avait le focus : le repère suivant le reprend. Il ne le prend jamais à autre chose.
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (number > 1 && document.activeElement === document.body) root.current?.focus({ preventScroll: true }); }, [number]);
  return (
    <section class="tip" ref={root} tabIndex={-1} aria-labelledby={name}>
      <span class="sr-only" id={name}>Tip {number} of {TIPS.length}</span>
      <h2>{title}</h2>
      <p>{text}</p>
      <div class="tip-actions">
        {number < TIPS.length ? <><button class="plain" onClick={onEnd}>Skip tips</button><button onClick={onNext}>Next</button></>
          : <><span>{number} of {TIPS.length}</span><button onClick={onEnd}>Got it</button></>}
      </div>
    </section>
  );
}
