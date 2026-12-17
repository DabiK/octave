// POC des widgets d'agent : une iframe isolée (`sandbox="allow-scripts"`, origine opaque) par widget.
// La page n'accepte que les messages de sa propre iframe, borne leur taille et leur débit, et ne lui donne que des sujets listés.
import { createContext } from "preact";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import { isFields } from "../../protocol/frames.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { AppState, WidgetInfo } from "../../store/state.ts";
import { isWidgetTopic, widgetTopic } from "../../store/widget-topics.ts";
import type { WidgetTopic } from "../../store/widget-topics.ts";
import { draftRefusal, emitRefusal, WIDGET_SUBSCRIPTIONS, withinRate } from "../../store/widget-guard.ts";
import { useWorkflows } from "../../store/workflows.ts";

export interface WidgetHost {
  client: EngineClient;
  launcher?: Launcher;
  live: boolean;
  pin(id: string, pinned: boolean): void;
  draft(text: string): void;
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

function WidgetFrame({ widget, state, host }: { widget: WidgetInfo; state: AppState; host: WidgetHost }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(64);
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
          post({ type: "init", html: current.current.html, data: current.current.data, theme: currentTheme() });
          break;
        case "height":
          if (typeof message.value === "number" && Number.isFinite(message.value)) setHeight(Math.max(24, Math.min(2400, Math.ceil(message.value))));
          break;
        case "subscribe":
          if (typeof message.id === "number" && !subscriptions.current.has(message.id) && subscriptions.current.size >= WIDGET_SUBSCRIPTIONS) report(`Abonnement refusé : ${WIDGET_SUBSCRIPTIONS} au plus par widget.`);
          else if (typeof message.id === "number" && isWidgetTopic(message.topic)) { const id = message.id, topic = message.topic; subscriptions.current.add(id); setTopics(list => ({ ...list, [id]: topic })); }
          else report(`Sujet inconnu : ${String(message.topic)}. Sujets : session, agents, cells, workflows, lots.`);
          break;
        case "unsubscribe":
          if (typeof message.id === "number") { const id = message.id; sent.current.delete(id); subscriptions.current.delete(id); setTopics(list => { const next = { ...list }; delete next[id]; return next; }); }
          break;
        case "emit": {
          const now = Date.now();
          emits.current = emits.current.filter(at => now - at < 1000);
          if (emits.current.length >= EMITS_PER_SECOND) { report(`Événement ignoré : ${EMITS_PER_SECOND} par seconde au plus.`); break; }
          emits.current.push(now);
          const refusal = emitRefusal(message.value);
          if (refusal) { report(refusal); break; }
          void host.client.widgetEvent(current.current.id, String(message.name).slice(0, 64), message.value ?? null)
            .then(outcome => { if (!outcome.ok) report(outcome.reason); });
          break;
        }
        case "draft": {
          // Geste récent ET focus dans ce cadre : une frappe dans la zone de saisie ou un clic ailleurs active aussi la page,
          // mais ne vient pas de ce widget.
          const gesture = navigator.userActivation?.isActive === true && document.activeElement === frame.current;
          const now = Date.now(), refusal = draftRefusal(message.text, gesture, lastDraft.current, now);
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

  return (
    <div class="widget-body">
      <iframe ref={frame} class="widget-frame" src="./widget-frame.html" sandbox="allow-scripts" title={widget.title} style={{ height: `${height}px` }} />
      {errors.length > 0 && <div class="widget-errors" role="alert">{errors.map((error, index) => <div key={index}>{error}</div>)}</div>}
    </div>
  );
}

/** Contenu d'un widget, que la personne peut masquer : le cadre est alors démonté et son script s'arrête. */
function WidgetSection({ widget, state, host }: { widget: WidgetInfo; state: AppState; host: WidgetHost }) {
  const [hidden, setHidden] = useState(false);
  return (
    <section class="widget" aria-label={`Widget ${widget.title}`}>
      <header class="widget-head"><span class="ellipsis">{widget.title}</span><span class="grow" />
        <button class="link" onClick={() => setHidden(!hidden)}>{hidden ? "Afficher" : "Masquer"}</button><Pin host={host} widget={widget} /></header>
      {!hidden && <WidgetFrame widget={widget} state={state} host={host} />}
    </section>
  );
}

function Pin({ host, widget }: { host: WidgetHost; widget: WidgetInfo }) {
  return <button class="link" onClick={() => host.pin(widget.id, !widget.pinned)}>{widget.pinned ? "Ramener dans le fil" : "Épingler"}</button>;
}

/** Un widget dans le fil : son contenu, ou un repère quand il est épinglé, fermé ou connu par le seul journal. */
export function WidgetCard({ state, id }: { state: AppState; id: string }) {
  const host = useContext(WidgetHostContext);
  const widget = state.widgets[id];
  if (!widget) return null;
  if (widget.phase !== "open" || !host) return (
    <div class="aside">Widget « {widget.title} » · {widget.phase === "closed" ? "fermé par l’agent" : "contenu non conservé : il ne vit que dans le moteur qui l’a créé"}</div>
  );
  if (widget.pinned) return <div class="aside">Widget « {widget.title} » épinglé, à droite du fil · <Pin host={host} widget={widget} /></div>;
  return <WidgetSection widget={widget} state={state} host={host} />;
}

export function pinnedWidgets(state: AppState): WidgetInfo[] {
  return Object.values(state.widgets).filter(widget => widget.phase === "open" && widget.pinned);
}

/** Widgets épinglés, dans le panneau flottant du fil. Un seul exemplaire de chaque widget est monté à la fois. */
export function PinnedWidgets({ state, onClose }: { state: AppState; onClose(): void }) {
  const host = useContext(WidgetHostContext);
  const pinned = pinnedWidgets(state);
  return (
    <section class="peek-panel" aria-label="Widgets épinglés">
      <div class="peek-bar"><span class="muted small">Widgets épinglés</span><span class="grow" /><button class="link" onClick={onClose}>Fermer</button></div>
      <div class="peek-list">
        {(!host || pinned.length === 0) && <p class="muted small">Aucun widget épinglé.</p>}
        {host && pinned.map(widget => <WidgetSection key={widget.id} widget={widget} state={state} host={host} />)}
      </div>
    </section>
  );
}
