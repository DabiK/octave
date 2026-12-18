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
/** Noms d'événement cités au plus par widget dans l'avis d'échec de ses gestionnaires. */
export const MAX_FAULT_NAMES = 8;
/** Intervalle minimal entre deux trames de donnée d'un même widget : la dernière gagne. */
export const WIDGET_DATA_INTERVAL_MS = 50;

/** Gestionnaire Python d'un widget (`w.on`) : il prend ses noms d'événement, même hors tour, et les traite sans le modèle. */
interface Listener {
  /** Noms pris ; `*` prend tout événement. */
  names: Set<string>;
  inbox: WidgetEvent[];
  waiter?: (event?: WidgetEvent) => void;
}
interface Entry {
  state: WidgetState;
  events: WidgetEvent[];
  dropped: number;
  waiters: Set<(event?: WidgetEvent) => void>;
  listener?: Listener;
  /** Échecs du gestionnaire depuis le dernier avis : nom d'événement → type d'erreur et compte. */
  faults: Map<string, { error: string; count: number }>;
  /** Événements perdus depuis le dernier avis parce que la file du gestionnaire était pleine. */
  overflow: number;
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
    const notices: string[] = [];
    if (this.unread.size) {
      const parts = [...this.unread].map(id => {
        const entry = this.entries.get(id);
        return entry ? `${id} (${entry.events.length})` : id;
      });
      this.unread.clear();
      notices.push(`[Événement de widget en attente · ${parts.join(", ")} · w.events() ou await w.next_event() sur la poignée ; w.on(nom, f) y répond seul, même après ton tour]`);
    }
    for (const entry of this.entries.values()) {
      if (entry.faults.size) {
        // Les noms viennent de la page : une ligne, bornée, sans crochet ; au-delà de huit, un compte.
        const faults = [...entry.faults];
        const parts = faults.slice(0, MAX_FAULT_NAMES).map(([name, { error, count }]) => `${name} : ${error}${count > 1 ? ` (×${count})` : ""}`);
        if (faults.length > MAX_FAULT_NAMES) parts.push(`${faults.length - MAX_FAULT_NAMES} autres`);
        entry.faults.clear();
        notices.push(`[Gestionnaire de widget en échec · ${entry.state.id} · ${parts.join(", ")} · w.errors() donne la trace]`);
      }
      if (entry.overflow) {
        notices.push(`[Gestionnaire de widget débordé · ${entry.state.id} · ${entry.overflow} événements perdus, file pleine (${MAX_WIDGET_EVENTS})]`);
        entry.overflow = 0;
      }
    }
    return notices.length ? notices.join("\n") : undefined;
  }

  /** Événement venu de la page. Ce n'est pas un message de la personne : l'agent en décide. */
  deliver(id: string, name: unknown, value: unknown) {
    const entry = this.entries.get(id);
    if (!entry) throw new AgentRunError("Widget inconnu ou fermé.");
    if (typeof name !== "string" || !name.trim() || name.length > 64) throw new AgentRunError("Nom d'événement de 64 caractères au plus requis.");
    jsonChars(value, "Valeur d'événement", WIDGET_EVENT_CHARS);
    const event: WidgetEvent = { name: name.trim(), value: value === undefined ? null : value, at: new Date().toISOString() };
    const listener = entry.listener;
    if (listener && (listener.names.has(event.name) || listener.names.has("*"))) {
      // Pris par le gestionnaire Python : traité dans l'ordre, sans attendre le tour, et jamais annoncé au modèle.
      if (listener.waiter) { listener.waiter(event); return; }
      listener.inbox.push(event);
      if (listener.inbox.length > MAX_WIDGET_EVENTS) { listener.inbox.shift(); entry.overflow++; }
      return;
    }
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
      entry.listener?.waiter?.();
    }
    this.entries.clear();
    this.unread.clear();
  }

  private get(id: unknown): Entry {
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (!entry) throw new AgentRunError("Widget inconnu ou fermé.");
    return entry;
  }

  private queue(entry: Entry, events: WidgetEvent[]) {
    if (!events.length) return;
    entry.events.push(...events);
    while (entry.events.length > MAX_WIDGET_EVENTS) { entry.events.shift(); entry.dropped++; }
    this.unread.add(entry.state.id);
  }

  /** Arrête le gestionnaire : son attente échoue, et les événements qu'il n'a pas pris reviennent à l'agent. */
  private stopListening(entry: Entry) {
    const listener = entry.listener;
    if (!listener) return;
    entry.listener = undefined;
    listener.waiter?.();
    this.queue(entry, listener.inbox);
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
        this.entries.set(state.id, { state, events: [], dropped: 0, waiters: new Set(), faults: new Map(), overflow: 0, sentAt: 0 });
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
        entry.listener?.waiter?.();
        this.entries.delete(entry.state.id);
        this.unread.delete(entry.state.id);
        this.emit?.({ op: "close", id: entry.state.id });
        return true;
      }
      case "ui.list": return this.list().map(({ id, title, pinned, version, cellId }) => {
        const entry = this.entries.get(id)!;
        return { id, title, pinned, version, cellId, pending: entry.events.length, handlers: [...entry.listener?.names ?? []] };
      });
      case "ui.listen": {
        const entry = this.get(data.id);
        const names = data.names;
        if (!Array.isArray(names) || names.length > 64 || names.some(name => typeof name !== "string" || !name.trim() || name.length > 64)) {
          throw new AgentRunError("Liste de 64 noms d'événement au plus requise, de 64 caractères chacun.");
        }
        if (!names.length) { this.stopListening(entry); return true; }
        const listener = entry.listener ??= { names: new Set(), inbox: [] };
        listener.names = new Set(names.map(name => (name as string).trim()));
        // Un nom qui n'est plus pris rend ses événements en file à l'agent.
        const kept = listener.inbox.filter(event => listener.names.has(event.name) || listener.names.has("*"));
        this.queue(entry, listener.inbox.filter(event => !kept.includes(event)));
        listener.inbox = kept;
        return true;
      }
      case "ui.next": {
        const entry = this.get(data.id);
        const listener = entry.listener;
        if (!listener) throw new AgentRunError("Aucun gestionnaire sur ce widget : w.on(nom, f) en installe un.");
        const first = listener.inbox.shift();
        if (first) return first;
        listener.waiter?.();
        return new Promise<WidgetEvent>((resolve, reject) => {
          // Filet : une écoute abandonnée sans être remplacée (tâche Python annulée, kernel arrêté) ne laisse pas de file
          // sans lecteur ; ce qu'elle aurait pris revient à l'agent.
          const abort = () => {
            const current = listener.waiter === finish;
            finish();
            if (current && entry.listener === listener && this.entries.get(entry.state.id) === entry) this.stopListening(entry);
          };
          const finish = (event?: WidgetEvent) => {
            signal.removeEventListener("abort", abort);
            if (listener.waiter === finish) listener.waiter = undefined;
            if (event) resolve(event);
            else reject(new AgentRunError("Gestionnaire arrêté ou widget fermé."));
          };
          listener.waiter = finish;
          signal.addEventListener("abort", abort, { once: true });
        });
      }
      case "ui.fault": {
        const entry = this.get(data.id);
        const name = typeof data.name === "string" ? data.name.replace(/[\s[\]·]+/g, " ").trim().slice(0, 64) || "?" : "?";
        // Un nom de type d'erreur seulement : le message et la trace restent dans le kernel (w.errors()).
        const error = typeof data.error === "string" && /^[A-Za-z_][\w.]{0,63}$/.test(data.error) ? data.error : "Exception";
        const fault = entry.faults.get(name);
        if (fault) { fault.count++; fault.error = error; } else entry.faults.set(name, { error, count: 1 });
        return true;
      }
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
