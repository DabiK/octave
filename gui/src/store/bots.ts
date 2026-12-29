// Bots persistants : la liste suivie par `watch`, et la fiche des bots que la page montre. Un seul store pour toute la fenêtre :
// changer de moteur remplace le client, pas ce que la page sait des bots.
import type { Bot, BotAnswer, BotCall, BotsClient, BotState, CallOf, BotSummary, FreshNotification } from "../protocol/bots.ts";
import type { Subscription } from "./store.ts";

export interface BotsState {
  /** `absent` : ce service ne connaît pas les bots, la page n'en parle pas. */
  phase: "loading" | "ready" | "absent";
  bots: BotSummary[];
  details: Record<string, Bot>;
  /** Pourquoi une fiche n'a pas pu être lue. */
  failures: Record<string, string>;
  /** Le service ne répond plus : la dernière liste reste affichée. */
  error?: string;
  /** Avance à chaque changement connu : les listes propres à une vue se relisent. */
  change: number;
  /** Conversations connues, et leur bot. Un moteur relancé ouvre une nouvelle session : l'ancienne reste à lui. */
  sessions: Record<string, string>;
}

/** Demandes qui ne changent rien : les autres font relire la fiche du bot. */
const READS = new Set<BotCall["action"]>(["list", "watch", "get", "memory", "page", "trace", "activity", "notifications", "open"]);
const RETRY_MS = 1000, MAX_RETRY_MS = 30_000;

/** Nom de ce qui a réveillé un bot. L'identifiant d'un événement commence par celui de son automatisation ou de son objectif. */
export function wakeNamesOf(bot: Bot | undefined): (event: string) => string | undefined {
  return event => {
    const id = event.slice(0, Math.max(0, event.indexOf(":")));
    return bot?.automations.find(item => item.id === id)?.name ?? bot?.goals.find(item => item.id === id)?.title;
  };
}

export interface BotsStore extends Subscription {
  readonly state: BotsState;
  /** Client de la page en cours ; `undefined` sans lanceur. */
  use(client: BotsClient | undefined): void;
  /** Une écriture n'aboutit qu'une fois la fiche relue : la vue montre alors ce que le service a gardé. */
  call<A extends BotCall["action"]>(request: CallOf<A>): Promise<BotAnswer<A>>;
  /** Retient la conversation que le service vient d'ouvrir, sans attendre la prochaine liste. */
  opened(bot: string, sessionId: string): void;
  /** Garde la fiche d'un bot à jour tant qu'une vue la montre. Rend l'arrêt. */
  follow(bot: string): () => void;
  /** Relit la fiche maintenant, et rend son état. */
  refresh(bot: string): Promise<BotState | undefined>;
}

const reason = (cause: unknown) => cause instanceof TypeError ? "Octave is not answering. Check that its window or background service is still open."
  : cause instanceof Error && cause.message ? cause.message : "The bots service is unavailable.";
const statusOf = (cause: unknown) => (cause as { status?: unknown } | null)?.status;

