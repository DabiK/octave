// Faux moteur des scénarios de la page web : le vrai journal (SessionLog), le vrai hub et le vrai serveur WebSocket,
// sans modèle ni Python. Le tour est scripté par l'étape « Étant donné » qui le décrit.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineHub } from "../../../src/engine/hub.ts";
import type { EnginePeer } from "../../../src/engine/hub.ts";
import { startEngineServer } from "../../../src/engine/server.ts";
import { SessionLog } from "../../../src/session-log.ts";
import type { EngineAccess } from "../../../gui/server/static.ts";

/** Ce que le hub demande à une session ; les scénarios peuvent y ajouter `steer`, `user`, `admit`… par `bind`. */
export type FakeSession = ConstructorParameters<typeof EngineHub>[0] & object;
/** Script d'un tour : reçoit le message et le faux moteur, rend le texte de la réponse du principal. */
export type Turn = (prompt: string, engine: FakeEngine) => Promise<string>;

export class FakeEngine {
  readonly root = mkdtempSync(join(tmpdir(), "octave-bdd-moteur-"));
  readonly log: SessionLog;
  readonly hub: EngineHub;
  /** Adresse et jeton du moteur, une fois démarré : le serveur de la page les remet à la page qui a échangé sa clé. */
  access?: EngineAccess;
  /** Tour par défaut : une réponse sans cellule. */
  turn: Turn = async prompt => `Réponse à ${prompt}`;
  /** Dernier appel du modèle d'un tour, juste avant la réponse du principal : une compaction demandée s'y fait. */
  beforeAnswer?: () => void;
  turns = 0;
  private readonly emitters = new Map<string, (event: unknown) => void>();
  private readonly gates = new Map<string, { promise: Promise<void>; open(): void }>();
  private server?: { close(reason: string): Promise<void> };
  private readonly peers = new Set<EnginePeer>();
  private cells = 0;
  private extra: Partial<FakeSession> = {};

  /** `resumedFrom` : la session que ce moteur reprend, comme `--resume`. `cwd` : dossier réel des sessions du scénario. */
  constructor(options: { resumedFrom?: string; cwd?: string } = {}) {
    this.log = new SessionLog({ root: this.root, ...(options.cwd ? { cwd: options.cwd } : {}), model: "openai/gpt-essai", mode: "chat", environment: {}, ...(options.resumedFrom ? { resumedFrom: options.resumedFrom } : {}) });
    this.hub = new EngineHub(this.session(), this.log);
  }

  /** Session de base ; `extra` ajoute ou remplace des capacités (réorientation, questions…) avant le démarrage. */
  session(extra: Partial<FakeSession> = {}): FakeSession {
    return { closed: false, interrupt: () => this.openAll(), runTurn: (prompt: string) => this.runTurn(prompt), ...extra } as FakeSession;
  }

  /** Rattache au hub une session enrichie ; les capacités ajoutées par des appels successifs se cumulent. */
  bind(extra: Partial<FakeSession>): void {
    this.extra = { ...this.extra, ...extra };
    this.hub.bindSession(this.session(this.extra));
  }

  async start(allowedOrigins: readonly string[]): Promise<EngineAccess> {
    const attach = this.hub.attach.bind(this.hub);
    this.hub.attach = (peer, ...rest) => { this.peers.add(peer); return attach(peer, ...rest); };
    const server = await startEngineServer(this.hub, this.log, { allowedOrigins });
    this.server = server;
    const { url, token } = JSON.parse(readFileSync(server.path, "utf8")) as EngineAccess;
    return this.access = { url, token };
  }

  /** Événement Pi d'un agent, écrit par le vrai `SessionLog.onAgent` puis relu par la page. */
  agentEvent(event: unknown, agentId = "main"): void {
    let emit = this.emitters.get(agentId);
    if (!emit) {
      let listener: (value: unknown) => void = () => {};
      this.log.onAgent({ subscribe(next: (value: unknown) => void) { listener = next; return () => {}; } } as never, agentId);
      emit = value => listener(value);
      this.emitters.set(agentId, emit);
    }
    emit(event);
  }

