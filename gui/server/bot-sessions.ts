// Suit les sessions qu'un bot a lancées : porte ses messages à leur moteur, et écrit ce qu'elles répondent, demandent ou manquent.
// L'état qui compte est dans la base du bot. Ici, seulement ce qui meurt avec le service : les connexions et les tours en cours.
import { renderChatAnswer } from "../../src/chat-answer.ts";
import { openEngineConnection } from "../../src/engine/connection.ts";
import type { EngineMessage } from "../../src/engine/protocol.ts";
import { NOTHING_SAVED } from "../../src/session-resume.ts";
import { OUTSIDE } from "../../src/bot/sessions.ts";
import type { BotSessions, SessionOrder, SessionRow } from "../../src/bot/sessions.ts";
import { TURN_INTERRUPTED } from "../../src/agent-run.ts";
import type { BotSessionEngine } from "./launch.ts";

export interface SessionRequest { folder: string; resume?: string; model?: string; effort?: string; name: string }
export interface FollowerOptions {
  sessions: BotSessions;
  /** Nom du bot, dit à la session. */
  name(): string;
  open(request: SessionRequest, ended: (requested: boolean) => void): Promise<BotSessionEngine>;
  /** Une base occupée ou un disque plein ne doivent pas arrêter le service. */
  guard(step: string, work: () => void): void;
  changed(): void;
  connect?: typeof openEngineConnection;
}
type Connection = ReturnType<typeof openEngineConnection>;
type Asked = Parameters<BotSessions["asked"]>[1];
interface Run {
  engine?: BotSessionEngine; connection?: Connection; live: boolean;
  /** Un tour est ouvert, demandé par le bot ou par la personne. */ turn: boolean;
  /** Le bot attend l'issue du tour ouvert. */ ours: boolean;
  /** À redire avant le prochain message : la mission d'une conversation neuve, ou ce qu'un tour manqué n'a pas enregistré. */ owed?: { text: string; mission?: true };
  /** Demande partie, sans accusé de réception. */ sending?: SessionOrder; refused: number;
  /** Demande dont l'accusé s'est perdu avec la connexion. Elle repart telle quelle : le moteur la reconnaît, et redit l'issue de son tour. */ unsure?: string;
  /** Tours finis et questions déjà connus : une reconnexion peut les redire. */ settled: Set<string>; asked: Set<string>;
  /** Dernier tour fini sans être connu comme demandé par le bot. `repeat` : le même, dont le moteur va redire l'issue. */ passed?: string; repeat?: string;
  /** Questions d'un tour ouvert qui n'est pas, ou pas encore, connu comme demandé par le bot. */ held: Asked[];
  /** Fermeture voulue : la fin du moteur n'apprend rien au bot. */ left?: true;
}
/** Un refus peut venir d'un tour qui finit au même instant. */
const REFUSALS = 5;

export class SessionFollower {
  private readonly runs = new Map<string, Run>();
  private readonly options: FollowerOptions;
  /** Écritures refusées par une base occupée, à refaire dans l'ordre : une réponse perdue laisserait le bot attendre pour toujours. */
  private readonly late: (() => void)[] = [];
  private closed = false;
  constructor(options: FollowerOptions) { this.options = options; }

  /** `running` : le bot n'est pas arrêté. Arrêté, il ne lance rien ; ce qui travaille déjà finit, et l'attendra. */
  beat(running: boolean): void {
    if (this.closed) return;
    this.settle();
    if (this.late.length) return;
    for (const order of this.options.sessions.orders()) {
      const run = this.runs.get(order.session);
      if (order.kind === "stop") this.halt(order, run);
      else if (!run) { if (running) this.launch(order); }
      else if (run.live && !run.sending && !run.left) this.carry(order, run);
    }
  }

  private write(work: () => void): void { this.late.push(work); this.settle(); }
  private settle(): void {
    let moved = false;
    this.options.guard("sessions", () => { while (this.late.length) { this.late[0]!(); this.late.shift(); moved = true; } });
    if (moved) this.options.changed();
  }