export function createBotsStore(onFresh: (items: FreshNotification[]) => void = () => {}, wait = (ms: number) => new Promise<void>(done => { setTimeout(done, ms); })): BotsStore {
  const state: BotsState = { phase: "loading", bots: [], details: {}, failures: {}, change: 0, sessions: {} };
  const listeners = new Set<() => void>();
  const followed = new Map<string, number>();
  const requests = new Map<string, number>();
  /** Bots que cette page arrête : leur moteur se ferme avant que le service ne les dise arrêtés, et les rouvrir les relancerait. */
  const stopping = new Set<string>();
  const seen = <T extends BotSummary>(bot: T): T => stopping.has(bot.id) ? { ...bot, state: "stopped" } : bot;
  let version = 0, client: BotsClient | undefined, watching: AbortController | undefined;
  const notify = () => {
    version++;
    for (const listener of [...listeners]) { try { listener(); } catch { /* Une vue en panne ne bloque pas les autres. */ } }
  };

  function listed(bots: BotSummary[]): void {
    state.bots = bots.map(seen);
    for (const { id, sessionId } of bots) if (sessionId && state.sessions[sessionId] !== id) state.sessions = { ...state.sessions, [sessionId]: id };
  }

  /** Relit la fiche. Une réponse dépassée par une relecture plus récente est ignorée. */
  async function read(bot: string): Promise<void> {
    if (!client) return;
    const request = (requests.get(bot) ?? 0) + 1;
    requests.set(bot, request);
    try {
      const found = seen((await client.call({ action: "get", bot })).bot);
      if (requests.get(bot) !== request) return;
      state.details = { ...state.details, [bot]: found };
      const { [bot]: _solved, ...failures } = state.failures;
      state.failures = failures;
      // La fiche est plus fraîche que la liste : la barre latérale la suit sans attendre `watch`.
      listed(state.bots.map(item => item.id === bot ? { id: found.id, name: found.name, state: found.state, model: found.model, unread: found.unread, waiting: found.waiting,
        ...(found.problem ? { problem: found.problem } : {}), ...(found.sessionId ? { sessionId: found.sessionId } : {}), ...(found.nextAt ? { nextAt: found.nextAt } : {}) } : item));
    } catch (cause) {
      if (requests.get(bot) !== request) return;
      state.failures = { ...state.failures, [bot]: reason(cause) };
    }
    notify();
  }

  function changed(): void {
    state.change++;
    notify();
    for (const bot of followed.keys()) void read(bot);
  }

  /** Suit le service jusqu'à l'arrêt : une liste, puis des attentes longues. Une panne se réessaie de plus en plus lentement. */
  async function watch(source: BotsClient, stop: AbortSignal): Promise<void> {
    let revision: number | undefined, delay = RETRY_MS;
    while (!stop.aborted) {
      try {
        const reply: Omit<BotAnswer<"watch">, "fresh"> & { fresh?: FreshNotification[] } = revision === undefined
          ? await source.call({ action: "list" }, stop) : await source.call({ action: "watch", revision }, stop);
        if (stop.aborted) return;
        const moved = revision !== reply.revision || state.error !== undefined;
        revision = reply.revision;
        delay = RETRY_MS;
        state.error = undefined;
        state.phase = "ready";
        listed(reply.bots);
        if (moved) changed();
        if (reply.fresh?.length) onFresh(reply.fresh);
      } catch (cause) {
        if (stop.aborted) return;
        // Un service d'une version antérieure n'a pas cette adresse : ne pas insister.
        if (state.phase !== "ready" && (statusOf(cause) === 404 || statusOf(cause) === 405)) { state.phase = "absent"; notify(); return; }
        state.error = reason(cause);
        revision = undefined;
        notify();
        await wait(delay);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      }
    }
  }

  return {
    state,
    get version() { return version; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    use(next) {
      watching?.abort();
      client = next;
      if (!next) { state.phase = "absent"; notify(); return; }
      if (state.phase === "absent") state.phase = "loading";
      watching = new AbortController();
      void watch(next, watching.signal);
    },
    async call(request) {
      if (!client) throw new Error("Bots are available when Octave runs with the launcher.");
      let answer;
      const halted = request.action === "stop" && "bot" in request ? request.bot : undefined;
      if (halted) { stopping.add(halted); listed(state.bots); notify(); }
      try { answer = await client.call(request); }
      catch (cause) { throw cause instanceof TypeError ? new Error(reason(cause)) : cause; }
      finally { if (halted) { stopping.delete(halted); if (!answer) void read(halted); } }
      if (READS.has(request.action)) return answer;
      state.change++;
      const bot = "bot" in request ? request.bot : undefined;
      if (request.action === "remove" && bot) {
        requests.set(bot, (requests.get(bot) ?? 0) + 1);
        const { [bot]: _removed, ...details } = state.details;
        state.details = details;
        state.bots = state.bots.filter(item => item.id !== bot);
        notify();
      } else if (bot) await read(bot);
      else {
        const created = (answer as { bot?: Bot }).bot;
        if (created) {
          state.details = { ...state.details, [created.id]: created };
          if (!state.bots.some(item => item.id === created.id)) listed([...state.bots, created]);
        }
        notify();
      }
      return answer;
    },
    opened(bot, sessionId) { if (state.sessions[sessionId] !== bot) { state.sessions = { ...state.sessions, [sessionId]: bot }; notify(); } },
    async refresh(bot) { await read(bot); return state.bots.find(item => item.id === bot)?.state; },
    follow(bot) {
      followed.set(bot, (followed.get(bot) ?? 0) + 1);
      void read(bot);
      return () => {
        const left = (followed.get(bot) ?? 1) - 1;
        if (left) followed.set(bot, left); else followed.delete(bot);
      };
    },
  };
}