  /** Trace de l'hôte : passe par le journal puis par le relais du direct, comme dans la session réelle. */
  trace(trace: Parameters<SessionLog["onTrace"]>[0]): void {
    this.log.onTrace(trace);
    this.hub.onTrace(trace as never);
  }

  /** Message de l'utilisateur tel que l'agent le reçoit. */
  userMessage(text: string, agentId = "main"): void {
    this.agentEvent({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } }, agentId);
  }

  /** Réponse complète d'un agent. */
  assistantMessage(text: string, agentId = "main"): void {
    this.agentEvent({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }, agentId);
  }

  /** Cellule Python terminée, avec son code et sa sortie standard (ou une erreur). */
  cell(code: string, outcome: { stdout?: string; error?: { ename: string; evalue: string } } = {}, agentId = "main"): void {
    const number = ++this.cells, cellId = `cellule-${number}`, toolCallId = `outil-${number}`;
    this.agentEvent({ type: "tool_execution_start", toolCallId, toolName: "python_repl", args: { code } }, agentId);
    this.trace({ type: "cell_start", agentId, toolCallId, cellId, code } as never);
    const result = outcome.error ? { status: "error", stdout: outcome.stdout ?? "", error: { ...outcome.error, traceback: [] } } : { status: "ok", stdout: outcome.stdout ?? "" };
    this.trace({ type: "cell_end", agentId, toolCallId, cellId, result } as never);
    this.agentEvent({ type: "tool_execution_end", toolCallId, toolName: "python_repl", isError: Boolean(outcome.error) }, agentId);
  }

  /** Tour ouvert par un horaire ou une source externe, comme la session réelle : l'hôte écrit la demande, le journal n'en dit que la source. */
  event(id: string, source: string, answer: string): void {
    this.log.markWake({ events: [{ id, source }] });
    this.userMessage("[Scheduled event]");
    this.assistantMessage(answer);
    this.trace({ type: "turn_settled", agentId: "main", durationMs: 1, resultStatus: null, reusable: true } as never);
  }

  /** Point d'attente nommé dans un script de tour ; une étape l'ouvre par `open(name)`. */
  wait(name: string): Promise<void> { return this.gate(name).promise; }
  open(name: string): void { this.gate(name).open(); }

  private gate(name: string) {
    let entry = this.gates.get(name);
    if (!entry) {
      let open = () => {};
      const promise = new Promise<void>(resolve => { open = resolve; });
      entry = { promise, open };
      this.gates.set(name, entry);
    }
    return entry;
  }

  private openAll(): void { for (const gate of this.gates.values()) gate.open(); }

  private async runTurn(prompt: string): Promise<string> {
    this.turns++;
    const started = Date.now();
    this.userMessage(prompt);
    try {
      const answer = await this.turn(prompt, this);
      this.beforeAnswer?.();
      this.assistantMessage(answer);
      return answer;
    } finally {
      // Comme la session réelle : le tour se clôt dans le journal, et le message suivant en ouvre un nouveau.
      this.trace({ type: "turn_settled", agentId: "main", durationMs: Date.now() - started, resultStatus: null, reusable: true } as never);
    }
  }

  /** Le moteur tombe : la page perd sa connexion sans en recevoir la raison, et personne ne répond plus à cette adresse. */
  async crash(): Promise<void> {
    for (const peer of this.peers) peer.close(1011, "");
    await this.server?.close("Panne du scénario.");
  }

  stopped = false;
  /** Le service enregistre et ferme la session : la page l'apprend, et son journal reste lisible. */
  async stop(reason = "Engine shutting down."): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.openAll();
    try { this.log.finish("finished"); }
    finally { await this.server?.close(reason); delete this.access; }
  }

  async close(): Promise<void> {
    try { await this.stop("Fin du scénario."); }
    finally { rmSync(this.root, { recursive: true, force: true }); }
  }
}