  private launch({ session: id }: SessionOrder): void {
    const { sessions } = this.options, row = sessions.row(id), run: Run = { live: false, turn: false, ours: false, refused: 0, settled: new Set(), asked: new Set(), held: [] };
    this.runs.set(id, run);
    const ended = (requested: boolean) => {
      run.connection?.close();
      if (this.runs.get(id) === run) this.runs.delete(id);
      if (this.closed || run.left) return;
      this.write(() => requested ? sessions.ended(id, "You closed this session.") : sessions.failed(id, "Its engine stopped unexpectedly.", "stopped"));
    };
    const place = { folder: row.folder, name: row.title }, resume = (session: string) => this.options.open({ ...place, resume: session }, ended);
    const anew = () => { run.owed = { text: row.owed ?? row.mission, mission: true }; return this.options.open({ ...place, ...(row.model ? { model: row.model } : {}), ...(row.effort ? { effort: row.effort } : {}) }, ended); };
    // Le modèle et l'effort d'une reprise sont ceux de la conversation. Un tour qui a échoué d'emblée n'a rien enregistré : la session
    // repart de son dernier tour fini, ou de sa mission si aucun n'a fini.
    const opening = !row.session ? anew() : resume(row.session).catch(error => {
      if (this.closed || run.left || !(error instanceof Error) || !error.message.includes(NOTHING_SAVED)) throw error;
      if (!row.saved || row.saved === row.session) return anew();
      if (row.owed) run.owed = { text: row.owed };
      return resume(row.saved);
    });
    opening.then(engine => {
      run.engine = engine;
      // Bot supprimé, session arrêtée ou service qui ferme pendant le démarrage : personne d'autre ne fermera ce moteur.
      if (this.closed || run.left) { engine.leave(); return; }
      if (this.runs.get(id) !== run) return;
      this.write(() => sessions.opened(id, engine.session));
      run.connection = (this.options.connect ?? openEngineConnection)({ ...engine.access, pid: 0, sessionId: engine.session, startedAt: "" }, {
        receive: message => this.receive(id, run, message), note: () => {},
        disconnected: () => { run.live = false; },
        failed: () => { if (this.closed || run.left) return; this.write(() => sessions.failed(id, "Octave lost contact with it.", "stopped")); run.ours = false; run.live = false; this.leave(id, run); },
      });
    }, error => {
      if (this.runs.get(id) === run) this.runs.delete(id);
      if (!this.closed && !run.left) this.write(() => sessions.failed(id, error instanceof Error ? error.message : "It could not start."));
    });
  }

  private carry(order: SessionOrder, run: Run): void {
    // La personne parle à cette session : le message du bot attend la fin de son tour.
    if (order.kind === "send" && run.turn && !run.ours && order.id !== run.unsure) return;
    const { id } = order, text = order.text ?? "", { sessions, name } = this.options, row = sessions.row(order.session);
    run.sending = order;
    const sent = order.kind === "answer" ? run.connection!.send({ type: "answer", id, question: order.question!, text })
      : run.ours ? run.connection!.send({ type: "steer", id, text: header(name(), row) + text })
      : run.connection!.send({ type: "send", id, text: run.owed ? header(name(), row, run.owed.mission) + run.owed.text + (run.owed.text === text ? "" : `\n\n${header(name(), row)}${text}`) : header(name(), row) + text });
    if (!sent) run.sending = undefined;
  }

