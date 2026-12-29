// Client du protocole moteur, sans interface : connexion, reprise par `since`, file d'envoi et accusés.
// Il ne lit ni n'écrit aucun état d'affichage. Socket, horloge et minuteries sont injectables pour les tests.
import { ENGINE_PROTOCOL, SCHEMA_VERSION, parseFrame } from "./frames.ts";
import type { Attachment, PreparedAttachment } from "../../attachments.ts";
import type { Command, ControlRequest, Frame } from "./frames.ts";

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "close" | "error" | "message", listener: (event: { data?: unknown }) => void): void;
}

export type ConnectionStatus =
  | { phase: "connecting"; attempt: number }
  | { phase: "replaying" }
  | { phase: "live" }
  | { phase: "offline"; attempt: number; retryAt: number }
  | { phase: "stopped"; kind: "incompatible" | "closing" | "closed"; reason: string };

/** `uncertain` : la commande est peut-être arrivée au moteur. Le client ne la renvoie jamais de lui-même. */
export type Outcome = { ok: true } | { ok: false; reason: string; uncertain?: boolean };

export interface EngineClientOptions {
  url: string;
  token: string;
  onFrame(frame: Frame): void;
  onStatus(status: ConnectionStatus): void;
  /** Le moteur sert une autre session que celle déjà suivie : l'état accumulé ne vaut plus. */
  onReset?(): void;
  createSocket?(url: string): SocketLike;
  now?(): number;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
  retryDelay?(attempt: number): number;
  handshakeMs?: number;
  ackMs?: number;
}

const OPEN = 1;
export const RETRY_DELAYS = [500, 1000, 2000, 4000, 8000, 15000];
export const OFFLINE = "Offline. The command was not sent.";
export const LOST = "Connection lost before acknowledgment.";
export const UNCONFIRMED = "The engine did not confirm delivery. Check the thread before sending again.";
export const CANCELLED = "Send cancelled.";

interface Draft { text: string; key: string; attachments?: Attachment[] }
interface Pending { command: Command; resolve(outcome: Outcome): void; timer: unknown }
interface Unconfirmed { id: string; resolve(outcome: Outcome): void; seen: boolean }

export interface EngineClient {
  readonly status: ConnectionStatus;
  /** Trames reçues puis écartées : JSON illisible, type inconnu, forme invalide. */
  readonly ignoredFrames: number;
  /** Un message attend la reconnexion pour partir. */
  readonly queued: boolean;
  start(): void;
  /** Lance un tour. Hors ligne, le message attend la reconnexion (un seul à la fois). */
  send(text: string, attachments?: PreparedAttachment[]): Promise<Outcome>;
  steer(text: string): Promise<Outcome>;
  answer(question: string, text: string): Promise<Outcome>;
  /** POC des widgets : événement `octave.emit`, remis au Python du principal. `gesture` : il suit un geste dans le cadre. */
  widgetEvent(widget: string, name: string, value: unknown, gesture?: boolean): Promise<Outcome>;
  background(agentId: string, cellId: string): Promise<Outcome>;
  interrupt(): Promise<Outcome>;
  /** Commande de réglage : envoyée seulement en direct, jamais mise en attente ni renvoyée. */
  request(command: ControlRequest): Promise<Outcome>;
  /** Retire le message en attente de reconnexion et le rend à l'appelant. */
  unqueue(): string | undefined;
  retryNow(): void;
  close(): void;
}

