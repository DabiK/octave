import { bundleId, saveAttachments, type Attachment } from "../attachments.ts";
import type { BtwFork } from "../btw.ts";
import type { BtwItem } from "./protocol.ts";
import { MAX_CELL_CHARS } from "../python-runtime.ts";
import type { UserEvent } from "../user-channel.ts";
import type { WidgetFrame, WidgetWake } from "../widgets.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AgentRunError, TURN_INTERRUPTED } from "../agent-run.ts";
import type { Receipt } from "../execution-store.ts";
import type { InboxEvent } from "../event-inbox.ts";
import { eventPrompt } from "../session-events.ts";
import type { AgentSession } from "../session.ts";
import { SESSION_ID_PATTERN } from "../session-log.ts";
import type { SessionLog } from "../session-log.ts";
import { EngineLiveRelay, wireCopy } from "./live-relay.ts";
import { StepTitles } from "./step-titles.ts";
import { CellImages } from "./cell-images.ts";
import type { ReplImages } from "../repl-images.ts";
import { ENGINE_PROTOCOL, parseCommand } from "./protocol.ts";
import type { Coordination, EngineActivity, EngineBranches, EngineMessage, EngineResult } from "./protocol.ts";
import type { TaskResult } from "../task-result.ts";
import { selectProvider, type EngineControl } from "./control.ts";
import type { ContextBreakdown } from "../context-breakdown.ts";
import type { ProviderUsage } from "../provider-usage.ts";
import type { EnginePythons } from "./pythons.ts";
import type { EngineControlCommand } from "./protocol.ts";

export interface EnginePeer {
  readonly replayJsonl?: boolean;
  send(json: string): void;
  close(code: number, reason: string): void;
  buffered(): number;
}
type EngineSession = Pick<AgentSession, "runTurn" | "interrupt" | "closed"> & Partial<Pick<AgentSession, "result" | "background" | "steer" | "user" | "admit" | "widgets" | "compact" | "openBtw" | "btwInbox" | "events">>;
/** Ce qui ouvre un tour sans message de la personne. */
type TurnWake = "btw" | { event: InboxEvent } | WidgetWake;
interface HubOptions {
  /** Reprise pour un envoi : laisser la priorité à sa première demande explicite. */
  deferWakes?: boolean;
  currentLink?(link: string, association: number): boolean;
  maxBufferedBytes?: number; signal?: AbortSignal; unavailableReason?: string;
  /** Délai avant un tour réveillé par un widget, et intervalle minimal entre deux tels tours. Réglables pour les tests. */
  wakeSettleMs?: number; wakeIntervalMs?: number;
  /** Intervalle entre deux lectures des échéances et de la boîte d'événements. Réglable pour les tests. */
  eventPollMs?: number;
}

/** Au-delà, le diff d'une branche arrive coupé à la page : la trame reste bien sous le seuil du client lent (1 Mio). */
export const BRANCH_DIFF_BYTES = 256 * 1024;
/** Même seuil pour la liste des échéances : au-delà, chaque texte arrive coupé à la page. */
const SCHEDULES_TEXT_CHARS = 1000, MAX_TAKEN = 200;

export class EngineHub {
  /** Seuls les messages explicitement transmis survivent dans le fil principal, en mémoire. */
  private readonly btwDeliveries = new Map<string, { seq: number; reply: boolean; frame: Extract<EngineMessage, { type: "btw_delivery" }> }>();
  private btw?: { chat: string; fork: BtwFork; busy: boolean; items: BtwItem[] };
  /** `replay` : part de la file due à la relecture. Un client sain finit de la lire ; seul ce qui s'y ajoute est un retard. */
  private readonly peers = new Map<EnginePeer, { generation: number; replay: number }>();
  private peerGeneration = 0;
  private readonly results = new Map<number, EngineResult[]>();
  private readonly unsubscribe: () => void;
  private readonly maxBufferedBytes: number;
  private session?: EngineSession;
  private readonly log: SessionLog;
  private readonly options: HubOptions;
  private unavailableReason?: string;
  /** Commandes reçues pendant une relecture de l'accès, dans leur ordre : un changement de modèle ou un arrêt ne double pas le message qui l'attend. */
  private held?: [EnginePeer, string][];
  private readonly relay: EngineLiveRelay;
  private readonly stepTitles: StepTitles;
  private readonly cellImages: CellImages;
  private pending?: Promise<void>;
  /** Dernières corrections et réponses acceptées. */
  private readonly taken = new Set<string>();
  private command?: { id: string; text: string; bundle?: string; attachments?: Attachment[]; receipt?: Receipt };
  private turnId?: string;
  /** Présent tant qu'un tour demandé attend la fin d'une inspection : la session ne le connaît pas encore, l'arrêt passe par ici. */
  private waiting?: AbortController;
  private closing?: string;
  private control?: EngineControl;
  private preparation?: { abort: AbortController; progress?: EngineMessage };
  /** Un seul essai de VM à la fois par moteur : deux onglets ou un double clic n'en lancent pas deux. */
  private sandboxTesting = false;
  private discoveryPending = false;
  private selecting = false;
  private credentialChanges = 0;
  private readonly diagnosticSignal: AbortSignal;
  private readonly diagnostics = new AbortController();
  private pythons?: EnginePythons;
  /** Clients qui suivent des variables en direct : par agent, l'identifiant de leur abonnement. */
  private readonly watchers = new Map<EnginePeer, Map<string, string>>();
  private coordination?: () => Coordination;
  private context?: () => ContextBreakdown;
  private providerUsage?: () => ProviderUsage | Promise<ProviderUsage>;
  private branchSource?: EngineBranches;
  /** `shown` : ce qu'un client arrivé en cours de connexion doit revoir pour la suivre ou l'annuler. */
  private login?: { provider: string; abort: AbortController; input?: (text: string) => void; shown: Map<string, EngineMessage> };
  /** Attente du prochain tour réveillé par un widget. */
  private wakeTimer?: ReturnType<typeof setTimeout>;
  private deferWakes: boolean;

