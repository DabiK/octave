import type { UserEvent } from "../user-channel.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AgentRunError } from "../agent-run.ts";
import type { AgentSession } from "../session.ts";
import type { SessionEvent, SessionLog } from "../session-log.ts";
import { EngineLiveRelay, wireCopy } from "./live-relay.ts";
import { ENGINE_PROTOCOL, parseCommand } from "./protocol.ts";
import type { EngineActivity, EngineMessage, EngineResult } from "./protocol.ts";
import type { TaskResult } from "../task-result.ts";

export interface EnginePeer {
  send(json: string): void;
  close(code: number, reason: string): void;
  buffered(): number;
}
type EngineSession = Pick<AgentSession, "runTurn" | "interrupt" | "closed"> & Partial<Pick<AgentSession, "result" | "steer" | "user">>;
interface HubOptions { maxBufferedBytes?: number; signal?: AbortSignal; unavailableReason?: string }

export class EngineHub {
  private readonly peers = new Map<EnginePeer, number>();
  private peerGeneration = 0;
  private readonly results = new Map<number, EngineResult[]>();
  private readonly unsubscribe: () => void;
  private readonly maxBufferedBytes: number;
  private session?: EngineSession;
  private readonly log: SessionLog;
  private readonly options: HubOptions;
  private unavailableReason?: string;
  private readonly relay: EngineLiveRelay;
  private pending?: Promise<void>;
  private turnId?: string;
  private closing?: string;

  constructor(session: EngineSession | undefined, log: SessionLog, options: HubOptions = {}) {
    this.log = log;
    this.options = options;
    if (session) this.bindSession(session, options.unavailableReason);
    else this.unavailableReason = options.unavailableReason;
    this.maxBufferedBytes = options.maxBufferedBytes ?? 1024 * 1024;
    this.relay = new EngineLiveRelay(text => log.mask(text), () => {
      if (!this.peers.size) return;
      const generation = this.peerGeneration;
      return message => this.broadcast(message, generation);
    });
    this.unsubscribe = log.subscribe(event => {
      if (this.pending && this.turnId === undefined && event.type === "turn_started" && event.agentId === "main" && event.turnId) this.turnId = event.turnId;
      this.broadcast({ type: "event", event });
    });
  }

  bindSession(session: EngineSession, unavailableReason?: string): void {
    this.session = session;
    this.unavailableReason = unavailableReason;
    session.user?.connect(event => this.broadcast(this.userFrame(event)), true);
  }

  private userFrame(event: UserEvent): EngineMessage {
    return { type: "user", event: wireCopy(event, text => this.log.mask(text)) as UserEvent };
  }

  get onAgent(): EngineLiveRelay["onAgent"] { return this.relay.onAgent; }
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
    // Un client qui reprend au seq d'ancrage a pu perdre le result qui le suivait : il le reçoit de nouveau et le dédoublonne par turnId.
    if (since) for (const result of this.results.get(since) ?? []) if (!this.send(peer, result)) return;
    for (const line of readFileSync(this.log.path, "utf8").split("\n").slice(0, -1)) {
      const event = JSON.parse(line) as SessionEvent;
      if (event.seq <= since) continue;
      if (!this.send(peer, { type: "event", event })) return;
      seq = event.seq;
      for (const result of this.results.get(seq) ?? []) if (!this.send(peer, result)) return;
    }
    if (!this.send(peer, { type: "live", seq })) return;
    this.peers.set(peer, ++this.peerGeneration);
    for (const question of this.session?.user?.pending() ?? []) if (!this.send(peer, this.userFrame(question))) return;
  }

  detach(peer: EnginePeer): void { this.peers.delete(peer); }

  handle(peer: EnginePeer, text: string): void {
    if (!this.peers.has(peer)) return;
    const command = parseCommand(text);
    if (command.type === "error" || command.type === "ack") { this.send(peer, command); return; }
    const { id } = command;
    if (command.type === "interrupt") {
      const pending = this.pending;
      if (pending) queueMicrotask(() => { if (this.pending === pending) this.session?.interrupt(); });
      this.send(peer, { type: "ack", id, ok: true });
      return;
    }
    const session = this.session;
    if (command.type === "answer") {
      try {
        if (!this.pending || !session?.user) throw new AgentRunError("Aucune question en cours.");
        session.user.answer(command.question, command.text);
        this.send(peer, { type: "ack", id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id, ok: false, reason: error instanceof AgentRunError ? error.message : "Réponse refusée." });
      }
      return;
    }
    if (command.type === "steer") {
      try {
        if (!this.pending || !session?.steer) throw new AgentRunError("Aucun tour à réorienter.");
        session.steer(command.text);
        this.send(peer, { type: "ack", id, ok: true });
      } catch (error) {
        this.send(peer, { type: "ack", id, ok: false, reason: error instanceof AgentRunError ? error.message : "Correction refusée." });
      }
      return;
    }
    const reason = this.activity === "closed" ? "Session fermée."
      : this.pending ? "Une demande est déjà en cours." : this.unavailableReason;
    if (reason || !session) { this.send(peer, { type: "ack", id, ok: false, reason: reason ?? "Session fermée." }); return; }
    this.turnId = undefined;
    this.pending = Promise.resolve().then(() => this.runTurn(session, command.text));
    this.send(peer, { type: "ack", id, ok: true });
  }

  async waitForTurn(): Promise<void> { await this.pending; }

  close(reason: string): void {
    this.closing = reason;
    this.unsubscribe();
    this.relay.close();
    for (const peer of this.peers.keys()) {
      this.send(peer, { type: "closing", reason }, false);
      if (this.peers.has(peer)) this.closePeer(peer, 1001, reason);
    }
  }

  private async runTurn(session: EngineSession, text: string): Promise<void> {
    let result: EngineResult;
    try {
      const answer = await session.runTurn(text, this.options.signal);
      const task = session.result && wireCopy(session.result, value => this.log.mask(value)) as TaskResult;
      result = { type: "result", turnId: this.turnId ?? this.fallbackTurnId(), ok: true, text: this.log.mask(answer), ...(task ? { task } : {}) };
    } catch (error) {
      const reason = error instanceof AgentRunError ? error.message : "Échec de la requête.";
      const turnId = this.turnId ?? this.fallbackTurnId();
      this.log.turnFailed(reason, turnId);
      result = { type: "result", turnId, ok: false, reason: this.log.mask(reason) };
    }
    const seq = this.log.lastSeq;
    const previous = this.results.get(seq);
    if (previous) previous.push(result);
    else this.results.set(seq, [result]);
    this.pending = undefined;
    this.broadcast(result);
  }

  private fallbackTurnId(): string { return `${this.log.identity.sessionId}:${randomUUID()}`; }

  private broadcast(message: EngineMessage, generation = this.peerGeneration): void {
    const json = JSON.stringify(message);
    for (const [peer, attached] of this.peers) if (attached <= generation) this.send(peer, json);
  }

  private send(peer: EnginePeer, message: EngineMessage | string, enforceLimit = this.peers.has(peer)): boolean {
    try {
      if (enforceLimit && peer.buffered() > this.maxBufferedBytes) {
        this.closePeer(peer, 1008, "Client trop lent.");
        return false;
      }
      peer.send(typeof message === "string" ? message : JSON.stringify(message));
      return true;
    } catch {
      this.closePeer(peer, 1011, "Envoi impossible.");
      return false;
    }
  }

  private closePeer(peer: EnginePeer, code: number, reason: string): void {
    this.detach(peer);
    try { peer.close(code, reason); } catch { /* Le transport peut déjà être fermé. */ }
  }
}
