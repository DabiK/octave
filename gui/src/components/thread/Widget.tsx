// POC des widgets d'agent : une iframe isolée (`sandbox="allow-scripts"`, origine opaque) par widget.
// La page n'accepte que les messages de sa propre iframe, borne leur taille et leur débit, et ne lui donne que des sujets listés.
import { createContext } from "preact";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import { isFields } from "../../protocol/frames.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { AppState, WidgetInfo } from "../../store/state.ts";
import { isWidgetTopic, widgetTopic } from "../../store/widget-topics.ts";
import type { WidgetTopic } from "../../store/widget-topics.ts";
import { draftRefusal, emitRefusal, WIDGET_SUBSCRIPTIONS, withinRate } from "../../store/widget-guard.ts";
import { useWorkflows } from "../../store/workflows.ts";
import { widgetLayoutWidth, widgetScaleKey, widgetScaleRange } from "../../preferences/widget-scale.ts";
import { widgetLabels } from "../../store/widget-labels.ts";
import type { WidgetScaleControl } from "../../preferences/widget-scale.ts";

export interface WidgetHost {
  client: EngineClient;
  launcher?: Launcher;
  live: boolean;
  pin(id: string, pinned: boolean): void;
  draft(text: string): void;
  /** Taille choisie pour les widgets épinglés ; sans elle, ils restent à la taille qui tient dans le panneau. */
  scale?: WidgetScaleControl;
}
/** Absent dans la relecture d'une session passée : les widgets y restent des repères sans contenu. */
export const WidgetHostContext = createContext<WidgetHost | undefined>(undefined);

const THEME_VARS = ["--bg", "--panel", "--raised", "--line", "--line-strong", "--text", "--muted", "--faint", "--green", "--red", "--amber"];
const EMITS_PER_SECOND = 20;
const REPORTS_PER_SECOND = 5;

function currentTheme() {
  const root = document.documentElement, css = getComputedStyle(root);
  return { mode: root.dataset.theme === "light" ? "light" : "dark", vars: Object.fromEntries(THEME_VARS.map(name => [name, css.getPropertyValue(name).trim()])) };
}

/** Mise en page d'un cadre épinglé : sa largeur, son échelle d'affichage, et le relevé de la largeur que réclame son contenu. */
interface FrameLayout { width: number; scale: number; onNatural(width: number): void }