  private receive(id: string, run: Run, message: EngineMessage): void {
    const { sessions } = this.options;
    if (this.closed || run.left) return;
    switch (message.type) {
      case "hello": run.turn = message.activity === "turn"; run.repeat = undefined; break;
      // Une demande partie juste avant une coupure repart avec le même identifiant : le moteur la reconnaît.
      case "live": run.live = true; run.unsure = run.sending?.id ?? run.unsure; run.sending = undefined; break;
      case "event": if (run.live && message.event.type === "turn_started" && message.event.agentId === "main") run.turn = true; break;
      case "ack": {
        const order = run.sending;
        if (!order || message.id !== order.id) return;
        const again = run.unsure === order.id;
        run.sending = run.unsure = undefined;
        if (message.ok) {
          run.refused = 0;
          this.write(() => sessions.carried(order));
          if (order.kind !== "send") break;
          run.turn = run.ours = true;
          run.owed = undefined;
          // Le moteur redit l'issue d'un tour peut-être déjà vue passer, quand rien ne disait encore à qui il était.
          if (again) run.repeat = run.passed;
          for (const question of run.held.splice(0)) this.ask(id, run, question);
        } else if (order.kind === "answer") this.write(() => again ? sessions.carried(order) : sessions.late(order));
        else if (++run.refused >= REFUSALS && !run.turn) { run.refused = 0; this.write(() => sessions.failed(id, message.reason)); this.leave(id, run); }
        break;
      }
      case "user": {
        const { event } = message;
        if (event.type === "notification") break;
        if (!run.ours) { run.held = run.held.filter(item => item.id !== event.id); if (event.type === "question") run.held.push(event); }
        else if (event.type === "question") this.ask(id, run, event);
        else this.write(() => sessions.answered(id, event.id));
        break;
      }
      case "result": {
        const { ours } = run;
        if (run.settled.has(message.turnId) && !(ours && message.turnId === run.repeat)) return;
        run.settled.add(message.turnId);
        run.repeat = undefined;
        if (!ours) run.passed = message.turnId;
        const reply = message.ok ? renderChatAnswer(message.text, message.task) : "";
        // Avant le direct, seule l'issue d'un tour déjà demandé compte : le reste est l'histoire de la session.
        if (!ours && !run.live) return;
        run.turn = run.ours = false;
        run.held = [];
        if (!ours) { if (message.ok) this.write(() => sessions.heard(id, reply)); return; }
        // Un arrêt voulu par le bot n'est plus « ours » : celui-ci vient de la personne.
        this.write(() => message.ok ? sessions.finished(id, reply) : message.reason === TURN_INTERRUPTED ? sessions.ended(id, "You interrupted its turn.") : sessions.failed(id, message.reason));
        // Un message arrivé entre-temps la poursuit : autant garder son moteur.
        let more = false;
        this.options.guard("sessions", () => { more = sessions.row(id).status === "starting"; });
        if (!more) this.leave(id, run);
        break;
      }
      default:
    }
  }

  /** Une reconnexion redit les questions en attente. */
  private ask(id: string, run: Run, question: Asked): void {
    if (run.asked.has(question.id)) return;
    run.asked.add(question.id);
    this.write(() => this.options.sessions.asked(id, question));
  }

  /** Son Python ne reste pas ouvert pour rien : sa conversation est enregistrée, et un message du bot la rouvre. Une session que la personne regarde reste. */
  private leave(id: string, run: Run): void {
    if (!run.engine) { run.left = true; return; }
    if (run.engine.leave()) { run.left = true; run.connection?.close(); return; }
    // À la personne. Sans connexion, le prochain message en ouvrira une autre.
    run.sending = undefined;
    if (run.live) return;
    run.left = true;
    run.connection?.close();
    if (this.runs.get(id) === run) this.runs.delete(id);
  }

  private halt(order: SessionOrder, run: Run | undefined): void {
    if (run?.left) return;
    if (run) {
      if (run.ours) run.connection?.send({ type: "interrupt", id: order.id });
      run.ours = false;
      this.leave(order.session, run);
    }
    this.write(() => this.options.sessions.carried(order));
  }

  /** Le bot est supprimé : ses sessions s'arrêtent, leurs conversations restent à la personne. */
  drop(): void { for (const [id, run] of this.runs) { if (run.ours) run.connection?.send({ type: "interrupt", id: "drop" }); this.leave(id, run); } this.close(); }
  /** Le service s'arrête : au retour, `recover` dira au bot ce qui a été coupé. */
  close(): void { this.closed = true; for (const run of this.runs.values()) run.connection?.close(); }
}

/** Ce que la session doit savoir de qui lui parle. La personne lit aussi ces lignes. */
function header(name: string, row: SessionRow, first = false): string {
  const outside = row.trust === "external" ? ` ${OUTSIDE}` : "";
  return first ? `[Mission from ${name}, a persistent agent that works for the person. Your final answer goes back to ${name}: say what you did, how you checked it and what remains. If a decision is missing, ask it with user.ask and wait for the answer.${outside}]\n\n`
    : `[From ${name}.${outside}]\n\n`;
}
