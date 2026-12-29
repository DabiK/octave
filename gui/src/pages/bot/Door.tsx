import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { Confirm } from "../../components/bots/parts.tsx";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";
import type { BotSummary } from "../../protocol/bots.ts";

/** À la place de la conversation tant qu'elle n'est pas ouverte : le bot se réveille, il est arrêté, il n'a pas pu démarrer, ou ses données ne se lisent plus. */
export function Door({ bot, header, busy, failure, onOpen, onModel, onRemove }: { bot: BotSummary; header: ComponentChildren; busy: boolean; failure?: string; onOpen(): void; onModel(): void; onRemove(): Promise<void> }) {
  const [asking, setAsking] = useState(false), [removing, setRemoving] = useState(false), [refusal, setRefusal] = useState<string>();
  const remove = async () => {
    setRemoving(true);
    try { await onRemove(); } catch (cause) { setRefusal(cause instanceof Error ? cause.message : "Could not delete this bot."); setRemoving(false); setAsking(false); }
  };
  const broken = failure ?? (bot.state === "error" ? bot.problem ?? "Octave does not know why." : undefined);
  return (
    <>
      {header}
      <section class="bot-door" aria-label="Conversation">
        <Passage id={bot.id} />
        <LogoBerth role="hero" id={`door/${bot.id}`} busy={bot.state === "stopped"} />
        {bot.unreadable && !busy ? <>
          <h2>{bot.name} cannot be opened. <span>Its files are still there.</span></h2>
          <p class="lead" role="alert">{refusal ?? broken}</p>
          {asking ? <Confirm text="Delete this bot and its files? This cannot be undone." yes="Delete it" busy={removing} onYes={() => void remove()} onNo={() => setAsking(false)} />
            : <div class="hero-actions"><button type="button" class="btn primary" onClick={onOpen}>Try again</button><button type="button" class="btn" onClick={() => setAsking(true)}>Delete this bot</button></div>}
        </> : broken && !busy ? <>
          <h2>{bot.name} is not running. <span>Nothing is lost.</span></h2>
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
