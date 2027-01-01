import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { BOT_VIEWS } from "../../app/route.ts";
import type { BotPanel as Panel, BotView } from "../../app/route.ts";
import { BotMark } from "../../components/bots/BotMark.tsx";
import { Pending } from "../../components/bots/parts.tsx";
import { Bell, Branch, Clock, Expand, Flag, Gear, Memory as Dots, Moon, PanelRight, Restore } from "../../components/content/icons.tsx";
import { Boundary } from "../../components/layout/Boundary.tsx";
import { useNow, useStore } from "../../hooks/index.ts";
import { plural } from "../../lib/format.ts";
import { Passage } from "../../particles/Particles.tsx";
import type { BotSummary } from "../../protocol/bots.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { BotsStore } from "../../store/bots.ts";
import type { Store } from "../../store/store.ts";
import { Activity } from "./Activity.tsx";
import { Automations } from "./Automations.tsx";
import { BotSettings } from "./BotSettings.tsx";
import { Connections } from "./Connections.tsx";
import { decisionsOf } from "./Decisions.tsx";
import type { DecisionKind } from "./Decisions.tsx";
import { Goals } from "./Goals.tsx";
import { Memory } from "./Memory.tsx";
import { Passes } from "./Passes.tsx";
import { Sessions } from "./Sessions.tsx";
import type { Desk } from "./desk.ts";

/** Les canaux se règlent rarement : sans onglet, ils s'ouvrent depuis les réglages, qui signalent ce qu'ils attendent. */
const TABS: Record<Exclude<BotView, "connections">, [label: string, icon: () => ComponentChildren]> = {
  memory: ["Memory", Dots], passes: ["Consolidation", Moon], goals: ["Goals", Flag], sessions: ["Sessions", Branch], automations: ["Automations", Clock], activity: ["Activity", Bell], settings: ["Settings", Gear] };

/**
 * Tout ce qu'un bot garde et fait, à droite de sa conversation. Il vit au-dessus du moteur : relancer le bot ne le ferme pas.
 */
export function BotPanel({ bots, summary, panel, launcher, store, client, defaults, onGo, onSession, onTalk, onClose, onRemoved }: {
  bots: BotsStore; summary: BotSummary; panel: Panel; launcher: Launcher; store: Store; client: EngineClient; defaults?: { model: string; effort: string };
  onGo(panel: Panel, replace?: boolean): void; /** Montre une session lancée par le bot. */ onSession(id: string): Promise<void>; onTalk(): void; onClose(): void; onRemoved(): void;
}) {
  // La liste des modèles vient du moteur de la page ; elle arrive après la connexion.
  useStore(store.page);
  const [expanded, setExpanded] = useState(false);
  const active = useRef<HTMLButtonElement>(null), body = useRef<HTMLDivElement>(null);
  const now = useNow(true, 30_000), bot = bots.state.details[summary.id], { view } = panel;
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // L'ouvrir ne doit pas interrompre une saisie dans la conversation.
    if (document.activeElement === document.body) active.current?.focus({ preventScroll: true });
  }, [view, expanded]);
  // Une autre vue, ou un autre sujet, se lit depuis le début.
  useLayoutEffect(() => { body.current?.scrollTo({ top: 0 }); }, [summary.id, view, panel.subject]);
  const tab = view === "connections" ? "settings" : view;
  const counts = (id: BotView) => id === "settings" ? bot?.gmail?.drafts.length ?? 0 : id === "memory" || id === "goals" || id === "activity" ? bot ? decisionsOf(bot).filter(item => item.tab === id satisfies DecisionKind).length : 0 : 0;
  const resize = expanded ? "Restore panel" : "Expand panel";
  const desk = bot && ({ bots, bot, panel, now, zone: bot.settings.timezone, launcher, store, client, go: onGo, talk: onTalk, openSession: onSession } satisfies Desk);
  return (
    <aside class={`session-panel bot-panel${expanded ? " expanded" : ""}`} aria-label="Bot panel" onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      // Échap ferme le panneau, pas une phrase en cours ni un secret montré une seule fois.
      const from = event.target as Element, writing = from.closest("form, textarea, select, input:not([type=search])");
      if (!writing && !event.currentTarget.querySelector(".hook-ready")) onClose();
    }}>
      <header class="panel-bar">
        <BotMark id={summary.id} state={summary.state} size={18} />
        <nav class="panel-tabs" aria-label="Bot views" onKeyDown={event => {
          if (event.altKey || event.metaKey || event.ctrlKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".panel-select")], index = buttons.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]!.focus();
          buttons[next]!.click();
        }}>
          {BOT_VIEWS.filter(id => id !== "connections").map(id => {
            const [label, Icon] = TABS[id], count = counts(id), on = id === tab, unread = id === "activity" && summary.unread > 0, cut = id === "settings" && (!!bot?.links.some(link => !link.disabled && link.state === "offline") || !!bot?.gmail?.problem && !bot.gmail.disabled);
            return <div key={id} class={`panel-tab${on ? " selected" : ""}`}>
              <button type="button" ref={on ? active : undefined} class="panel-select" aria-current={on ? "page" : "false"} title={label}
                aria-label={`${label}${count ? `, ${plural(count, "decision")} for you` : ""}${unread ? `, ${summary.unread} unread` : ""}${cut ? ", channel offline" : ""}`} onClick={() => { if (id !== view || panel.item || panel.subject) onGo({ view: id }); }}>
                <Icon /><span class="tab-label">{label}</span>{count > 0 ? <span class="badge due" aria-hidden="true">{count}</span> : cut ? <span class="badge cut" aria-hidden="true">!</span> : unread && <span class="badge" aria-hidden="true">{summary.unread}</span>}
              </button>
            </div>;
          })}
        </nav>
        <div class="grow" />
        <button type="button" class="icon-btn panel-size" aria-label={resize} title={resize} onClick={() => setExpanded(!expanded)}>{expanded ? <Restore /> : <Expand />}</button>
        <button type="button" class="icon-btn" aria-label="Close panel" title="Close panel (Esc)" onClick={onClose}><PanelRight /></button>
      </header>
      <Passage id={`${summary.id}/${view}`} />
      <div class="bot-body" ref={body}>
        <Boundary name={view === "connections" ? "Channels" : TABS[view][0]} key={`${summary.id}/${view}`}>
          {!desk ? <Pending error={bots.state.failures[summary.id]} onRetry={() => void bots.refresh(summary.id)} />
            : view === "memory" ? <Memory desk={desk} /> : view === "passes" ? <Passes desk={desk} /> : view === "goals" ? <Goals desk={desk} />
            : view === "sessions" ? <Sessions desk={desk} /> : view === "automations" ? <Automations desk={desk} /> : view === "activity" ? <Activity desk={desk} />
            : view === "connections" ? <Connections desk={desk} /> : <BotSettings desk={desk} defaults={defaults} onRemoved={onRemoved} />}
        </Boundary>
      </div>
    </aside>
  );
}
