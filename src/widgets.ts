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
/** Widget sauvegardé : son état et les noms de ses réveils et gestionnaires actifs, jamais leur contenu. */
export interface SavedWidget extends WidgetState {
  wake: string[];
  handlers: string[];
}
export type WidgetFrame =
  | { op: "open"; widget: WidgetState }
  | { op: "data"; id: string; data: unknown; version: number }
  | { op: "pin"; id: string; pinned: boolean }
  | { op: "close"; id: string };
export interface WidgetEvent { name: string; value: unknown; at: string }
/** Réveil demandé par des widgets : le texte du tour, venu de l'hôte, et ses ids et compteurs. Jamais un nom ni une valeur d'événement. */
export interface WidgetWake { text: string; widgets: { id: string; events: number }[] }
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
/** Délai avant un tour réveillé : une rafale de clics y entre tout entière. */
export const WIDGET_WAKE_SETTLE_MS = 250;
/** Intervalle minimal entre deux tours réveillés, plus long que l'activation d'un geste dans le navigateur (5 s). */
export const WIDGET_WAKE_INTERVAL_MS = 10_000;

/** Gestionnaire Python d'un widget (`w.on`) : il prend ses noms d'événement, même hors tour, et les traite sans le modèle. */
interface Listener {
  /** Noms pris ; `*` prend tout événement. */
  names: Set<string>;
  inbox: WidgetEvent[];
  waiter?: (event?: WidgetEvent) => void;
  /** Un événement a été remis à cette écoute et le `ui.next` suivant n'est pas encore arrivé. */
  busy: boolean;
}
interface Entry {
  state: WidgetState;
  events: WidgetEvent[];
  dropped: number;
  /** Cellules prévenues dès qu'un événement est en file. Aucune ne le prend par là : voir `ui.take`. */
  waiters: Set<(ready?: true) => void>;
  listener?: Listener;
  /** Noms qui réveillent l'agent (`*` : tous), choisis par lui. Vide : aucun clic ne le réveille. */
  wake: Set<string>;
  /** Échecs du gestionnaire depuis le dernier avis : nom d'événement → type d'erreur et compte. */
  faults: Map<string, { error: string; count: number }>;
  /** Événements perdus depuis le dernier avis parce que la file du gestionnaire était pleine. */
  overflow: number;
  timer?: ReturnType<typeof setTimeout>;
  sentAt: number;
}

/** Liste de noms d'événement envoyée par Python (`ui.listen`, `ui.wake`, `ui.show`). */
function eventNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 64 || value.some(name => typeof name !== "string" || !name.trim() || name.length > 64)) {
    throw new AgentRunError("Expected a list of up to 64 event names of up to 64 characters each.");
  }
  return value.map(name => (name as string).trim());
}

function jsonChars(value: unknown, what: string, max: number): number {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { throw new AgentRunError(`${what}: expected a JSON value.`); }
  const chars = text?.length ?? 4;
  if (chars > max) throw new AgentRunError(`${what}: maximum of ${max} JSON characters.`);
  return chars;
}

/** Widgets du principal : surfaces HTML isolées que la page affiche. Ils survivent au tour et sont sauvegardés avec la session pour être rouverts à la reprise. */
export class WidgetBoard {
  private next = 0;
  /** Les identifiants d'un autre moteur (reprise) ne se confondent pas avec ceux-ci dans le fil d'une page. */
  private readonly suffix = randomUUID().slice(0, 4);
  private readonly entries = new Map<string, Entry>();
  private readonly unread = new Set<string>();
  /** Widgets dont l'écoute a été arrêtée pendant qu'un gestionnaire tournait : occupés jusqu'à `ui.idle`. */
  private readonly draining = new Set<string>();
  /** Widgets dont un clic attend le réveil de l'agent, avec les noms de ces clics : sous-ensemble de `unread`. */
  private readonly woken = new Map<string, Set<string>>();
  private readonly watchers = new Set<() => void>();
  private emit?: (frame: WidgetFrame) => void;
  private wake?: () => void;
  private deliveryHolds = 0;
  /** Dernier avis donné : widgets annoncés et autres lignes, puis celles à redire. */
  private given: { pending: string[]; lines: string[] } = { pending: [], lines: [] };
  private readonly returned: string[] = [];
  /** Dernier rappel du modèle dû à un clic, au repos ou pendant un tour. */
  private lastWake = -Infinity;
  private readonly onShown?: (event: WidgetShown) => void;
  private readonly onWake?: () => void;
  constructor(onShown?: (event: WidgetShown) => void, onWake?: () => void) { this.onShown = onShown; this.onWake = onWake; }