  constructor(session: EngineSession | undefined, log: SessionLog, options: HubOptions = {}) {
    this.log = log;
    this.options = options;
    this.deferWakes = !!options.deferWakes;
    this.diagnosticSignal = options.signal ? AbortSignal.any([options.signal, this.diagnostics.signal]) : this.diagnostics.signal;
    if (session) this.bindSession(session, options.unavailableReason);
    else this.unavailableReason = options.unavailableReason;
    this.maxBufferedBytes = options.maxBufferedBytes ?? 1024 * 1024;
    this.stepTitles = new StepTitles(log);
    this.cellImages = new CellImages(log, frame => this.broadcast(frame));
    this.relay = new EngineLiveRelay(text => log.mask(text), () => {
      if (!this.peers.size) return;
      const generation = this.peerGeneration;
      return message => this.broadcast(message, generation);
    }, this.stepTitles.observe);
    this.unsubscribe = log.subscribe(event => {
      if (this.pending && this.turnId === undefined && event.type === "turn_started" && event.agentId === "main" && event.turnId) {
        this.turnId = event.turnId;
        if (this.command?.receipt) this.command.receipt.turnId = event.turnId;
      }
      this.broadcast({ type: "event", event });
      // Un autre moteur peut avoir changé la connexion entre les tours. Ici aucun `configure` ne republiera les limites.
      if (this.pending && event.type === "agent_configured" && event.agentId === "main") void this.publishSettings().catch(() => {});
    });
  }

  bindSession(session: EngineSession, unavailableReason?: string): void {
    if (session !== this.session) {
      this.session?.btwInbox?.connect(undefined);
      this.session?.events?.connect();
      this.btwDeliveries.clear();
      this.closeBtw();
    }
    this.session = session;
    this.unavailableReason = unavailableReason;
    session.btwInbox?.connect(({ chat, noteId, text, reply }, status) => {
      const current = this.btw;
      const masked = this.log.mask(text);
      if (current?.chat === chat) {
        if (status === "queued") {
          const item: BtwItem = { role: "queued", noteId, text: masked, status };
          current.items.push(item);
          this.broadcast({ type: "btw", chat, busy: current.busy, item });
        } else {
          const item = current.items.find(row => row.noteId === noteId);
          if (item) item.status = status;
        }
      }
      const receipt = { type: "btw_delivery" as const, noteId, text: masked, status };
      this.btwDeliveries.set(noteId, { seq: this.btwDeliveries.get(noteId)?.seq ?? this.log.lastSeq, reply, frame: receipt });
      this.broadcast(receipt);
      if (reply && status === "queued") this.wakeBtw();
    });
    session.user?.connect(event => this.broadcast(this.userFrame(event)), true);
    session.widgets?.connect(frame => this.broadcast(this.widgetFrame(frame)), () => this.wake());
    session.events?.connect(() => this.wakeEvent(), this.options.eventPollMs);
  }

  /** Offre les commandes de réglage aux clients. Sans cet appel, elles sont refusées. */
  bindControl(control: EngineControl): void { this.control = control; }
  /** Offre l'inspection des variables Python aux clients. */
  bindPythons(pythons: EnginePythons): void {
    this.pythons = pythons;
    // Trame éphémère aux seuls abonnés, masquée comme les autres : jamais diffusée, jamais journalisée.
    pythons.watch({
      wanted: agentId => { for (const watched of this.watchers.values()) if (watched.has(agentId)) return true; return false; },
      push: (agentId, snapshot) => {
        for (const [peer, watched] of [...this.watchers]) {
          const request = watched.get(agentId);
          if (request !== undefined && this.peers.has(peer)) this.send(peer, wireCopy({ type: "variables", request, agentId, snapshot, live: true }, text => this.log.mask(text)) as EngineMessage);
        }
      },
    });
  }
  /** Offre la vue de coordination (espaces, lots, droits, messages, rappels) aux clients. */
  bindCoordination(read: () => Coordination): void { this.coordination = read; }
  /** Offre la répartition du contexte du principal : des compteurs, jamais de contenu. */
  bindContext(read: () => ContextBreakdown): void { this.context = read; }
  /** Offre l'analytique du fournisseur : limites vues dans les en-têtes des réponses et consommation par modèle. */
  bindProviderUsage(read: () => ProviderUsage | Promise<ProviderUsage>): void { this.providerUsage = read; }
  /** Offre aux clients le diff des branches isolées, et leur intégration ou abandon. */
  bindBranches(branches: EngineBranches): void { this.branchSource = branches; }

