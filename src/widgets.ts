import { randomUUID } from "node:crypto";
import { AgentRunError } from "./agent-run.ts";

/** Ce que la page reçoit d'un widget. Le HTML et la donnée ne vont jamais au journal. */
export interface WidgetState {
  id: string;
  agentId: string;
  /** Cellule qui l'a créé, pour le placer dans le fil ; `null` hors cellule. */
  cellId: string | null;
  title: string;
  html: string;
  data: unknown;
  pinned: boolean;
  /** Croît à chaque mise à jour : la page ignore une donnée plus ancienne que celle qu'elle a. */
  version: number;
  createdAt: string;
}
export type WidgetFrame =
  | { op: "open"; widget: WidgetState }
  | { op: "data"; id: string; data: unknown; version: number }
  | { op: "pin"; id: string; pinned: boolean }
  | { op: "close"; id: string };
export interface WidgetEvent { name: string; value: unknown; at: string }
/** Trace journalisée à l'affichage : des noms et des tailles, jamais le contenu. */
export interface WidgetShown { type: "widget_shown"; widgetId: string; cellId: string | null; title: string; htmlChars: number; dataChars: number }

// 240 000 caractères, soit au plus ~940 Kio en UTF-8 : une trame reste sous le seuil du client lent (1 Mio).
export const WIDGET_CONTENT_CHARS = 240_000;
export const WIDGET_EVENT_CHARS = 16_384;
export const MAX_WIDGETS = 32;
export const MAX_WIDGET_EVENTS = 256;
/** Intervalle minimal entre deux trames de donnée d'un même widget : la dernière gagne. */
export const WIDGET_DATA_INTERVAL_MS = 50;

interface Entry {
  state: WidgetState;
  events: WidgetEvent[];
  dropped: number;
  waiters: Set<(event?: WidgetEvent) => void>;
  timer?: ReturnType<typeof setTimeout>;
  sentAt: number;
}

function jsonChars(value: unknown, what: string, max: number): number {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { throw new AgentRunError(`${what} : valeur JSON requise.`); }
  const chars = text?.length ?? 4;
  if (chars > max) throw new AgentRunError(`${what} : ${max} caractères JSON au plus.`);
  return chars;
}

/** Widgets du principal : surfaces HTML isolées que la page affiche. Ils survivent au tour, pas au moteur. */
export class WidgetBoard {
  private next = 0;
  /** Les identifiants d'un autre moteur (reprise) ne se confondent pas avec ceux-ci dans le fil d'une page. */
  private readonly suffix = randomUUID().slice(0, 4);
  private readonly entries = new Map<string, Entry>();
  private readonly unread = new Set<string>();
  private emit?: (frame: WidgetFrame) => void;
  private readonly onShown?: (event: WidgetShown) => void;
  constructor(onShown?: (event: WidgetShown) => void) { this.onShown = onShown; }

  /** Une interface capable d'afficher des widgets se branche ici ; sans elle, `ui.show` refuse. */
  connect(emit: (frame: WidgetFrame) => void) { this.emit = emit; }

  get hasUnread() { return this.unread.size > 0; }

  /** Widgets ouverts, pour une page qui se connecte ou revient. */
  list(): WidgetState[] { return [...this.entries.values()].map(entry => entry.state); }

  notice(): string | undefined {
    if (!this.unread.size) return;
    const parts = [...this.unread].map(id => {
      const entry = this.entries.get(id);
      return entry ? `${id} (${entry.events.length})` : id;
    });
    this.unread.clear();
    return `[Événement de widget en attente · ${parts.join(", ")} · w.events() ou await w.next_event() sur la poignée]`;
  }

  /** Événement venu de la page. Ce n'est pas un message de la personne : l'agent en décide. */
  deliver(id: string, name: unknown, value: unknown) {
    const entry = this.entries.get(id);
    if (!entry) throw new AgentRunError("Widget inconnu ou fermé.");
    if (typeof name !== "string" || !name.trim() || name.length > 64) throw new AgentRunError("Nom d'événement de 64 caractères au plus requis.");
    jsonChars(value, "Valeur d'événement", WIDGET_EVENT_CHARS);
    const event: WidgetEvent = { name: name.trim(), value: value === undefined ? null : value, at: new Date().toISOString() };
    const waiter = entry.waiters.values().next().value;
    if (waiter) { waiter(event); return; }
    entry.events.push(event);
    if (entry.events.length > MAX_WIDGET_EVENTS) { entry.events.shift(); entry.dropped++; }
    this.unread.add(id);
  }