  /**
   * Une interface capable d'afficher des widgets se branche ici ; sans elle, `ui.show` refuse.
   * `wake` : appelé quand un clic demande le réveil de l'agent ; le moteur décide s'il ouvre un tour.
   */
  connect(emit: (frame: WidgetFrame) => void, wake?: () => void) { this.emit = emit; this.wake = wake; }

  /**
   * Appelé après toute opération qui change les widgets ouverts, quand un événement arrive pour un gestionnaire, et quand
   * un gestionnaire a fini : ce qu'il a changé dans Python après une copie, même sans toucher au widget, reste à sauver.
   */
  watch(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => { this.watchers.delete(fn); };
  }

  private changed() {
    for (const fn of [...this.watchers]) {
      try { fn(); } catch { /* Un observateur ne casse pas l'opération du widget. */ }
    }
  }

  get mode(): "off" | "display" | "wake" { return !this.emit ? "off" : this.wake ? "wake" : "display"; }

  get hasUnread() { return this.unread.size > 0; }

  /** Un gestionnaire a reçu un événement et n'a pas encore redemandé le suivant. */
  get handlerBusy(): boolean {
    if (this.draining.size) return true;
    for (const entry of this.entries.values()) if (entry.listener?.busy) return true;
    return false;
  }

  /**
   * Retient la remise des événements aux écoutes jusqu'à la fonction rendue : les événements reçus restent en file,
   * dans l'ordre, et sont remis au relâchement.
   */
  holdDeliveries(): () => void {
    this.deliveryHolds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.deliveryHolds = Math.max(0, this.deliveryHolds - 1);
      if (this.deliveryHolds === 0) this.pumpDeliveries();
    };
  }

  private pumpDeliveries() {
    if (this.deliveryHolds > 0) return;
    for (const entry of this.entries.values()) {
      const listener = entry.listener;
      if (!listener?.waiter || !listener.inbox.length) continue;
      const event = listener.inbox.shift()!;
      const waiter = listener.waiter;
      listener.busy = true;
      waiter(event);
    }
  }

  /** Un clic choisi par l'agent attend son réveil : ni gestionnaire, ni cellule, ni avis au modèle ne l'a encore pris. */
  get wakePending() { return this.woken.size > 0; }

  /** Attente avant de rappeler le modèle pour un clic : un délai regroupe la rafale, un intervalle sépare deux rappels. */
  wakeDelay(settle = WIDGET_WAKE_SETTLE_MS, interval = WIDGET_WAKE_INTERVAL_MS): number { return Math.max(settle, this.lastWake + interval - Date.now()); }

  /** Le modèle est rappelé pour les clics en attente : le rappel suivant respectera l'intervalle. */
  markWake() { this.lastWake = Date.now(); }

  /**
   * Prend le réveil en attente pour ouvrir un tour : ses widgets ne s'annoncent plus au modèle, puisque le texte du tour
   * les cite. Leurs événements restent à lire.
   */
  takeWake(): WidgetWake | undefined {
    const widgets = [...this.woken.keys()].flatMap(id => {
      const entry = this.entries.get(id);
      return entry ? [{ id, events: entry.events.length }] : [];
    });
    this.woken.clear();
    if (!widgets.length) return;
    for (const { id } of widgets) this.unread.delete(id);
    const parts = widgets.map(({ id, events }) => `${id} (${events})`).join(", ");
    return { widgets, text: `[Widget wake-up · ${parts} · the user interacted with a widget outside your turn. This is a widget event, not a user message · use w.events() or await w.next_event() on the handle]` };
  }

  /** Renonce au réveil en attente (la personne a interrompu le tour) ; les événements s'annonceront au tour suivant. */
  cancelWake() { this.woken.clear(); }

  /** Un tour réveillé n'a pas démarré : ses widgets s'annonceront au prochain appel du modèle, sans nouveau réveil. */
  announce(ids: readonly string[]) {
    for (const id of ids) if (this.entries.get(id)?.events.length) this.unread.add(id);
  }

  /** Widgets ouverts, pour une page qui se connecte ou revient. */
  list(): WidgetState[] { return [...this.entries.values()].map(entry => entry.state); }

  /** Copie profonde des widgets ouverts, dans l'ordre, avec les noms de réveil et de gestionnaires, pour la reprise. */
  saved(): SavedWidget[] {
    return [...this.entries.values()].map(entry => ({
      ...structuredClone(entry.state),
      wake: [...entry.wake].slice(0, 64),
      handlers: [...entry.listener?.names ?? []].slice(0, 64),
    }));
  }

  /**
   * Réinsère des widgets sauvegardés avec leurs identifiants et leur version.
   * Chaque entrée est validée comme `ui.show` ; une entrée invalide est ignorée et comptée.
   * N'annonce rien à `onShown` : une réouverture n'est pas un nouvel affichage.
   */
  restore(widgets: unknown): { restored: number; ignored: number } {
    let restored = 0, ignored = 0;
    const items = Array.isArray(widgets) ? widgets : [];
    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) { ignored++; continue; }
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || !/^w\d+-[0-9a-f]{4}$/.test(row.id) || this.entries.has(row.id)
        || this.entries.size >= MAX_WIDGETS) { ignored++; continue; }
      if (typeof row.html !== "string" || !row.html.trim()) { ignored++; continue; }
      if (typeof row.title !== "string" || !row.title.trim() || row.title.length > 120) { ignored++; continue; }
      if (typeof row.version !== "number" || !Number.isSafeInteger(row.version) || row.version < 1) { ignored++; continue; }
      const data = row.data ?? null;
      let dataChars: number;
      try { dataChars = jsonChars(data, "data", WIDGET_CONTENT_CHARS); } catch { ignored++; continue; }
      if (row.html.length + dataChars > WIDGET_CONTENT_CHARS) { ignored++; continue; }
      const state: WidgetState = {
        id: row.id,
        agentId: typeof row.agentId === "string" && row.agentId ? row.agentId : "main",
        cellId: typeof row.cellId === "string" ? row.cellId : null,
        title: row.title.trim(),
        html: row.html,
        data,
        pinned: row.pinned === true,
        version: row.version,
        createdAt: typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt)) ? row.createdAt : new Date().toISOString(),
      };
      let wake = new Set<string>();
      if (row.wake !== undefined) {
        try { wake = new Set(eventNames(row.wake)); } catch { wake = new Set(); }
      }
      this.entries.set(state.id, { state, events: [], dropped: 0, waiters: new Set(), wake, faults: new Map(), overflow: 0, sentAt: 0 });
      this.next = Math.max(this.next, Number(/^w(\d+)-/.exec(state.id)![1]));
      this.emit?.({ op: "open", widget: state });
      restored++;
    }
    return { restored, ignored };
  }

  notice(): string | undefined {
    const notices: string[] = this.returned.splice(0), pending = [...this.unread];
    if (this.unread.size) {
      const parts = [...this.unread].map(id => {
        const entry = this.entries.get(id);
        return entry ? `${id} (${entry.events.length})` : id;
      });
      this.unread.clear();
      this.woken.clear();
      notices.unshift(`[Widget event pending · ${parts.join(", ")} · use w.events() or await w.next_event() on the handle. w.on(name, f) handles events independently, even after your turn]`);
    }
    for (const entry of this.entries.values()) {
      if (entry.faults.size) {
        // Les noms viennent de la page : une ligne, bornée, sans crochet ; au-delà de huit, un compte.
        const faults = [...entry.faults];
        const parts = faults.slice(0, MAX_FAULT_NAMES).map(([name, { error, count }]) => `${name}: ${error}${count > 1 ? ` (×${count})` : ""}`);
        if (faults.length > MAX_FAULT_NAMES) parts.push(`${faults.length - MAX_FAULT_NAMES} more`);
        entry.faults.clear();
        notices.push(`[Widget handler failed · ${entry.state.id} · ${parts.join(", ")} · w.errors() provides the traceback]`);
      }
      if (entry.overflow) {
        notices.push(`[Widget handler overflow · ${entry.state.id} · ${entry.overflow} events lost, queue full (${MAX_WIDGET_EVENTS})]`);
        entry.overflow = 0;
      }
    }
    this.given = { pending, lines: pending.length ? notices.slice(1) : notices };
    return notices.length ? notices.join("\n") : undefined;
  }

  /** L'appel qui portait le dernier avis a échoué : le suivant le redit, avec le compte d'événements du moment. */
  returnNotice() {
    this.announce(this.given.pending);
    this.returned.push(...this.given.lines);
  }

  /**
   * Événement venu de la page. Ce n'est pas un message de la personne : l'agent en décide.
   * `gesture` : la page l'a vu suivre un clic ou une touche dans le cadre. Seul un tel événement peut réveiller l'agent.
   */
  deliver(id: string, name: unknown, value: unknown, gesture = false) {
    const entry = this.entries.get(id);
    if (!entry) throw new AgentRunError("Unknown or closed widget.");
    if (typeof name !== "string" || !name.trim() || name.length > 64) throw new AgentRunError("Event name required, up to 64 characters.");
    jsonChars(value, "Event value", WIDGET_EVENT_CHARS);
    const event: WidgetEvent = { name: name.trim(), value: value === undefined ? null : value, at: new Date().toISOString() };
    const listener = entry.listener;
    if (listener && (listener.names.has(event.name) || listener.names.has("*"))) {
      // Pris par le gestionnaire Python : traité dans l'ordre, sans attendre le tour, et jamais annoncé au modèle.
      if (listener.waiter && this.deliveryHolds === 0 && listener.inbox.length === 0) {
        listener.busy = true;
        listener.waiter(event);
        this.changed();
        return;
      }
      listener.inbox.push(event);
      if (listener.inbox.length > MAX_WIDGET_EVENTS) { listener.inbox.shift(); entry.overflow++; }
      this.changed();
      return;
    }
    // Une cellule qui attend le lira : pas de réveil. L'avis reste dû, au cas où elle rendrait une autre source.
    const awaited = entry.waiters.size > 0;
    this.queue(entry, [event]);
    if (awaited) return;
    // Une minuterie (`emit` sans geste) ne réveille jamais l'agent : chaque tour réveillé suit un geste de la personne.
    if (gesture && (entry.wake.has(event.name) || entry.wake.has("*"))) {
      const names = this.woken.get(id) ?? new Set<string>();
      this.woken.set(id, names.add(event.name));
      this.wake?.();
      this.onWake?.();
    }
  }

  close() {
    for (const entry of this.entries.values()) {
      clearTimeout(entry.timer);
      for (const finish of entry.waiters) finish();
      entry.listener?.waiter?.();
    }
    this.entries.clear();
    this.unread.clear();
    this.woken.clear();
  }

  private get(id: unknown): Entry {
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (!entry) throw new AgentRunError("Unknown or closed widget.");
    return entry;
  }

  private queue(entry: Entry, events: WidgetEvent[]) {
    if (!events.length) return;
    entry.events.push(...events);
    while (entry.events.length > MAX_WIDGET_EVENTS) { entry.events.shift(); entry.dropped++; }
    this.unread.add(entry.state.id);
    for (const finish of entry.waiters) finish(true);
  }

  /** Arrête le gestionnaire : son attente échoue, et les événements qu'il n'a pas pris reviennent à l'agent. */
  private stopListening(entry: Entry) {
    const listener = entry.listener;
    if (!listener) return;
    entry.listener = undefined;
    // Arrêtée pendant qu'un gestionnaire tourne (w.off ou w.close dans le gestionnaire) : il reste occupé jusqu'à `ui.idle`.
    if (listener.busy) this.draining.add(entry.state.id);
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
        if (!this.emit) throw new AgentRunError("No web interface connected. Widgets are available in the GUI (npm run gui).");
        if (this.entries.size >= MAX_WIDGETS) throw new AgentRunError(`Up to ${MAX_WIDGETS} widgets can be open. Close one with await w.close() or await ui.close(id) (IDs: await ui.list()).`);
        const html = data.html, title = data.title ?? "Widget";
        if (typeof html !== "string" || !html.trim()) throw new AgentRunError("Nonempty HTML required.");
        if (typeof title !== "string" || !title.trim() || title.length > 120) throw new AgentRunError("Title required, up to 120 characters.");
        const dataChars = jsonChars(data.data ?? null, "data", WIDGET_CONTENT_CHARS);
        if (html.length + dataChars > WIDGET_CONTENT_CHARS) throw new AgentRunError(`HTML and data can total up to ${WIDGET_CONTENT_CHARS} characters.`);
        const wake = data.wake === undefined || data.wake === null ? [] : eventNames(data.wake);
        const state: WidgetState = { id: `w${++this.next}-${this.suffix}`, agentId, cellId: typeof data.cell === "string" ? data.cell : null, title: title.trim(),
          html, data: data.data ?? null, pinned: data.pin === true, version: 1, createdAt: new Date().toISOString() };
        this.entries.set(state.id, { state, events: [], dropped: 0, waiters: new Set(), wake: new Set(wake), faults: new Map(), overflow: 0, sentAt: 0 });
        this.emit({ op: "open", widget: state });
        this.onShown?.({ type: "widget_shown", widgetId: state.id, cellId: state.cellId, title: state.title, htmlChars: html.length, dataChars });
        this.changed();
        return { id: state.id, title: state.title, wake };
      }
      case "ui.update": {
        const entry = this.get(data.id);
        const chars = jsonChars(data.data ?? null, "data", WIDGET_CONTENT_CHARS);
        if (entry.state.html.length + chars > WIDGET_CONTENT_CHARS) throw new AgentRunError(`HTML and data can total up to ${WIDGET_CONTENT_CHARS} characters.`);
        entry.state.data = data.data ?? null;
        entry.state.version++;
        const wait = entry.sentAt + WIDGET_DATA_INTERVAL_MS - Date.now();
        if (wait <= 0) this.sendData(entry);
        else entry.timer ??= setTimeout(() => this.sendData(entry), wait);
        this.changed();
        return entry.state.version;
      }
      case "ui.pin": {
        const entry = this.get(data.id);
        entry.state.pinned = data.on !== false;
        this.emit?.({ op: "pin", id: entry.state.id, pinned: entry.state.pinned });
        this.changed();
        return entry.state.pinned;
      }
      case "ui.close": {
        const entry = this.get(data.id);
        clearTimeout(entry.timer);
        for (const finish of entry.waiters) finish();
        entry.listener?.waiter?.();
        if (entry.listener?.busy) this.draining.add(entry.state.id);
        this.entries.delete(entry.state.id);
        this.unread.delete(entry.state.id);
        this.woken.delete(entry.state.id);
        this.emit?.({ op: "close", id: entry.state.id });
        this.changed();
        return true;
      }
      case "ui.list": return this.list().map(({ id, title, pinned, version, cellId }) => {
        const entry = this.entries.get(id)!;
        return { id, title, pinned, version, cellId, pending: entry.events.length, handlers: [...entry.listener?.names ?? []], wake: [...entry.wake] };
      });
      case "ui.wake": {
        const entry = this.get(data.id);
        entry.wake = new Set(eventNames(data.names));
        // Un nom retiré ne réveille plus, même pour un clic déjà reçu : ce clic attend le tour suivant, comme les autres.
        const names = this.woken.get(entry.state.id);
        if (names && !entry.wake.has("*")) {
          for (const name of names) if (!entry.wake.has(name)) names.delete(name);
          if (!names.size) this.woken.delete(entry.state.id);
        }
        this.changed();
        return true;
      }
      case "ui.listen": {
        const entry = this.get(data.id);
        const names = eventNames(data.names);
        if (!names.length) { this.stopListening(entry); return true; }
        const listener = entry.listener ??= { names: new Set(), inbox: [], busy: false };
        listener.names = new Set(names);
        // Un nom qui n'est plus pris rend ses événements en file à l'agent.
        const kept = listener.inbox.filter(event => listener.names.has(event.name) || listener.names.has("*"));
        this.queue(entry, listener.inbox.filter(event => !kept.includes(event)));
        listener.inbox = kept;
        return true;
      }
      case "ui.next": {
        const entry = this.get(data.id);
        const listener = entry.listener;
        // Sans écoute, la boucle Python s'arrête et son `ui.idle` termine un éventuel drainage.
        if (!listener) throw new AgentRunError("No handler for this widget. Use w.on(name, f) to register one.");
        // La boucle ne redemande un événement qu'une fois son gestionnaire fini : l'écoute n'est plus en cours de drainage.
        const finished = this.draining.delete(entry.state.id) || listener.busy;
        listener.busy = false;
        if (finished) this.changed();
        const first = this.deliveryHolds > 0 ? undefined : listener.inbox.shift();
        if (first) { listener.busy = true; return first; }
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
            else reject(new AgentRunError("Handler stopped or widget closed."));
          };
          listener.waiter = finish;
          signal.addEventListener("abort", abort, { once: true });
        });
      }
      case "ui.idle": {
        // Fin d'une boucle d'écoute côté Python : son dernier gestionnaire a fini, même si l'écoute était déjà arrêtée.
        if (typeof data.id === "string" && this.draining.delete(data.id)) this.changed();
        return true;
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
        this.woken.delete(entry.state.id);
        const events = entry.events.splice(0), dropped = entry.dropped;
        entry.dropped = 0;
        return { events, dropped };
      }
      case "ui.wait": {
        // Ne prend rien : la réponse peut croiser l'annulation ou le délai de l'attente, l'événement serait perdu.
        const entry = this.get(data.id);
        if (entry.events.length) return true;
        return new Promise<true>((resolve, reject) => {
          const abort = () => finish();
          const finish = (ready?: true) => {
            signal.removeEventListener("abort", abort);
            entry.waiters.delete(finish);
            if (ready) resolve(ready);
            else reject(new AgentRunError("Widget wait interrupted or widget closed."));
          };
          entry.waiters.add(finish);
          signal.addEventListener("abort", abort, { once: true });
        });
      }
      case "ui.take": {
        const entry = this.get(data.id);
        const event = entry.events.shift();
        if (!entry.events.length) { this.unread.delete(entry.state.id); this.woken.delete(entry.state.id); }
        return event ?? null;
      }
    }
    throw new AgentRunError("Unknown widget operation.");
  }
}
