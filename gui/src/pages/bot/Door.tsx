import type { ComponentChildren } from "preact";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";
import type { BotSummary } from "../../protocol/bots.ts";

/** À la place de la conversation tant qu'elle n'est pas ouverte : le bot se réveille, il est arrêté, ou il n'a pas pu démarrer. */
export function Door({ bot, header, busy, failure, onOpen, onModel }: { bot: BotSummary; header: ComponentChildren; busy: boolean; failure?: string; onOpen(): void; onModel(): void }) {
  const broken = failure ?? (bot.state === "error" ? bot.problem ?? "Octave does not know why." : undefined);
  return (
    <>
      {header}
      <section class="bot-door" aria-label="Conversation">
        <Passage id={bot.id} />
        <LogoBerth role="hero" id={`door/${bot.id}`} busy={bot.state === "stopped"} />
        {broken && !busy ? <>
          <h2>{bot.name} could not start. <span>Nothing is lost.</span></h2>
          <p class="lead" role="alert">{broken}</p>
          <div class="hero-actions"><button type="button" class="btn primary" onClick={onOpen}>Try again</button><button type="button" class="btn" onClick={onModel}>Choose a model</button></div>
        </> : bot.state === "stopped" && !busy ? <>
          <h2>{bot.name} is stopped. <span>Its memory waits.</span></h2>
          <p class="lead">Nothing wakes it until you start it: no goal, no automation, no night pass.</p>
          <div class="hero-actions"><button type="button" class="btn primary" onClick={onOpen}>Start {bot.name}</button></div>
        </> : <div role="status"><h2>Waking {bot.name}…</h2></div>}
      </section>
    </>
  );
}