function WidgetFrame({ widget, state, host, layout }: { widget: WidgetInfo; state: AppState; host: WidgetHost; layout?: FrameLayout }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(64);
  const onNatural = useRef(layout?.onNatural);
  onNatural.current = layout?.onNatural;
  const [errors, setErrors] = useState<string[]>([]);
  const [topics, setTopics] = useState<Record<number, WidgetTopic>>({});
  const ready = useRef(false), shownVersion = useRef(0), sent = useRef(new Map<number, string>()), emits = useRef<number[]>([]);
  const reports = useRef<number[]>([]), lastDraft = useRef(0), subscriptions = useRef(new Set<number>());
  const current = useRef(widget);
  current.current = widget;
  const wanted = new Set(Object.values(topics));
  const activity = state.session?.activity;
  const workflows = useWorkflows(wanted.has("workflows") ? host.launcher : undefined, wanted.has("workflows"), activity === "turn");
  const post = (message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ octave: 1, ...message }, "*");
  // Les erreurs aussi ont un débit : un cadre qui en inonde la page ne la fige pas.
  const report = (message: string) => {
    const kept = withinRate(reports.current, Date.now(), REPORTS_PER_SECOND);
    if (!kept) return;
    reports.current = kept;
    setErrors(list => [...list.slice(-3), message.slice(0, 300)]);
  };

  // Geste récent ET focus dans ce cadre : une frappe dans la zone de saisie ou un clic ailleurs active aussi la page,
  // mais ne vient pas de ce widget. Le cadre ne peut pas l'affirmer lui-même : c'est la page qui le constate.
  const gesture = () => navigator.userActivation?.isActive === true && document.activeElement === frame.current;

  // Branché dans le même passage que l'insertion de l'iframe : son « ready » ne peut pas arriver avant l'écouteur.
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const message: unknown = event.data;
      if (!isFields(message) || message.octave !== 1) return;
      switch (message.type) {
        case "ready":
          ready.current = true;
          sent.current.clear();
          shownVersion.current = current.current.version;
          post({ type: "init", html: current.current.html, data: current.current.data, theme: currentTheme(), measure: Boolean(onNatural.current) });
          break;
        case "height":
          if (typeof message.value === "number" && Number.isFinite(message.value)) setHeight(Math.max(24, Math.min(2400, Math.ceil(message.value))));
          if (typeof message.width === "number" && Number.isFinite(message.width)) onNatural.current?.(Math.max(0, Math.min(2400, Math.ceil(message.width))));
          break;
        case "subscribe":
          if (typeof message.id === "number" && !subscriptions.current.has(message.id) && subscriptions.current.size >= WIDGET_SUBSCRIPTIONS) report(`Subscription denied: ${WIDGET_SUBSCRIPTIONS} maximum per widget.`);
          else if (typeof message.id === "number" && isWidgetTopic(message.topic)) { const id = message.id, topic = message.topic; subscriptions.current.add(id); setTopics(list => ({ ...list, [id]: topic })); }
          else report(`Unknown topic: ${String(message.topic)}. Topics: session, agents, cells, workflows, lots.`);
          break;
        case "unsubscribe":
          if (typeof message.id === "number") { const id = message.id; sent.current.delete(id); subscriptions.current.delete(id); setTopics(list => { const next = { ...list }; delete next[id]; return next; }); }
          break;
        case "emit": {
          const now = Date.now();
          emits.current = emits.current.filter(at => now - at < 1000);
          if (emits.current.length >= EMITS_PER_SECOND) { report(`Event ignored: ${EMITS_PER_SECOND} per second maximum.`); break; }
          emits.current.push(now);
          const refusal = emitRefusal(message.value);
          if (refusal) { report(refusal); break; }
          // Le geste accompagne l'événement : seul un événement qui suit un geste peut réveiller l'agent, jamais une minuterie.
          void host.client.widgetEvent(current.current.id, String(message.name).slice(0, 64), message.value ?? null, gesture())
            .then(outcome => { if (!outcome.ok) report(outcome.reason); });
          break;
        }
        case "draft": {
          const now = Date.now(), refusal = draftRefusal(message.text, gesture(), lastDraft.current, now);
          if (refusal) { report(refusal); break; }
          lastDraft.current = now;
          // Le focus quitte le cadre : un autre brouillon demande qu'il y revienne. L'activation dure encore quelques secondes,
          // et un cadre qui reprend le focus par script pourrait en proposer un second ; il ne remplace jamais une saisie en cours.
          frame.current?.blur();
          host.draft(String(message.text).slice(0, 4096));
          break;
        }
        case "error":
          if (typeof message.message === "string") report(message.message);
          break;
      }
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [widget.id]);

  // Donnée poussée par Python : seule la plus récente compte.
  useEffect(() => {
    if (!ready.current || widget.version === shownVersion.current) return;
    shownVersion.current = widget.version;
    post({ type: "data", data: widget.data });
  });
  // Sujets suivis : envoyés à l'abonnement, puis seulement quand leur valeur change.
  useEffect(() => {
    if (!ready.current) return;
    for (const [key, topic] of Object.entries(topics)) {
      const id = Number(key), value = widgetTopic(topic, state, workflows.data), json = JSON.stringify(value);
      if (sent.current.get(id) === json) continue;
      sent.current.set(id, json);
      post({ type: "topic", id, value });
    }
  });
  useEffect(() => {
    const observer = new MutationObserver(() => { if (ready.current) post({ type: "theme", theme: currentTheme() }); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  // Coordination relue comme la vue Lots : à l'abonnement, à chaque changement d'activité, toutes les 2 s pendant un tour.
  const lots = wanted.has("lots");
  useEffect(() => {
    if (!lots || !host.live) return;
    const refresh = () => { void host.client.request({ type: "coordination" }); };
    refresh();
    if (activity !== "turn") return;
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [lots, host.live, activity]);

  const errorList = errors.length > 0 && <div class="widget-errors" role="alert">{errors.map((error, index) => <div key={index}>{error}</div>)}</div>;
  if (!layout) return (
    <div class="widget-body">
      <iframe ref={frame} class="widget-frame" src="/widget-frame.html" sandbox="allow-scripts" title={widget.title} style={{ height: `${height}px` }} />
      {errorList}
    </div>
  );
  // Épinglé, le cadre garde sa largeur de mise en page et s'affiche à l'échelle : réduit, il ne se remet pas en page.
  // La boîte qui le porte prend sa taille affichée.
  const scale = layout.scale;
  return (
    <div class="widget-body">
      <div class="widget-scaler" style={{ height: `${Math.ceil(height * scale)}px` }}>
        <iframe ref={frame} class="widget-frame" src="/widget-frame.html" sandbox="allow-scripts" title={widget.title}
          style={{ width: `${layout.width}px`, height: `${height}px`, transform: scale < 1 ? `scale(${scale})` : undefined }} />
      </div>
      {errorList}
    </div>
  );
}

/** Le navigateur agrandit la section elle-même : le cadre et son script restent en place. */
function FullscreenButton() {
  if (!document.fullscreenEnabled) return null;
  return (
    <button class="link widget-fullscreen" onClick={event => {
      const section = event.currentTarget.closest(".widget");
      if (!section) return;
      const change = document.fullscreenElement === section ? document.exitFullscreen() : section.requestFullscreen();
      // Si le navigateur refuse la transition, :fullscreen conserve le bon libellé.
      void change.catch(() => {});
    }}>
      <span>Full screen</span><span>Exit full screen</span>
    </button>
  );
}

/** Contenu d'un widget, que la personne peut masquer : le cadre est alors démonté et son script s'arrête. */
function WidgetSection({ widget, state, host }: { widget: WidgetInfo; state: AppState; host: WidgetHost }) {
  const [hidden, setHidden] = useState(false);
  return (
    <section class="widget" aria-label={`Widget ${widget.title}`}>
      <header class="widget-head"><span class="ellipsis">{widget.title}</span><span class="grow" />
        {!hidden && <FullscreenButton />}
        <button class="link" onClick={() => setHidden(!hidden)}>{hidden ? "Show" : "Hide"}</button><Pin host={host} widget={widget} /></header>
      {!hidden && <WidgetFrame widget={widget} state={state} host={host} />}
    </section>
  );
}

function Pin({ host, widget }: { host: WidgetHost; widget: WidgetInfo }) {
  return <button class="link" onClick={() => host.pin(widget.id, !widget.pinned)}>{widget.pinned ? "Return to thread" : "Pin"}</button>;
}

/** Un widget dans le fil : son contenu, ou un repère quand il est épinglé, fermé ou connu par le seul journal. */
export function WidgetCard({ state, id }: { state: AppState; id: string }) {
  const host = useContext(WidgetHostContext);
  const widget = state.widgets[id];
  if (!widget) return null;
  if (widget.phase !== "open" || !host) {
    const reason = widget.phase === "closed" ? "closed by the agent"
      : host ? "no longer open in this session"
      : "content is not stored in the log. Resume the session to restore widgets that were open at the last save";
    return <div class="aside">Widget “{widget.title}” · {reason}</div>;
  }
  if (widget.pinned) return <div class="aside">Widget “{widget.title}” pinned to the right of the thread · <Pin host={host} widget={widget} /></div>;
  return <WidgetSection widget={widget} state={state} host={host} />;
}

export function pinnedWidgets(state: AppState): WidgetInfo[] {
  return Object.values(state.widgets).filter(widget => widget.phase === "open" && widget.pinned);
}

/** Marges du panneau autour du cadre (bordures et retraits), avant la première mesure. */
const PANEL_CHROME = 56;

/**
 * Widgets épinglés, dans le panneau flottant du fil : un onglet par widget, nommé par son titre, et un seul widget monté,
 * celui choisi. Le panneau prend la largeur que réclame ce widget, à l'échelle choisie au bord gauche, sans dépasser la place du fil.
 */
export function PinnedWidgets({ state, selected, onSelect, onClose }: { state: AppState; selected?: string; onSelect(id: string): void; onClose(): void }) {
  const host = useContext(WidgetHostContext);
  const ids = useId();
  const pinned = pinnedWidgets(state);
  const labels = widgetLabels(pinned);
  const index = Math.max(0, pinned.findIndex(widget => widget.id === selected));
  const current = pinned[index];
  const [natural, setNatural] = useState<Record<string, number>>({});
  const [, redraw] = useState(0);
  useEffect(() => host?.scale?.subscribe(() => redraw(tick => tick + 1)), [host?.scale]);
  const layoutWidth = widgetLayoutWidth(current ? natural[current.id] : undefined);
  const wanted = host?.scale?.get(layoutWidth) ?? 1;
  // Place que le fil laisse au panneau (la même borne que `.peek` : sa largeur moins 32 pixels) et marges réelles du panneau
  // autour du cadre : l'échelle affichée est celle voulue, ou moins quand la place manque. Ni l'une ni l'autre ne suit l'échelle.
  const panel = useRef<HTMLElement>(null);
  const [room, setRoom] = useState(0);
  const [chrome, setChrome] = useState(PANEL_CHROME);
  useLayoutEffect(() => {
    const host = panel.current?.closest<HTMLElement>(".peek-host");
    if (!host) return;
    setRoom(host.clientWidth - 32);
    const observer = new ResizeObserver(() => setRoom(host.clientWidth - 32));
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const holder = panel.current?.querySelector<HTMLElement>(".widget-scaler");
    if (!panel.current || !holder) return;
    const measured = panel.current.offsetWidth - holder.clientWidth;
    if (measured > 0 && measured !== chrome) setChrome(measured);
  });
  const shown = room > 0 ? Math.max(0, Math.min(wanted, (room - chrome) / layoutWidth)) : wanted;
  const [dragging, setDragging] = useState(false);
  const end = () => {
    setDragging(false);
    host?.scale?.end();
  };
  const choose = (next: number) => {
    const widget = pinned[(next + pinned.length) % pinned.length];
    if (!widget) return;
    onSelect(widget.id);
    document.getElementById(`${ids}-tab-${widget.id}`)?.focus();
  };
  const range = widgetScaleRange(shown, layoutWidth);
  // L'onglet choisi reste en vue dans la rangée, qui défile quand les onglets débordent.
  useEffect(() => {
    const tab = current && document.getElementById(`${ids}-tab-${current.id}`);
    const row = tab?.parentElement;
    if (!tab || !row) return;
    // Loading the font or changing the panel width can move the active tab after mount.
    const reveal = () => tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    observer.observe(tab);
    reveal();
    return () => observer.disconnect();
  }, [current?.id, ids]);
  // Ramené dans le fil, le widget quitte le panneau avec le bouton qui avait le focus : l'onglet affiché le reprend.
  // Dans le même passage que chaque rendu : différé, l'effet d'un rendu antérieur au clic passerait après lui et rendrait
  // le focus à l'onglet qui disparaît.
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    if (current) document.getElementById(`${ids}-tab-${current.id}`)?.focus();
  });
  return (
    <section ref={panel} class={`peek-panel widgets-panel ${dragging ? "dragging" : ""}`} aria-label="Pinned widgets"
      style={{ width: `${Math.round(layoutWidth * wanted) + chrome}px` }}>
      {host?.scale && current && (
        <div class="widgets-resizer" role="separator" aria-orientation="vertical" aria-label="Pinned widget size" tabIndex={0}
          aria-valuemin={range.min} aria-valuemax={100} aria-valuenow={range.now} aria-valuetext={`${range.now}%`}
          title="Drag to scale the widget proportionally · Double-click to reset"
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            host.scale?.begin(event.clientX, layoutWidth * shown, layoutWidth);
            setDragging(true);
          }}
          onPointerMove={event => host.scale?.move(event.clientX)}
          onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
          onDblClick={() => host.scale?.reset()}
          onKeyDown={event => {
            const next = widgetScaleKey(event.key, shown, layoutWidth);
            if (next === undefined) return;
            event.preventDefault();
            host.scale?.set(next, layoutWidth, shown);
          }} />
      )}
      <div class="peek-bar">
        <div class="widget-tabs" role="tablist" aria-label="Select a pinned widget">
          {pinned.map((widget, position) => (
            <button key={widget.id} id={`${ids}-tab-${widget.id}`} class="widget-tab" role="tab" aria-selected={position === index}
              aria-controls={position === index ? `${ids}-panel-${widget.id}` : undefined} tabIndex={position === index ? 0 : -1} title={labels[position]}
              onClick={() => onSelect(widget.id)}
              onKeyDown={event => {
                const next = event.key === "ArrowRight" ? position + 1 : event.key === "ArrowLeft" ? position - 1
                  : event.key === "Home" ? 0 : event.key === "End" ? pinned.length - 1 : undefined;
                if (next === undefined) return;
                event.preventDefault();
                choose(next);
              }}>{labels[position]}</button>
          ))}
        </div>
        <button class="link" onClick={onClose}>Close</button>
      </div>
      <div class="peek-list">
        {(!host || !current) && <p class="muted small">No pinned widgets.</p>}
        {host && current && (
          <section key={current.id} id={`${ids}-panel-${current.id}`} class="widget" role="tabpanel" aria-labelledby={`${ids}-tab-${current.id}`}>
            <header class="widget-head"><span class="ellipsis">{current.title}</span><span class="grow" />
              <FullscreenButton />
              <button class="link" onClick={() => { refocus.current = true; host.pin(current.id, false); }}>Return to thread</button></header>
            <WidgetFrame widget={current} state={state} host={host} layout={{ width: layoutWidth, scale: shown,
              onNatural: width => setNatural(known => known[current.id] === width ? known : { ...known, [current.id]: width }) }} />
          </section>
        )}
      </div>
    </section>
  );
}