  private branchCommand(peer: EnginePeer, command: Extract<EngineControlCommand, { type: "branches" | "branch_diff" | "branch_settle" }>): void {
    const { id } = command, source = this.branchSource, mask = (text: string) => this.log.mask(text);
    const refuse = (reason: string) => { if (this.peers.has(peer)) this.send(peer, { type: "ack", id, ok: false, reason }); };
    if (!source) { refuse("Branches are unavailable on this engine."); return; }
    const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(this.options.signal ? [this.options.signal] : [])]);
    const reply = (frame?: object) => {
      if (!this.peers.has(peer)) return;
      if (frame && !this.send(peer, wireCopy(frame, mask) as EngineMessage)) return;
      this.send(peer, { type: "ack", id, ok: true });
    };
    const failed = (error: unknown) => refuse(error instanceof AgentRunError ? mask(error.message) : "Branch operation failed.");
    if (command.type === "branches") {
      try { reply({ type: "branches", request: id, branches: source.branches() }); } catch (error) { failed(error); }
      return;
    }
    if (command.type === "branch_diff") {
      // Masque d'abord, coupe ensuite : un secret à cheval sur la coupe ne sort pas à moitié. La coupe se mesure en octets,
      // bien sous le seuil du client lent, pour que la trame et son accusé passent.
      void source.branchDiff(command.agentId, signal).then(patch => {
        const masked = mask(patch), bytes = Buffer.from(masked, "utf8");
        const truncated = bytes.length > BRANCH_DIFF_BYTES;
        const kept = truncated ? bytes.subarray(0, BRANCH_DIFF_BYTES).toString("utf8").replace(/\uFFFD$/, "") : masked;
        if (!this.peers.has(peer)) return;
        if (!this.send(peer, { type: "branch_diff", request: id, agentId: command.agentId, patch: kept, truncated })) return;
        this.send(peer, { type: "ack", id, ok: true });
      }, failed);
      return;
    }
    // Les autres clients voient la branche disparaître à leur prochaine lecture.
    void source.settleBranch(command.agentId, command.action, signal).then(() => reply(), failed);
  }

  /** Lecture des variables : réponse au seul client qui la demande, jamais journalisée ni diffusée. */
  private inspect(peer: EnginePeer, command: Extract<EngineControlCommand, { type: "variables" | "variable" }>): void {
    const { id } = command, pythons = this.pythons;
    const refuse = (reason: string) => { if (this.peers.has(peer)) this.send(peer, { type: "ack", id, ok: false, reason }); };
    if (!pythons) { refuse("Variable inspection is unavailable on this engine."); return; }
    // Une inspection exécute une cellule : pendant un tour, elle se mettrait en travers des agents.
    if (this.pending) { refuse("Wait for the response to finish before inspecting variables."); return; }
    const { signal } = this.options, mask = (text: string) => this.log.mask(text);
    const work = command.type === "variables"
      ? pythons.list(command.agentId, signal).then(snapshot => ({ type: "variables", request: id, agentId: command.agentId, snapshot }))
      : pythons.detail(command.agentId, { name: command.name, path: command.path, offset: command.offset }, signal)
        .then(value => ({ type: "variable", request: id, agentId: command.agentId, value }));
    void work.then(frame => {
      if (!this.peers.has(peer)) return;
      this.send(peer, wireCopy(frame, mask) as EngineMessage);
      this.send(peer, { type: "ack", id, ok: true });
    }, error => refuse(error instanceof Error && error.message ? mask(error.message) : "Inspection failed."));
  }

  /** Publie l'état des réglages et aligne dessus le refus des envois quand le modèle n'a pas d'accès. */
  private async publishSettings(peer?: EnginePeer): Promise<void> {
    const control = this.control;
    if (!control) return;
    const settings = await control.settings();
    // Le refus déjà annoncé (avec sa marche à suivre) reste tant que l'accès manque ; il tombe dès qu'il revient. Celui d'Ollama suit son état : éteint, puis sans ce modèle.
    this.unavailableReason = settings.available ? undefined : control.mayRecover?.() ? settings.reason : this.unavailableReason ?? settings.reason;
    const message = wireCopy({ type: "settings", settings }, text => this.log.mask(text)) as EngineMessage;
    if (!peer) this.broadcast(message);
    else if (this.peers.has(peer)) this.send(peer, message);
  }

  private closeBtw(): void {
    const current = this.btw;
    if (!current) return;
    this.btw = undefined;
    this.log.setSideBusy(false);
    this.broadcast({ type: "btw", chat: null, busy: false });
    void current.fork.close().catch(() => {});
  }

  /** Fil temporaire hors journal. Les réponses tardives d'un fil fermé restent sans effet. */
  private btwCommand(command: Extract<EngineControlCommand, { type: "btw_open" | "btw_send" | "btw_forward" | "btw_close" }>): void {
    if (command.type !== "btw_open" && this.btw?.chat !== command.chat) throw new AgentRunError("This side chat has ended.");
    if (command.type === "btw_close") { this.closeBtw(); return; }
    if (!this.session?.openBtw || this.activity === "closed") throw new AgentRunError("Side chat unavailable.");
    if (this.unavailableReason) throw new AgentRunError(this.unavailableReason);
    const text = command.text;
    if (text !== undefined && (!text.trim() || text.length > MAX_CELL_CHARS)) throw new AgentRunError("Message is empty or too long.");
    if (command.type === "btw_forward") {
      const inbox = this.session.btwInbox;
      if (!inbox || !SESSION_ID_PATTERN.test(command.noteId)) throw new AgentRunError("Invalid or unavailable side message.");
      const masked = this.log.mask(command.text.trim());
      const previous = this.btwDeliveries.get(command.noteId);
      if (previous && (previous.frame.text !== masked || previous.reply !== !!command.reply || !this.btw?.items.some(row => row.noteId === command.noteId)))
        throw new AgentRunError("Message ID already used.");
      if (!previous) inbox.send(command.chat, masked, { noteId: command.noteId, reply: command.reply });
      return;
    }
    const chat = this.btw?.chat ?? randomUUID();
    const publish = (item?: BtwItem) => {
      const current = this.btw;
      if (!current || current.chat !== chat) return;
      this.log.setSideBusy(current.busy);
      if (item) current.items.push(item);
      this.broadcast({ type: "btw", chat, busy: current.busy, item });
    };
    if (!this.btw) {
      const fork = this.session.openBtw(this.log.identity.sessionId, chat, value => this.log.mask(value));
      this.btw = { chat, fork, busy: false, items: [] };
    }
    if (text === undefined) { publish(); return; }
    const current = this.btw;
    if (current.busy) throw new AgentRunError("Wait for the side chat to finish replying.");
    current.busy = true;
    publish({ role: "user", text: this.log.mask(text) });
    void current.fork.ask(text).then(answer => {
      current.busy = false;
      publish({ role: "assistant", text: this.log.mask(answer) });
    }, error => {
      current.busy = false;
      publish({ role: "error", text: error instanceof AgentRunError ? this.log.mask(error.message) : "Side chat failed. Close it and try again." });
    });
  }

  private controlCommand(peer: EnginePeer, command: EngineControlCommand): void {
    if (command.type === "btw_open" || command.type === "btw_send" || command.type === "btw_forward" || command.type === "btw_close") {
      try {
        this.btwCommand(command);
        this.send(peer, { type: "ack", id: command.id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id: command.id, ok: false, reason: error instanceof AgentRunError ? this.log.mask(error.message) : "Side chat unavailable." });
      }
      return;
    }
    if (command.type === "variables" || command.type === "variable") { this.inspect(peer, command); return; }
    if (command.type === "watch_variables") {
      // État JavaScript seulement : l'abonnement se prend ou se rend à tout moment, sans cellule.
      if (!this.pythons) { this.send(peer, { type: "ack", id: command.id, ok: false, reason: "Variable inspection is unavailable on this engine." }); return; }
      const watched = this.watchers.get(peer) ?? new Map<string, string>();
      if (command.on) watched.set(command.agentId, command.id); else watched.delete(command.agentId);
      if (watched.size) this.watchers.set(peer, watched); else this.watchers.delete(peer);
      this.send(peer, { type: "ack", id: command.id, ok: true });
      return;
    }
    if (command.type === "branches" || command.type === "branch_diff" || command.type === "branch_settle") { this.branchCommand(peer, command); return; }
    if (command.type === "schedules" || command.type === "schedule_cancel") {
      // Comme la coordination : possible pendant un tour, au seul client demandeur, textes masqués. Annuler ne demande pas l'accord de l'agent.
      try {
        const events = this.activity === "closed" ? undefined : this.session?.events;
        if (!events) throw new AgentRunError("Schedules are unavailable on this engine.");
        if (command.type === "schedule_cancel") {
          if (!events.cancel(command.schedule)) throw new AgentRunError("This schedule no longer exists.");
        } else if (!this.send(peer, wireCopy({ type: "schedules", request: command.id, ...events.overview() }, text => {
          const clean = this.log.mask(text);
          return clean.length > SCHEDULES_TEXT_CHARS ? clean.slice(0, SCHEDULES_TEXT_CHARS) + "…" : clean;
        }) as EngineMessage)) return;
        this.send(peer, { type: "ack", id: command.id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id: command.id, ok: false, reason: error instanceof AgentRunError ? this.log.mask(error.message) : "Could not read schedules." });
      }
      return;
    }
    if (command.type === "coordination") {
      // Lecture de l'état JavaScript de la session : possible pendant un tour, au seul client demandeur, masquée.
      if (!this.coordination) { this.send(peer, { type: "ack", id: command.id, ok: false, reason: "The coordination view is unavailable on this engine." }); return; }
      let coordination: Coordination;
      try { coordination = this.coordination(); }
      catch { this.send(peer, { type: "ack", id: command.id, ok: false, reason: "Could not read coordination data." }); return; }
      const frame = wireCopy({ type: "coordination", request: command.id, coordination }, text => this.log.mask(text)) as Extract<EngineMessage, { type: "coordination" }>;
      // Titres coupés après le masque : un secret à cheval sur la coupe ne peut pas en sortir à moitié.
      for (const table of frame.coordination.lots) for (const lot of table.lots) if (lot.title && lot.title.length > 120) lot.title = lot.title.slice(0, 119) + "…";
      if (!this.send(peer, frame)) return;
      this.send(peer, { type: "ack", id: command.id, ok: true });
      return;
    }
    if (command.type === "context") {
      // Comme la coordination : lecture de l'état JavaScript, possible pendant un tour, au seul client demandeur.
      const refused = (reason: string) => { this.send(peer, { type: "ack", id: command.id, ok: false, reason }); };
      if (!this.context) { refused("The context breakdown is unavailable on this engine."); return; }
      let context: ContextBreakdown;
      try { context = this.context(); } catch { refused("Could not read the context."); return; }
      if (!this.send(peer, wireCopy({ type: "context", request: command.id, context }, text => this.log.mask(text)) as EngineMessage)) return;
      this.send(peer, { type: "ack", id: command.id, ok: true });
      return;
    }
    if (command.type === "compact") {
      // État JavaScript seulement, comme une réorientation : possible pendant un tour. La consigne n'est ni journalisée ni renvoyée.
      const session = this.session;
      try {
        if (this.activity === "closed") throw new AgentRunError("Session closed.");
        if (!session?.compact) throw new AgentRunError("Compaction is unavailable on this engine.");
        session.compact(command.instructions);
        this.send(peer, { type: "ack", id: command.id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id: command.id, ok: false, reason: error instanceof AgentRunError ? this.log.mask(error.message) : "Compaction rejected." });
      }
      return;
    }
    if (command.type === "provider_usage") {
      // Mémoire du moteur, plus la lecture bornée du point d'usage d'OpenCode Go : possible pendant un tour, au seul client demandeur, masquée.
      const refused = (reason: string) => { this.send(peer, { type: "ack", id: command.id, ok: false, reason }); };
      if (!this.providerUsage) { refused("Provider analytics are unavailable on this engine."); return; }
      const failed = () => refused("Could not read provider analytics.");
      const reply = (usage: ProviderUsage) => {
        if (!this.send(peer, wireCopy({ type: "provider_usage", request: command.id, usage }, text => this.log.mask(text)) as EngineMessage)) return;
        this.send(peer, { type: "ack", id: command.id, ok: true });
      };
      let usage: ProviderUsage | Promise<ProviderUsage>;
      try { usage = this.providerUsage(); } catch { failed(); return; }
      // Une lecture déjà en mémoire répond dans le même tour de boucle ; une lecture en attente ne répond qu'à un client encore là.
      if (!(usage instanceof Promise)) { reply(usage); return; }
      void usage.then(read => { if (this.peers.has(peer)) reply(read); }, () => { if (this.peers.has(peer)) failed(); }).catch(() => {});
      return;
    }
    const { id } = command, control = this.control;
    const refuse = (reason: string) => { this.send(peer, { type: "ack", id, ok: false, reason }); };
    const accept = () => { if (this.peers.has(peer)) this.send(peer, { type: "ack", id, ok: true }); };
    if (!control) { refuse("Settings are unavailable on this engine."); return; }
    const settle = (work: Promise<void>, fallback: string, publish = true) => {
      // Le changement est fait : une publication en échec ne le transforme pas en refus.
      void work.then(async () => { if (publish) await this.publishSettings().catch(() => {}); accept(); })
        .catch(error => {
          if (this.peers.has(peer)) refuse(error instanceof AgentRunError ? this.log.mask(error.message) : fallback);
          // Un refus peut avoir changé l'état quand même : les clients le relisent.
          if (publish) void this.publishSettings().catch(() => {});
        });
    };
    if (this.selecting && ["onboard", "configure", "login", "logout", "set_key", "set_default"].includes(command.type)) {
      refuse("Finishing provider setup. Try again in a moment."); return;
    }
    if (command.type === "onboard" && "later" in command) {
      settle(control.setDefault({ onboarded: true }), "Could not save your choice."); return;
    }
    if (command.type === "onboard" || (command.type === "set_key" && command.onboard)) {
      if (this.pending || this.login || this.credentialChanges) { refuse("Wait for the current action to finish."); return; }
      this.selecting = true;
      // Un seul geste : entre vérification de la clé et choix du modèle, un autre onglet ne doit pas substituer sa clé.
      const setup = async () => {
        try {
          if (command.type === "set_key") await control.setKey(command.provider, command.key);
          await selectProvider(control, command.provider, command.type === "set_key" ? "key" : command.connection);
          await this.publishSettings();
        } catch (error) {
          // La clé peut être enregistrée sans qu’aucun modèle ne soit utilisable.
          await this.publishSettings().catch(() => {});
          throw error;
        } finally { this.selecting = false; }
      };
      settle(setup(), "Could not confirm provider setup. Try again.", false);
      return;
    }
    switch (command.type) {
      case "settings": settle(this.publishSettings(peer), "Could not read settings.", false); return;
      case "set_worker_filter": {
        if (!control.setWorkerFilter) { refuse("Worker settings are unavailable on this engine."); return; }
        settle(control.setWorkerFilter({ allow: command.allow, crossProvider: command.crossProvider }, command.expected), "Could not save worker settings.");
        return;
      }
      case "set_discovery": {
        if (!control.setDiscovery) { refuse("Discover settings are unavailable on this engine."); return; }
        if (this.discoveryPending) { refuse("A Discover configuration change is already in progress."); return; }
        this.discoveryPending = true;
        settle(control.setDiscovery(command.enabled).finally(() => { this.discoveryPending = false; }),
          "Could not change Discover settings.");
        return;
      }
      case "sandbox_prepare": {
        if (!control.setup) { refuse("Setup is unavailable on this engine."); return; }
        if (this.preparation) { refuse("Setup is already in progress."); return; }
        if (this.sandboxTesting) { refuse("A sandbox test is in progress."); return; }
        const current: NonNullable<EngineHub["preparation"]> = this.preparation = { abort: new AbortController() };
        const signal = AbortSignal.any([current.abort.signal, this.diagnosticSignal]);
        const notify = (state: "running" | "done" | "failed", message: string) => {
          current.progress = { type: "sandbox_progress", state, message: this.log.mask(message),
            ...(state === "failed" && current.abort.signal.aborted ? { canceled: true as const } : {}) };
          this.broadcast(current.progress);
        };
        // Les téléchargements et le démarrage d’une VM peuvent dépasser le délai d’accusé du client.
        accept();
        void control.setup.prepare(signal, message => notify("running", message))
          .then(() => notify("done", "Setup complete."), error =>
            notify("failed", error instanceof Error ? error.message : "Setup failed."))
          .finally(() => { this.preparation = undefined; return this.publishSettings().catch(() => {}); });
        return;
      }
      case "sandbox_cancel":
        if (!this.preparation) { refuse("No setup in progress."); return; }
        this.preparation.abort.abort();
        accept();
        return;
      case "sandbox_test": {
        if (!control.setup) { refuse("Testing is unavailable on this engine."); return; }
        if (this.preparation) { refuse("Wait for setup to finish before testing."); return; }
        if (this.sandboxTesting) { refuse("A sandbox test is already in progress."); return; }
        const { profile } = command;
        this.sandboxTesting = true;
        accept();
        this.send(peer, { type: "sandbox_testing", request: id, profile });
        void control.setup.test(profile, this.diagnosticSignal)
          .catch(() => ({ ok: false as const, error: "Could not run the test." }))
          .finally(() => { this.sandboxTesting = false; })
          .then(result => {
            if (!this.peers.has(peer)) return;
            this.send(peer, { type: "sandbox_result", request: id, profile,
              result: result.ok ? result : { ok: false, error: this.log.mask(result.error) } });
          });
        return;
      }
      case "configure": {
        const { type: _type, id: _id, ...change } = command;
        const { model, effort, advisor } = change;
        if (this.pending) {
          refuse(advisor !== undefined ? "Wait for the turn to finish before changing the advisor." : model === undefined && effort === undefined ? "Wait for the turn to finish before changing the compaction threshold." : "Wait for the turn to finish before changing the model or effort.");
          return;
        }
        settle(control.configure(change), "Could not apply the change. The current configuration is unchanged.");
        return;
      }
      case "set_default": {
        const { type: _type, id: _id, ...change } = command;
        settle(control.setDefault(change), "Could not apply the setting.");
        return;
      }
      case "set_favorite": {
        if (!control.setFavorite) { refuse("Favorite models are unavailable on this engine."); return; }
        settle(control.setFavorite(command.model, command.favorite), "Could not save favorite models.");
        return;
      }
      case "logout":
      case "set_key": {
        this.credentialChanges++;
        const change = command.type === "set_key" ? control.setKey(command.provider, command.key) : control.logout(command.provider);
        settle(change.finally(() => { this.credentialChanges--; }), command.type === "logout" ? "Could not sign out." : "Key rejected.");
        return;
      }
      case "login_cancel": this.login?.abort.abort(); accept(); return;
      case "login_input": {
        const input = this.login?.input;
        if (!input) { refuse("No input expected."); return; }
        this.login!.input = undefined;
        input(command.text);
        accept();
        return;
      }
      case "login": {
        if (this.login) { refuse("Sign-in is already in progress."); return; }
        const login: NonNullable<EngineHub["login"]> = this.login = { provider: command.provider, abort: new AbortController(), shown: new Map() };
        const { provider } = command, signal = login.abort.signal;
        const notice = (frame: { state: string; [field: string]: unknown }) => {
          const message = wireCopy({ type: "auth", provider, ...frame }, text => this.log.mask(text)) as EngineMessage;
          if (frame.state === "url" || frame.state === "code") login.shown.set("lien", message);
          if (frame.state === "prompt") login.shown.set("saisie", message);
          this.broadcast(message);
        };
        accept();
        void control.login(provider, { signal, notify: notice,
          prompt: (message, options) => new Promise<string>((resolve, reject) => {
            if (signal.aborted) { reject(new AgentRunError("Sign-in canceled.")); return; }
            login.input = text => { login.shown.delete("saisie"); resolve(text); };
            signal.addEventListener("abort", () => reject(new AgentRunError("Sign-in canceled.")), { once: true });
            notice({ state: "prompt", message, ...(options ? { options } : {}) });
          }) }).then(() => notice({ state: "done" }), error => {
          notice({ state: "failed", reason: signal.aborted ? "Sign-in canceled." : error instanceof AgentRunError ? error.message
            : "Sign-in failed. Check your network connection and provider authorization, then try again." });
        }).catch(() => notice({ state: "failed", reason: "Sign-in canceled." }))
          // Le fournisseur peut encore attendre la saisie après son échec : l'abandonner libère son port de retour.
          .finally(() => { login.abort.abort(); this.login = undefined; return this.publishSettings().catch(() => {}); });
        return;
      }
    }
  }

  private userFrame(event: UserEvent): EngineMessage {
    const shown = wireCopy(event, text => this.log.mask(text)) as UserEvent;
    // Le masquage par forme prendrait `Bearer ${API_KEY}` pour une clé : la personne ne pourrait plus la remplir. Une proposition contenant une vraie valeur a déjà été refusée.
    if (event.type === "question" && shown.type === "question" && event.plugin) shown.plugin = { ...shown.plugin, server: this.log.maskKnown(event.plugin.server) };
    return { type: "user", event: shown };
  }

  /** Éphémère comme une question : masquée, jamais journalisée, renvoyée à chaque page qui arrive. */
  private widgetFrame(frame: WidgetFrame): EngineMessage {
    return wireCopy({ type: "widget", ...frame }, text => this.log.mask(text)) as EngineMessage;
  }

  /** `runtime` : Python de l'agent, dont les pages voient les images jointes. */
  readonly onAgent = (agent: Parameters<EngineLiveRelay["onAgent"]>[0], agentId: string, runtime?: { images: ReplImages }): void => {
    this.relay.onAgent(agent, agentId);
    if (runtime) this.cellImages.watch(runtime.images, agentId);
  };
  get onTrace(): EngineLiveRelay["onTrace"] { return this.relay.onTrace; }

  private get activity(): EngineActivity {
    return !this.session || this.session.closed || this.options.signal?.aborted || this.closing !== undefined ? "closed" : this.pending ? "turn" : "idle";
  }

  attach(peer: EnginePeer, since = 0): void {
    if (this.closing !== undefined) { this.closePeer(peer, 1001, this.closing); return; }
    if (this.peers.has(peer)) return;
    const { schemaVersion, sessionId, model } = this.log.identity;
    if (!this.send(peer, { type: "hello", protocol: ENGINE_PROTOCOL, schemaVersion, sessionId, model, activity: this.activity })) return;
    // Lecture et abonnement dans le même tour de la boucle, même si le transport met les trames en file.
    // Sans événement relu, live reprend le curseur du client (borné au journal) : un client qui suit live.seq ne recule pas.
    let seq = Math.min(since, this.log.lastSeq);
    // Sur demande, grouper les événements consécutifs du journal. Tout autre message
    // (result, btw_delivery, live) vide d’abord le lot pour garder sa position exacte.
    let batch = "", count = 0;
    const flush = () => {
      if (!batch) return true;
      const sent = this.send(peer, batch);
      batch = "";
      count = 0;
      return sent;
    };
    const replay = (message: EngineMessage | string) => {
      if (!peer.replayJsonl || typeof message !== "string") return flush() && this.send(peer, message);
      if (batch.length + message.length + 1 > 64 * 1024 && !flush()) return false;
      batch += (count ? "\n" : "") + message;
      return ++count < 64 || flush();
    };
    // Replacer les messages au point du premier envoi, même si la confirmation est arrivée plus tard.
    const receipts = this.btwDeliveries.values();
    let next = receipts.next();
    const replayBtw = () => {
      while (!next.done && next.value.seq <= seq) {
        if (!replay(next.value.frame)) return false;
        next = receipts.next();
      }
      return true;
    };
    if (!replayBtw()) return;
    // Le nom d'une étape revient là où son message a commencé, donc avant ses cellules.
    const titles = this.stepTitles.after(seq);
    const replayTitles = () => (titles.get(seq) ?? []).every(replay);
    const images = this.cellImages.after(seq);
    const replayImages = () => (images.get(seq) ?? []).every(replay);
    // Un client qui reprend au seq d'ancrage a pu perdre le result qui le suivait : il le reçoit de nouveau et le dédoublonne par turnId.
    if (since) for (const result of this.results.get(since) ?? []) if (!replay(result)) return;
    if (!replayImages() || !replayTitles()) return;
    // La ligne N du journal est l'événement de seq N, déjà masqué : elle part telle quelle. Un client à jour ne fait rien relire.
    const { lastSeq } = this.log;
    for (const line of seq < lastSeq ? readFileSync(this.log.path, "utf8").split("\n").slice(seq, lastSeq) : []) {
      if (!replay(`{"type":"event","event":${line}}`)) return;
      seq++;
      for (const result of this.results.get(seq) ?? []) if (!replay(result)) return;
      if (!replayBtw() || !replayImages() || !replayTitles()) return;
    }
    if (!replay({ type: "live", seq })) return;
    if (this.btw) {
      const { chat, busy, items } = this.btw;
      if (!this.send(peer, { type: "btw", chat, busy })) return;
      for (const item of items) if (!this.send(peer, { type: "btw", chat, busy, item })) return;
    }
    for (const question of this.session?.user?.pending() ?? []) if (!this.send(peer, this.userFrame(question))) return;
    for (const widget of this.session?.widgets?.list() ?? []) if (!this.send(peer, this.widgetFrame({ op: "open", widget }))) return;
    if (this.preparation?.progress && !this.send(peer, this.preparation.progress)) return;
    // Une connexion par navigateur en cours reste visible et annulable pour un client qui arrive ou revient.
    for (const message of this.login?.shown.values() ?? []) if (!this.send(peer, message)) return;
    if (this.login && !this.login.shown.size && !this.send(peer, { type: "auth", provider: this.login.provider, state: "info", message: "Signing in." })) return;
    // Le direct commence ici : tout ce qui précède est rejoué d'un bloc, hors plafond du client lent.
    this.peers.set(peer, { generation: ++this.peerGeneration, replay: peer.buffered() });
    void this.publishSettings(peer).catch(() => {});
  }

  detach(peer: EnginePeer): void { this.peers.delete(peer); this.watchers.delete(peer); }

  handle(peer: EnginePeer, text: string, rechecked = false): void {
    if (!this.peers.has(peer)) return;
    if (this.held && !rechecked) { this.held.push([peer, text]); return; }
    const command = parseCommand(text, this.options.currentLink);
    if (command.type === "error" || command.type === "ack") { this.send(peer, command); return; }
    // Ollama a pu démarrer depuis : l'accès se relit avant de refuser, puis la commande reprend, une seule fois.
    if (!rechecked && this.unavailableReason && !this.pending && ["send", "send_files", "btw_open", "btw_send", "btw_forward"].includes(command.type) && this.control?.mayRecover?.()) {
      const held: [EnginePeer, string][] = this.held = [[peer, text]];
      void this.publishSettings().catch(() => {}).then(() => {
        this.held = undefined;
        for (const [sender, command] of held) this.handle(sender, command, true);
      });
      return;
    }
    if (command.type === "background") {
      const ok = this.pending && this.session?.background?.(command.agentId, command.cellId);
      this.send(peer, ok ? { type: "ack", id: command.id, ok: true }
        : { type: "ack", id: command.id, ok: false, reason: "Cell is no longer in the foreground." });
      return;
    }
    if (command.type === "widget_event") {
      try {
        if (!this.session?.widgets) throw new AgentRunError("Widgets are unavailable on this engine.");
        this.session.widgets.deliver(command.widget, command.name, command.value, command.gesture === true);
        this.send(peer, { type: "ack", id: command.id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id: command.id, ok: false, reason: error instanceof AgentRunError ? error.message : "Event rejected." });
      }
      return;
    }
    if (command.type !== "send" && command.type !== "send_files" && command.type !== "steer" && command.type !== "answer" && command.type !== "interrupt") { this.controlCommand(peer, command as EngineControlCommand); return; }
    const { id } = command;
    if (command.type === "interrupt") {
      const pending = this.pending;
      // La personne arrête le travail : un clic en attente de réveil n'en relance pas un autre, il s'annoncera au tour suivant.
      // Les événements, eux, gardent leur droit à un tour : ils attendent seulement un peu.
      if (pending) { this.session?.events?.pause(); this.session?.btwInbox?.takeWake(); this.session?.widgets?.cancelWake(); clearTimeout(this.wakeTimer); this.wakeTimer = undefined; }
      if (pending) queueMicrotask(() => {
        if (this.pending !== pending) return;
        if (this.waiting) this.waiting.abort(new AgentRunError(TURN_INTERRUPTED)); else this.session?.interrupt();
      });
      this.send(peer, { type: "ack", id, ok: true });
      return;
    }
    const session = this.session;
    // Renvoyée après une coupure qui a emporté son accusé : elle a déjà servi.
    if ((command.type === "answer" || command.type === "steer") && this.taken.has(id)) { this.send(peer, { type: "ack", id, ok: true }); return; }
    if (command.type === "answer") {
      try {
        if (!this.pending || !session?.user) throw new AgentRunError("No pending question.");
        session.user.answer(command.question, command.text);
        this.take(id);
        this.send(peer, { type: "ack", id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id, ok: false, reason: error instanceof AgentRunError ? error.message : "Answer rejected." });
      }
      return;
    }
    if (command.type === "steer") {
      try {
        if (!this.pending || !session?.steer) throw new AgentRunError("No active turn to steer.");
        session.steer(command.text);
        this.take(id);
        this.send(peer, { type: "ack", id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id, ok: false, reason: error instanceof AgentRunError ? error.message : "Steering rejected." });
      }
      return;
    }
    // Les compteurs des anciens clients ne sont uniques que sur leur propre connexion.
    const requestId = SESSION_ID_PATTERN.test(id) ? id : `${this.peers.get(peer)?.generation}/${id}`;
    const attachments = command.type === "send_files" ? command.attachments : undefined;
    const bundle = attachments && bundleId(command.text, attachments);
    if (this.pending && this.command?.id === requestId && this.command.text === command.text && this.command.bundle === bundle) {
      this.send(peer, { type: "ack", id, ok: true });
      return;
    }
    const reason = this.activity === "closed" ? "Session closed."
      : this.pending ? "A request is already in progress." : undefined;
    if (reason || !session) { this.send(peer, { type: "ack", id, ok: false, reason: reason ?? "Session closed." }); return; }
    let admission: ReturnType<AgentSession["admit"]>;
    let saved: ReturnType<typeof saveAttachments> | undefined;
    try {
      // Look up an earlier receipt first, even after a restart. Never acknowledge before saving the files.
      admission = session.admit?.(requestId, command.text, !!this.unavailableReason || !!attachments, undefined, bundle);
      if (attachments && !admission && !this.unavailableReason) {
        saved = saveAttachments(this.log.directory, command.text, attachments);
        admission = session.admit?.(requestId, saved.prompt, false, undefined, bundle);
      }
    } catch (error) {
      saved?.discard();
      this.send(peer, { type: "ack", id, ok: false, reason: error instanceof AgentRunError ? error.message : "Request not recorded." });
      return;
    }
    if (admission?.duplicate) {
      const { result, key, turnId } = admission.row;
      this.send(peer, { type: "ack", id, ok: true });
      const outcome = result ?? { ok: false as const, reason: "Unknown outcome. Check what changed before sending another request." };
      this.send(peer, { type: "result", turnId: turnId ?? key, ...wireCopy(outcome, value => this.log.mask(value)) as typeof outcome });
      return;
    }
    if (this.unavailableReason) {
      this.send(peer, { type: "ack", id, ok: false, reason: this.unavailableReason });
      return;
    }
    if (saved) this.log.markAttachments({ prompt: saved.prompt, display: saved.display });
    this.command = { id: requestId, text: command.text, bundle, attachments, receipt: admission?.row };
    if (admission) this.log.accept(id);
    this.startTurn(session, saved?.prompt ?? command.text, admission?.row);
    this.send(peer, { type: "ack", id, ok: true });
  }

  private take(id: string): void {
    // Comme pour une demande : seul un identifiant unique d'une connexion à l'autre désigne la même.
    if (SESSION_ID_PATTERN.test(id)) this.taken.add(id);
    if (this.taken.size > MAX_TAKEN) this.taken.delete(this.taken.values().next().value!);
  }

  /** Un tour en cours lit la demande à sa prochaine décision. Si elle arrive pendant
   * la sauvegarde, la fin du tour reprend le réveil. Le texte reste dans la boîte éphémère. */
  private wakeBtw(): void {
    const session = this.session;
    if (this.deferWakes || this.activity !== "idle" || this.unavailableReason || !session?.btwInbox?.takeWake()) return;
    this.startTurn(session, "Reply to the request forwarded via BTW in the main chat.", undefined, "btw");
  }

  /** Un événement attend un tour. Rien n'est consommé tant que le moteur ne peut pas l'ouvrir. */
  private wakeEvent(): void {
    const session = this.session;
    if (this.deferWakes || this.activity !== "idle" || this.unavailableReason) return;
    const event = session?.events?.next();
    if (event) this.startTurn(session!, eventPrompt(event), undefined, { event });
  }

  private startTurn(session: EngineSession, text: string, receipt?: Receipt, wake?: TurnWake): void {
    this.turnId = undefined;
    const { signal } = this.waiting = new AbortController();
    // Une inspection de variables déjà partie finit d'abord : sinon la première cellule du tour se heurterait à la sienne.
    this.pending = Promise.resolve(this.pythons?.idle()).then(() => {
      this.waiting = undefined;
      // Déjà arrêté, le tour passe quand même par la session : elle le refuse avant tout appel et reporte l'événement qui l'ouvrait.
      return this.runTurn(session, text, signal.aborted ? signal : this.options.signal, receipt, wake);
    });
  }

  /**
   * Un widget demande le réveil de l'agent. Le tour s'ouvre au repos seulement : pendant un tour, le clic est repris à sa fin ;
   * sans accès au modèle ou session fermée, il reste en file. Un délai regroupe la rafale, un intervalle sépare deux réveils.
   */
  private wake(): void {
    const session = this.session, widgets = session?.widgets;
    if (this.deferWakes || !session || !widgets?.wakePending || this.wakeTimer || this.activity !== "idle" || this.unavailableReason) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined;
      if (this.activity !== "idle" || this.unavailableReason || this.session !== session) return;
      // Pris maintenant : un tour annoncé aux pages (activité « turn ») a toujours un résultat.
      const wake = widgets.takeWake();
      if (!wake) return;
      widgets.markWake();
      this.startTurn(session, wake.text, undefined, wake);
    }, widgets.wakeDelay(this.options.wakeSettleMs, this.options.wakeIntervalMs));
    this.wakeTimer.unref?.();
  }

  async waitForTurn(): Promise<void> { await this.pending; }

  close(reason: string): void {
    this.closing = reason;
    this.session?.btwInbox?.connect(undefined);
    this.session?.events?.connect();
    this.closeBtw();
    clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    this.unsubscribe();
    this.relay.close();
    this.diagnostics.abort();
    this.login?.abort.abort();
    for (const peer of this.peers.keys()) {
      // Détaché d'abord : la raison de l'arrêt part même à un client en retard.
      this.detach(peer);
      if (this.send(peer, { type: "closing", reason })) this.closePeer(peer, 1001, reason);
    }
  }

  private async runTurn(session: EngineSession, text: string, signal?: AbortSignal, receipt?: Receipt, wake?: TurnWake): Promise<void> {
    let result: EngineResult;
    // Le journal distingue les réveils des messages saisis par la personne.
    const widgets = typeof wake === "object" && "widgets" in wake ? wake.widgets : undefined;
    const event = typeof wake === "object" && "event" in wake ? wake.event : undefined;
    const mark = event ? { events: [{ id: event.id, source: event.source }] } : wake === "btw" ? wake : widgets;
    if (mark) this.log.markWake(mark);
    try {
      const answer = await session.runTurn(text, signal, receipt, wake === "btw" || typeof wake === "object" && "event" in wake ? wake : undefined, this.command?.attachments);
      const task = session.result && wireCopy(session.result, value => this.log.mask(value)) as TaskResult;
      result = { type: "result", turnId: this.turnId ?? this.fallbackTurnId(), ok: true, text: this.log.mask(answer), ...(task ? { task } : {}) };
    } catch (error) {
      const reason = error instanceof AgentRunError ? error.message : "Request failed.";
      // Un tour réveillé qui n'a pas démarré rend ses widgets à l'avis du prochain appel du modèle.
      if (widgets && this.turnId === undefined) session.widgets?.announce(widgets.map(widget => widget.id));
      const turnId = this.turnId ?? this.fallbackTurnId();
      this.log.turnFailed(reason, turnId);
      result = { type: "result", turnId, ok: false, reason: this.log.mask(reason) };
    } finally {
      if (mark) this.log.markWake(undefined);
      if (this.command?.attachments) this.log.markAttachments();
    }
    // Un refus ou une interruption ne donne pas le feu vert aux réveils de la reprise.
    if (!wake && result.ok) this.deferWakes = false;
    const seq = this.log.lastSeq;
    const previous = this.results.get(seq);
    if (previous) previous.push(result);
    else this.results.set(seq, [result]);
    this.pending = undefined;
    this.command = undefined;
    this.broadcast(result);
    this.wakeBtw();
    this.wakeEvent();
    // Un clic arrivé après la dernière lecture du tour n'attend pas le message suivant de la personne.
    this.wake();
  }

  private fallbackTurnId(): string { return `${this.log.identity.sessionId}:${randomUUID()}`; }

  private broadcast(message: EngineMessage, generation = this.peerGeneration): void {
    const json = JSON.stringify(message);
    for (const [peer, attached] of this.peers) if (attached.generation <= generation) this.send(peer, json);
  }

  private send(peer: EnginePeer, message: EngineMessage | string): boolean {
    const attached = this.peers.get(peer);
    try {
      if (attached) {
        const queued = peer.buffered();
        attached.replay = Math.min(attached.replay, queued);
        if (queued - attached.replay > this.maxBufferedBytes) {
          this.closePeer(peer, 1008, "Client too slow.");
          return false;
        }
      }
      peer.send(typeof message === "string" ? message : JSON.stringify(message));
      return true;
    } catch {
      this.closePeer(peer, 1011, "Could not send message.");
      return false;
    }
  }

  private closePeer(peer: EnginePeer, code: number, reason: string): void {
    this.detach(peer);
    try { peer.close(code, reason); } catch { /* Le transport peut déjà être fermé. */ }
  }
}
