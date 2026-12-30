import { useNow } from "../../hooks/index.ts";
import { plural } from "../../lib/format.ts";
import type { BotsState } from "../../store/bots.ts";
import { Plus } from "../content/icons.tsx";
import { BotMark } from "./BotMark.tsx";
import { botSays } from "./parts.tsx";

/** Les bots dans la barre latérale, au-dessus des sessions. `shown` : celui dont la page montre la conversation ou le panneau. */
export function BotNav({ state, shown, creating, onOpen, onNew }: { state: BotsState; shown?: string; creating: boolean; onOpen(bot: string): void; onNew(): void }) {
  const now = useNow(true, 30_000);
  if (state.phase === "absent") return null;
  return (
    <section class="nav-bots" aria-label="Bots">
      <div class="nav-heading">
        <h2 class="nav-title">Bots</h2>
        <button type="button" class="nav-control nav-new" aria-label="New bot" title="New bot" aria-current={creating ? "page" : undefined} onClick={onNew}><Plus /></button>
      </div>
      {state.error && state.phase === "ready" && <div class="nav-empty bad-text" role="alert">{state.error}</div>}
      {state.phase === "loading" ? <div class="nav-empty" role={state.error ? "alert" : "status"}>{state.error ?? "Reading…"}</div>
        : state.bots.length === 0 && <button type="button" class="nav-row nav-bot-first" onClick={onNew}>Create an agent that remembers</button>}
      <div role="list" aria-label="Your bots">
        {state.bots.map(bot => {
          const on = bot.id === shown, says = botSays(bot, now);
          return (
            <div role="listitem" key={bot.id}>
              <button type="button" class={`nav-row nav-bot ${on ? "on" : ""} ${bot.unread ? "unread" : ""}`} aria-current={on ? "page" : undefined}
                title={bot.problem ?? `${bot.name}\n${says}`} onClick={() => onOpen(bot.id)}>
                <BotMark id={bot.id} state={bot.state} />
                <span class="ellipsis">{bot.name}</span>
                {bot.waiting || bot.unread ? (
                  <span class="nav-badges">
                    {bot.state !== "idle" && <span class="nav-state">{says}</span>}
                    {bot.waiting > 0 && <span class="badge due" role="img" aria-label={`${plural(bot.waiting, "decision")} for you`} title={`${plural(bot.waiting, "decision")} for you`}>{bot.waiting}</span>}
                    {bot.unread > 0 && <span class="badge" role="img" aria-label={`${bot.unread} unread`} title={`${bot.unread} unread`}>{bot.unread}</span>}
                  </span>
                ) : <span class="nav-state">{says}</span>}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
