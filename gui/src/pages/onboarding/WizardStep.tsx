import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";

export const STEPS = 4;

/** Une étape du premier lancement : ce qu'on règle à gauche, ce que cela change à droite. */
export function WizardStep({ step, title, lead, aside, actions, children }: {
  step: number; title: string; lead: ComponentChildren; aside?: ComponentChildren; actions: ComponentChildren; children: ComponentChildren;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Le bouton cliqué disparaît avec son étape : le lecteur d'écran et le clavier repartent du titre de la nouvelle.
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <main class="onboarding">
      <LogoBerth role="back" id="wizard" />
      <Passage id={title} />
      <div class={`wizard ${aside ? "" : "alone"}`}>
        <div class="wizard-pane">
          <div class="wizard-top"><span class="brand-small">Octave</span><span class="sub">Step {step} of {STEPS}</span></div>
          <div class="wizard-body">
            <div>
              <h1 class="wizard-title" ref={heading} tabIndex={-1}>{title}</h1>
              <p class="wizard-lead">{lead}</p>
            </div>
            {children}
          </div>
          <div class="wizard-actions">{actions}</div>
        </div>
        {aside}
      </div>
    </main>
  );
}
