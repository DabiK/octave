import { useNow } from "../../hooks/index.ts";
import { plural } from "../../lib/format.ts";
import type { BotSummary } from "../../protocol/bots.ts";
import { PanelRight } from "../content/icons.tsx";
import { BotMark } from "./BotMark.tsx";
import { botSays } from "./parts.tsx";

/** Nom et état du bot en tête de sa conversation. Dans une fenêtre étroite, sans barre latérale, on y change aussi de bot. */
export function BotTitle({ bot, bots, zone, onOpen, onNew }: { bot: BotSummary; bots: readonly BotSummary[]; zone?: string; onOpen(bot: string): void; onNew(): void }) {
  const now = useNow(true, 30_000);
  return (
    <div class="bot-id">
      <BotMark id={bot.id} state={bot.state} size={20} />
      <h1 class="title ellipsis">{bot.name}</h1>
      <span class="bot-state" role="status">{botSays(bot, now, zone)}</span>
      <select class="bot-switch" aria-label="Switch bot" value={bot.id} onChange={event => { const { value } = event.currentTarget; event.currentTarget.value = bot.id; if (value === "+") onNew(); else onOpen(value); }}>
        {bots.map(item => <option key={item.id} value={item.id}>{item.name}{item.waiting ? ` (${item.waiting})` : ""}</option>)}
        <option value="+">New bot…</option>
      </select>
    </div>
  );
}

/** Ouvre le panneau du bot. Ce qui attend une décision s'y voit sans l'ouvrir. */
export function BotPanelButton({ bot, onOpen, refer }: { bot: BotSummary; onOpen(): void; refer?: { current: HTMLButtonElement | null } }) {
  return <button type="button" ref={refer} class="icon-btn panel-open bot-panel-open" aria-label={`Open bot panel${bot.waiting ? `, ${plural(bot.waiting, "decision")} for you` : ""}`} title="Memory, goals, automations, settings" onClick={onOpen}>
    <PanelRight />{bot.waiting > 0 && <span class="badge due" aria-hidden="true">{bot.waiting}</span>}</button>;
}
