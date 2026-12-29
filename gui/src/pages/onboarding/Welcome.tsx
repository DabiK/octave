import { useEffect, useRef } from "preact/hooks";
import { LogoBerth } from "../../particles/Particles.tsx";

/** Bienvenue : ce qu'est Octave, avant de demander quoi que ce soit. */
export function Welcome({ onStart, onIntroduction }: { onStart(): void; onIntroduction(): void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <main class="onboarding">
      <div class="welcome">
        <LogoBerth role="hero" id="welcome" />
        <span class="brand-small">Octave</span>
        <h1 class="welcome-title" ref={heading} tabIndex={-1}>The agent writes its own orchestra.</h1>
        <div class="welcome-body">
          <p>Octave gives an agent one tool: a Python session that stays open. It works there, starts other agents from there, and checks what they bring back.</p>
          <div class="welcome-actions">
            <button class="btn primary large" onClick={onStart}>Set up Octave</button>
            <button class="btn large" onClick={onIntroduction}>See how it works</button>
          </div>
          <p class="sub">Python and Bash run with your account’s permissions. Use Octave on projects you trust.</p>
        </div>
      </div>
    </main>
  );
}