export function createEngineClient(options: EngineClientOptions): EngineClient {
  const createSocket = options.createSocket ?? (url => new WebSocket(url) as unknown as SocketLike);
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const retryDelay = options.retryDelay ?? (attempt => RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length) - 1] ?? 500);
  const handshakeMs = options.handshakeMs ?? 5000, ackMs = options.ackMs ?? 10000;

  let status: ConnectionStatus = { phase: "connecting", attempt: 0 };
  let socket: SocketLike | undefined, timer: unknown;
  let seq = 0, attempt = 0, nextId = 0, ignored = 0;
  let sessionId: string | undefined, greeted = false, started = false, finished = false;
  const results = new Set<string>();
  const pending = new Map<string, Pending>();
  let queued: Draft & { resolve(outcome: Outcome): void } | undefined;
  let unconfirmed: Unconfirmed[] = [];
  // Même onglet après rechargement ou reprise. Le brouillon incertain ne part que sur envoi explicite.
  const drafts = new Map<string, Map<string, string>>();
  let lineageId: string | undefined;
  function draftsFor(lineage: string) {
    const key = "octave:envois:" + lineage;
    let items = drafts.get(lineage);
    if (!items) {
      items = new Map();
      drafts.set(lineage, items);
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) ?? "[]");
        if (Array.isArray(saved)) for (const pair of saved) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") items.set(pair[0], pair[1]);
        }
      } catch { /* Stockage facultatif. */ }
    }
    const save = () => {
      try {
        if (items.size) sessionStorage.setItem(key, JSON.stringify([...items]));
        else sessionStorage.removeItem(key);
      } catch { /* Reste en mémoire. */ }
    };
    return { items, save };
  }

  function setStatus(next: ConnectionStatus): void {
    status = next;
    try { options.onStatus(next); } catch { /* Un observateur en panne ne coupe pas la connexion. */ }
  }
  function deliver(frame: Frame): void {
    try { options.onFrame(frame); } catch { ignored++; }
  }

  function connect(): void {
    if (finished) return;
    clearTimer(timer);
    greeted = false;
    setStatus({ phase: "connecting", attempt });
    let url: string;
    try {
      const target = new URL(options.url);
      target.searchParams.set("token", options.token);
      if (seq) target.searchParams.set("since", String(seq));
      url = target.toString();
    } catch { stop("closed", "Invalid engine address."); return; }
    let current: SocketLike;
    try { current = socket = createSocket(url); }
    catch { socket = undefined; disconnected(); return; }
    // Le délai couvre l'ouverture et la relecture jusqu'à hello : un moteur muet ne bloque pas l'interface.
    timer = setTimer(() => { if (socket === current && !greeted) drop(current); }, handshakeMs);
    current.addEventListener("message", event => { if (socket === current && !finished) receive(current, event.data); });
    current.addEventListener("close", () => { if (socket === current) { socket = undefined; disconnected(); } });
    current.addEventListener("error", () => { /* Le navigateur enchaîne toujours avec close. */ });
  }

  function drop(current: SocketLike): void {
    if (socket !== current) return;
    socket = undefined;
    try { current.close(); } catch { /* Déjà fermé. */ }
    disconnected();
  }

  function disconnected(): void {
    if (finished || status.phase === "stopped") return;
    clearTimer(timer);
    for (const [id, entry] of pending) {
      clearTimer(entry.timer);
      pending.delete(id);
      // Un envoi sans accusé a peut-être lancé un tour : la relecture le dira. Les autres commandes n'ont de sens que sur l'instant.
      if (entry.command.type === "send" || entry.command.type === "send_files") unconfirmed.push({ id: entry.command.id, resolve: entry.resolve, seen: false });
      else entry.resolve({ ok: false, reason: LOST, uncertain: true });
    }
    attempt++;
    const delay = retryDelay(attempt);
    setStatus({ phase: "offline", attempt, retryAt: now() + delay });
    timer = setTimer(connect, delay);
  }

  function stop(kind: "incompatible" | "closing" | "closed", reason: string): void {
    clearTimer(timer);
    const current = socket;
    socket = undefined;
    try { current?.close(); } catch { /* Déjà fermé. */ }
    for (const entry of pending.values()) { clearTimer(entry.timer); entry.resolve({ ok: false, reason: LOST, uncertain: true }); }
    pending.clear();
    for (const entry of unconfirmed) entry.resolve({ ok: false, reason: UNCONFIRMED, uncertain: true });
    unconfirmed = [];
    // Plus aucun essai automatique : un message en attente ne partirait jamais, il est rendu à l'appelant.
    queued?.resolve({ ok: false, reason: OFFLINE });
    queued = undefined;
    setStatus({ phase: "stopped", kind, reason });
  }

  function receive(current: SocketLike, data: unknown): void {
    const frame = typeof data === "string" ? parseFrame(data) : undefined;
    if (!frame) { ignored++; return; }
    if (frame.type === "hello") {
      if (frame.protocol !== ENGINE_PROTOCOL || frame.schemaVersion !== SCHEMA_VERSION) {
        stop("incompatible", "The engine protocol version is incompatible with this interface.");
        return;
      }
      if (sessionId !== undefined && sessionId !== frame.sessionId) {
        // Le curseur envoyé appartenait à l'ancienne session : on repart de zéro sur une connexion neuve.
        sessionId = frame.sessionId;
        if (queued?.attachments) {
          queued.resolve({ ok: false, reason: "Session changed. Attachments were not sent." });
          queued = undefined;
        }
        lineageId = undefined;
        seq = 0;
        results.clear();
        for (const entry of unconfirmed) entry.resolve({ ok: false, reason: UNCONFIRMED, uncertain: true });
        unconfirmed = [];
        try { options.onReset?.(); } catch { /* Voir setStatus. */ }
        socket = undefined;
        try { current.close(); } catch { /* Déjà fermé. */ }
        connect();
        return;
      }
      sessionId = frame.sessionId;
      greeted = true;
      clearTimer(timer);
      setStatus({ phase: "replaying" });
      deliver(frame);
      return;
    }
    if (!greeted) { ignored++; return; }
    switch (frame.type) {
      case "event":
        if (frame.event.seq <= seq) return;
        seq = frame.event.seq;
        if (frame.event.type === "session_resumed") {
          const root = frame.event.data.lineageId ?? frame.event.data.from;
          if (typeof root === "string") lineageId = root;
        }
        if (frame.event.type === "request_accepted") {
          const id = frame.event.data.requestId;
          const match = unconfirmed.find(entry => entry.id === id);
          if (match) match.seen = true;
          if (typeof id === "string") {
            const entry = pending.get(id);
            if (entry?.command.type === "send" || entry?.command.type === "send_files") {
              clearTimer(entry.timer);
              pending.delete(id);
              entry.resolve({ ok: true });
            }
            // Le texte est arrivé : envoyé de nouveau, il est une autre demande.
            const { items, save } = draftsFor(lineageId ?? sessionId!);
            for (const [text, kept] of items) if (kept === id) {
              items.delete(text);
              save();
              // Remis en file faute de confirmation, il vient de l'avoir : le laisser partir lancerait un second tour.
              if (!match && queued?.key === text) { queued.resolve({ ok: true }); queued = undefined; }
            }
          }
        }
        break;
      case "result":
        if (results.has(frame.turnId)) return;
        results.add(frame.turnId);
        break;
      case "live":
        attempt = 0;
        setStatus({ phase: "live" });
        deliver(frame);
        settleUnconfirmed();
        flush();
        return;
      case "ack": {
        const entry = pending.get(frame.id);
        if (entry) {
          pending.delete(frame.id);
          clearTimer(entry.timer);
          entry.resolve(frame.ok ? { ok: true } : { ok: false, reason: frame.reason ?? "Command rejected." });
        }
        break;
      }
      case "closing":
        deliver(frame);
        stop("closing", frame.reason);
        return;
    }
    deliver(frame);
  }

  function settleUnconfirmed(): void {
    for (const entry of unconfirmed) entry.resolve(entry.seen ? { ok: true } : { ok: false, reason: UNCONFIRMED, uncertain: true });
    unconfirmed = [];
  }

  function transmit(command: Command, resolve: (outcome: Outcome) => void): void {
    const current = socket;
    try {
      if (!current || current.readyState !== OPEN) throw new Error("closed");
      current.send(JSON.stringify(command));
    } catch { resolve({ ok: false, reason: OFFLINE }); return; }
    // Installing the optional embedding model may take up to 25 minutes on the host.
    // Une branche a 60 s dans le moteur, qui accuse à la fin : son refus doit arriver avant ce délai.
    const timeout = command.type === "set_discovery" && command.enabled ? 30 * 60_000
      : command.type === "branch_settle" || command.type === "branch_diff" ? 65_000 : ackMs;
    const entry: Pending = { command, resolve, timer: setTimer(() => {
      if (pending.get(command.id) !== entry) return;
      pending.delete(command.id);
      resolve({ ok: false, reason: UNCONFIRMED, uncertain: true });
    }, timeout) };
    pending.set(command.id, entry);
  }
  function submit({ text, key, attachments }: Draft, resolve: (outcome: Outcome) => void) {
    const { items, save } = draftsFor(lineageId ?? sessionId!);
    const id = items.get(key) ?? crypto.randomUUID();
    if (pending.has(id)) { resolve({ ok: false, reason: "Sending." }); return; }
    items.set(key, id);
    save();
    transmit(attachments ? { type: "send_files", id, text, attachments } : { type: "send", id, text }, outcome => {
      if (items.get(key) === id && outcome.ok) {
        items.delete(key);
        save();
      }
      resolve(outcome);
    });
  }

  function flush(): void {
    const next = queued;
    if (!next || status.phase !== "live") return;
    queued = undefined;
    submit(next, next.resolve);
  }
  function immediate(build: (id: string) => Command): Promise<Outcome> {
    if (finished || status.phase !== "live") return Promise.resolve({ ok: false, reason: OFFLINE });
    return new Promise(resolve => transmit(build(`c${++nextId}`), resolve));
  }

  return {
    get status() { return status; },
    get ignoredFrames() { return ignored; },
    get queued() { return queued !== undefined; },
    start() {
      if (started || finished) return;
      started = true;
      connect();
    },
    send(text, attachments) {
      // Match the ordered bundle without putting file names or bytes in sessionStorage.
      const key = attachments?.length ? "\0files:" + JSON.stringify([text, ...attachments.map(file => file.digest)])
        : text.startsWith("\0") ? "\0" + text : text;
      const draft: Draft = { text, key };
      if (attachments?.length) draft.attachments = attachments.map(({ name, data }) => ({ name, data }));
      if (finished || status.phase === "stopped") return Promise.resolve({ ok: false, reason: OFFLINE });
      if (status.phase === "live") return new Promise(resolve => submit(draft, resolve));
      if (queued) return Promise.resolve({ ok: false, reason: "A message is already waiting for reconnection." });
      return new Promise(resolve => { queued = { ...draft, resolve }; });
    },
    steer: text => immediate(id => ({ type: "steer", id, text })),
    answer: (question, text) => immediate(id => ({ type: "answer", id, question, text })),
    widgetEvent: (widget, name, value, gesture) => immediate(id => ({ type: "widget_event", id, widget, name, value, ...(gesture ? { gesture: true as const } : {}) })),
    background: (agentId, cellId) => immediate(id => ({ type: "background", id, agentId, cellId })),
    interrupt: () => immediate(id => ({ type: "interrupt", id })),
    request: command => immediate(id => ({ ...command, id }) as Command),
    unqueue() {
      const next = queued;
      queued = undefined;
      next?.resolve({ ok: false, reason: CANCELLED });
      return next?.text;
    },
    retryNow() {
      // Après un arrêt définitif, rien à réessayer : un moteur relancé change de port et de jeton.
      if (finished || !started || status.phase !== "offline") return;
      connect();
    },
    close() {
      if (finished) return;
      finished = true;
      clearTimer(timer);
      const current = socket;
      socket = undefined;
      try { current?.close(); } catch { /* Déjà fermé. */ }
      for (const entry of pending.values()) { clearTimer(entry.timer); entry.resolve({ ok: false, reason: LOST, uncertain: true }); }
      pending.clear();
      for (const entry of unconfirmed) entry.resolve({ ok: false, reason: UNCONFIRMED, uncertain: true });
      unconfirmed = [];
      queued?.resolve({ ok: false, reason: OFFLINE });
      queued = undefined;
    },
  };
}