  close() {
    for (const entry of this.entries.values()) {
      clearTimeout(entry.timer);
      for (const finish of entry.waiters) finish();
    }
    this.entries.clear();
    this.unread.clear();
  }

  private get(id: unknown): Entry {
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (!entry) throw new AgentRunError("Widget inconnu ou fermé.");
    return entry;
  }

  private sendData(entry: Entry) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.sentAt = Date.now();
    const { id, data, version } = entry.state;
    this.emit?.({ op: "data", id, data, version });
  }

  handle(data: Record<string, unknown>, signal: AbortSignal, agentId = "main"): unknown {
    signal.throwIfAborted();
    switch (data.type) {
      case "ui.show": {
        if (!this.emit) throw new AgentRunError("Aucune interface web connectée : les widgets s'affichent dans la GUI (npm run gui).");
        if (this.entries.size >= MAX_WIDGETS) throw new AgentRunError(`${MAX_WIDGETS} widgets ouverts au plus : fermez-en un avec await w.close() ou await ui.close(id) (ids : await ui.list()).`);
        const html = data.html, title = data.title ?? "Widget";
        if (typeof html !== "string" || !html.trim()) throw new AgentRunError("HTML non vide requis.");
        if (typeof title !== "string" || !title.trim() || title.length > 120) throw new AgentRunError("Titre de 120 caractères au plus requis.");
        const dataChars = jsonChars(data.data ?? null, "data", WIDGET_CONTENT_CHARS);
        if (html.length + dataChars > WIDGET_CONTENT_CHARS) throw new AgentRunError(`HTML et data : ${WIDGET_CONTENT_CHARS} caractères au plus ensemble.`);
        const state: WidgetState = { id: `w${++this.next}-${this.suffix}`, agentId, cellId: typeof data.cell === "string" ? data.cell : null, title: title.trim(),
          html, data: data.data ?? null, pinned: data.pin === true, version: 1, createdAt: new Date().toISOString() };
        this.entries.set(state.id, { state, events: [], dropped: 0, waiters: new Set(), sentAt: 0 });
        this.emit({ op: "open", widget: state });
        this.onShown?.({ type: "widget_shown", widgetId: state.id, cellId: state.cellId, title: state.title, htmlChars: html.length, dataChars });
        return { id: state.id, title: state.title };
      }
      case "ui.update": {
        const entry = this.get(data.id);
        const chars = jsonChars(data.data ?? null, "data", WIDGET_CONTENT_CHARS);
        if (entry.state.html.length + chars > WIDGET_CONTENT_CHARS) throw new AgentRunError(`HTML et data : ${WIDGET_CONTENT_CHARS} caractères au plus ensemble.`);
        entry.state.data = data.data ?? null;
        entry.state.version++;
        const wait = entry.sentAt + WIDGET_DATA_INTERVAL_MS - Date.now();
        if (wait <= 0) this.sendData(entry);
        else entry.timer ??= setTimeout(() => this.sendData(entry), wait);
        return entry.state.version;
      }
      case "ui.pin": {
        const entry = this.get(data.id);
        entry.state.pinned = data.on !== false;
        this.emit?.({ op: "pin", id: entry.state.id, pinned: entry.state.pinned });
        return entry.state.pinned;
      }
      case "ui.close": {
        const entry = this.get(data.id);
        clearTimeout(entry.timer);
        for (const finish of entry.waiters) finish();
        this.entries.delete(entry.state.id);
        this.unread.delete(entry.state.id);
        this.emit?.({ op: "close", id: entry.state.id });
        return true;
      }
      case "ui.list": return this.list().map(({ id, title, pinned, version, cellId }) => ({ id, title, pinned, version, cellId, pending: this.entries.get(id)!.events.length }));
      case "ui.read": {
        const entry = this.get(data.id);
        this.unread.delete(entry.state.id);
        const events = entry.events.splice(0), dropped = entry.dropped;
        entry.dropped = 0;
        return { events, dropped };
      }
      case "ui.wait": {
        const entry = this.get(data.id);
        this.unread.delete(entry.state.id);
        const first = entry.events.shift();
        if (first) return first;
        return new Promise<WidgetEvent>((resolve, reject) => {
          const abort = () => finish();
          const finish = (event?: WidgetEvent) => {
            signal.removeEventListener("abort", abort);
            entry.waiters.delete(finish);
            if (event) resolve(event);
            else reject(new AgentRunError("Attente du widget interrompue ou widget fermé."));
          };
          entry.waiters.add(finish);
          signal.addEventListener("abort", abort, { once: true });
        });
      }
    }
    throw new AgentRunError("Opération de widget inconnue.");
  }
}
