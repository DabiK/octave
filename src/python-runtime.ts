import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { localKernel, localKernelRoot } from "./infra/local-kernel.ts";
import { SESSION_ID_PATTERN } from "./session-log.ts";
import type { KernelLaunch, KernelLauncher, KernelProcess } from "./ports/kernel.ts";
import { ReplImages } from "./repl-images.ts";

type CompletedStatus = "ok" | "error" | "wait_interrupted";

export type RuntimeEvent =
  | { event: "ready"; protocol: number; python: string }
  | { event: "stdout" | "stderr"; id: string | null; text: string }
  | { event: "result"; id: string; text: string }
  | { event: "error"; id: string | null; ename: string; evalue: string; traceback: string[] }
  | { event: "done"; id: string; status: CompletedStatus }
  | { event: "host_request"; id: string; owner?: string | null; data: Record<string, unknown> }
  | { event: "display"; id: string | null; data: Record<string, unknown> };

/** `cell` porte l'annulation de la cellule vivante ; `origin` identifie aussi celle d'une tâche qui lui survit. */
export type HostRequestHandler = (data: Record<string, unknown>, signal: AbortSignal, cell?: string, origin?: string) => Promise<unknown>;

export interface CellResult {
  id: string;
  status: CompletedStatus | "running";
  elapsedMs?: number;
  stdout: string;
  stderr: string;
  result: string;
  truncated: boolean;
  /** Units missing from each truncated channel. Absent from captures saved by earlier versions. */
  lost?: Partial<Record<Channel, number>>;
  error?: { ename: string; evalue: string; traceback: string[] };
  /** Exception name cut to 120 units, for headers and logs. */
  errorType?: string;
}

const CHANNELS = ["stdout", "stderr", "result", "error.ename", "error.evalue", "error.traceback"] as const;
export type Channel = typeof CHANNELS[number];

/** The channels a cell can be reread by, in display order. */
export function cellChannels(cell: CellResult): Record<Channel, string> {
  return { stdout: cell.stdout, stderr: cell.stderr, result: cell.result, "error.ename": cell.error?.ename ?? "",
    "error.evalue": cell.error?.evalue ?? "", "error.traceback": cell.error?.traceback.join("") ?? "" };
}

/**
 * Bound a text and keep both ends: the start gives the context, the end usually gives the outcome.
 * The mark says what is missing and counts within `limit`. `total` counts units already dropped from the middle.
 */
export function clip(text: string, limit: number, reason: string, total = text.length): { text: string; omitted: number } {
  if (total <= limit) return { text, omitted: 0 };
  const mark = (omitted: number) => `\n[... ${omitted} UTF-16 code units ${reason} ...]\n`;
  const room = limit - mark(total).length;
  if (room < 0) return { text: "", omitted: total };
  const half = Math.floor(room / 2);
  // A surrogate pair cut in two is dropped whole.
  const head = text.slice(0, room - half).replace(/[\uD800-\uDBFF]$/, "");
  const tail = text.slice(text.length - half).replace(/^[\uDC00-\uDFFF]/, "");
  const omitted = total - head.length - tail.length;
  return { text: head + mark(omitted) + tail, omitted };
}

interface PendingCell {
  value: CellResult;
  started: number;
  budget?: number;
  resumed: number;
  timer?: ReturnType<typeof setTimeout>;
  background: boolean;
  turnEnded?: boolean;
  controller: AbortController;
  completion: Promise<void>;
  finish: () => void;
  cleanup: () => void;
  receipt?: (id: string, failed: boolean) => void;
  wait?: { target: string; release: (reason?: Error | "correction") => void };
  delta?: PendingCell["captured"];
  internal: boolean;
  onDisplay?: (data: Record<string, unknown>) => void;
  captured: Record<Channel, { text: string; received: number }>;
  resolve: (value: CellResult) => void;
  reject: (error: Error) => void;
  interruptDeadline?: ReturnType<typeof setTimeout>;
}

function buffers(): PendingCell["captured"] {
  return Object.fromEntries(CHANNELS.map(channel => [channel, { text: "", received: 0 }])) as PendingCell["captured"];
}

export type CellObserver = (event: { type: string; cellId: string; [key: string]: unknown }) => void;

export const MAX_CELL_CHARS = 32_768;
export const DEFAULT_DISPLAY_CHARS = 4_096;
export const OUTPUT_HISTORY_CELLS = 64;
export const MAX_OUTPUT_PAGE_CHARS = MAX_CELL_CHARS;
export const TRUNCATION_NOTICE = `[capture truncated: limit of ${MAX_CELL_CHARS} UTF-16 code units per channel]`;
// Vendor owned-bash cancellation can spend 0.5 s TERM grace + 2 s confirming
// group death. Leave protocol/scheduling room before declaring the kernel lost.
// This deadline starts only on interruption, never on a running task/model.
const INTERRUPT_GRACE_MS = 4_000;

export interface RuntimeOptions {
  displayChars?: number;
  kernel?: { launcher: KernelLauncher; launch: Omit<KernelLaunch, "cwd"> };
  sessionId?: string;
}
export interface RuntimeHistory { sequence: number; outputs: [string, CellResult][] }

const DEFAULT_READY_MS = 5_000;
const seconds = (ms: number) => (ms / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 });

/** Échec entre le lancement et ready. Porte l’attente et la taille de stderr, jamais son contenu. */
export class PythonStartError extends Error {
  override readonly name = "PythonStartError";
  readonly stage = "ready" as const;
  readonly elapsedMs: number;
  readonly stderrChars: number;
  constructor(message: string, elapsedMs: number, stderrChars: number, options?: ErrorOptions) {
    super(message, options);
    this.elapsedMs = elapsedMs;
    this.stderrChars = stderrChars;
  }
}

/** Processus et corrélation JSONL seulement ; l'exécution reste dans le runtime upstream. */
export class PythonRuntime {
  readonly cwd: string;
  readonly process: KernelProcess;
  private readonly allowHostImages: boolean;
  private readonly lifetime = new AbortController();
  hasCorrection?: () => boolean;
  private readonly hostHandler?: HostRequestHandler;
  readonly exited: Promise<void>;
  private readonly ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private readonly cells = new Map<string, PendingCell>();
  private foreground?: PendingCell;
  private readonly deltas = new Map<string, CellResult>();
  private hostRequests = 0;
  private readonly waits = new Map<string, AbortController>();
  private sequence = 0;
  private internalSequence = 0;
  private closing?: Promise<void>;
  private failure?: Error;
  private cleanupFailure?: Error;
  private readonly onEvent: (event: RuntimeEvent) => void;
  private readonly onCell?: CellObserver;
  readonly displayChars: number;
  readonly images = new ReplImages();
  private readonly notices = new Map<string, string[]>();
  private inheritedThrough = 0;

  workerNotice(cell: string | undefined, text: string) {
    if (!cell || !this.cells.has(cell)) return;
    const notices = this.notices.get(cell) ?? [];
    notices.push(text);
    this.notices.set(cell, notices);
  }

  takeNotices(id: string) {
    const notices = this.notices.get(id) ?? [];
    this.notices.delete(id);
    return notices;
  }

  endTurn() {
    for (const cell of this.cells.values()) if (cell.background) cell.turnEnded = true;
  }

  readonly processNotices: string[] = [];
  private readonly outputs = new Map<string, CellResult>();
  private readonly calls = new Map<string, string>();
  private stderrChars = 0;
  private started = { launchMs: 0, readyMs: 0 };
  /** Durées du lancement (environnement compris) et de l’attente de ready, pour le journal. */
  get startup(): { readonly launchMs: number; readonly readyMs: number } { return this.started; }
  /**
   * Entre deux cellules de l'agent : `python_repl` l'attend après chaque cellule, avant de rendre son résultat.
   * Le kernel est alors libre et la cellule suivante ne peut pas encore partir. Absent, il ne coûte rien.
   */
  afterCell?: (signal?: AbortSignal) => Promise<void>;

  get activeCellId(): string | undefined { return this.foreground?.value.id; }
  get hasBackground(): boolean { return this.cells.size > Number(!!this.foreground); }
  /** Une cellule de l'agent travaille en arrière-plan. Une lecture de l'hôte, abandonnée, attend seulement son tour. */
  get hasBackgroundCode(): boolean { return [...this.cells.values()].some(cell => cell !== this.foreground && !cell.internal); }
  get hasActiveHostRequest(): boolean { return this.hostRequests > 0; }
  get usable(): boolean { return !this.failure && !this.closing && this.process.exitCode === null && this.process.signalCode === null; }

  private constructor(child: KernelProcess, cwd: string, displayChars: number, allowHostImages: boolean,
    onEvent: (event: RuntimeEvent) => void, hostHandler?: HostRequestHandler, onCell?: CellObserver) {
    this.process = child;
    this.displayChars = displayChars;
    this.allowHostImages = allowHostImages;
    this.cwd = cwd;
    this.hostHandler = hostHandler;
    this.onEvent = onEvent;
    this.onCell = onCell;
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.exited = child.closed.then(() => {
      this.fail(new Error(`Python exited (code=${child.exitCode}, signal=${child.signalCode}).`));
    }, error => {
      this.cleanupFailure = error instanceof Error ? error : new Error(String(error));
      this.fail(this.cleanupFailure);
    });
    this.process.stdin.on("error", error => this.fail(error));
    // stderr natif est drainé sans le confondre avec les événements stderr JSONL.
    this.process.stderr.on("error", error => this.fail(error));
    this.process.stderr.on("data", chunk => { this.stderrChars += String(chunk).length; });
    const lines = createInterface({ input: this.process.stdout });
    lines.on("error", error => this.fail(error));
    lines.on("line", line => {
      try {
        const event: RuntimeEvent = JSON.parse(line);
        if (!event || typeof event.event !== "string") throw new Error("Invalid JSONL event.");
        this.handle(event);
      } catch (error) {
        // Le message de JSON.parse recopierait la ligne : une sortie Python qui ne doit pas atteindre le journal.
        this.fail(error instanceof SyntaxError ? new Error("Could not parse a line from Python stdout.")
          : error instanceof Error ? error : new Error(String(error)));
        this.process.kill("SIGKILL");
      }
    });
  }

  static async start(onEvent: (event: RuntimeEvent) => void = () => {}, hostHandler?: HostRequestHandler, cwd?: string, onCell?: CellObserver, options: RuntimeOptions = {}): Promise<PythonRuntime> {
    const displayChars = options.displayChars ?? DEFAULT_DISPLAY_CHARS;
    if (!Number.isSafeInteger(displayChars) || displayChars < 1024 || displayChars > MAX_CELL_CHARS) {
      throw new Error(`displayChars: expected 1024..${MAX_CELL_CHARS} UTF-16 code units.`);
    }
    const sessionId = options.sessionId;
    if (sessionId !== undefined && (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId))) {
      throw new Error("sessionId: a full UUID is required.");
    }
    const directory = resolve(cwd ?? localKernelRoot);
    const { kernel } = options;
    const { launcher, launch } = kernel ?? { launcher: localKernel, launch: { agentId: "main", kind: "main" } };
    const signal = kernel?.launch.signal;
    signal?.throwIfAborted();
    const launched = Date.now();
    const child = await launcher.start({ ...launch, cwd: directory, ...(sessionId !== undefined ? { sessionId } : {}) });
    const runtime = new PythonRuntime(child, directory, displayChars, !kernel, onEvent, hostHandler, onCell);
    const waiting = Date.now();
    const timeout = child.readyTimeoutMs ?? DEFAULT_READY_MS;
    const stop = (error: Error) => {
      if (runtime.failure) return;
      runtime.fail(error);
      child.kill("SIGKILL");
    };
    const abort = () => stop(signal?.reason instanceof Error ? signal.reason : new DOMException("Python startup canceled.", "AbortError"));
    const late = () => stop(new PythonStartError(child.readyTimeoutMs === undefined
      ? "Python: timed out waiting for ready. Run octave update to repair Python."
      : `Python: not ready after ${seconds(timeout)} s, including sandbox startup.`, timeout, runtime.stderrChars));
    // L'hôte a pu passer ce délai à charger ses propres modules : lire d'abord ce que Python a déjà répondu.
    let expired: ReturnType<typeof setImmediate> | undefined;
    const deadline = setTimeout(() => { expired = setImmediate(late); }, timeout);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try {
      await runtime.ready;
      signal?.throwIfAborted();
      runtime.started = { launchMs: waiting - launched, readyMs: Date.now() - waiting };
      return runtime;
    } catch (error) {
      const elapsed = Date.now() - waiting;
      // L'erreur de démarrage passe avant celle de la fermeture (une VM qui ne s'arrête pas proprement, par exemple).
      await runtime.close().catch(() => {});
      // Une annulation reste une annulation ; un kernel mort avant ready dit combien il a écrit sur stderr.
      if (error instanceof PythonStartError || signal?.aborted || !(error instanceof Error)) throw error;
      throw new PythonStartError(error.message, elapsed, runtime.stderrChars, { cause: error });
    } finally {
      signal?.removeEventListener("abort", abort);
      clearTimeout(deadline);
      clearImmediate(expired);
    }
  }

  private fail(error: Error): void {
    this.failure ??= error;
    this.lifetime.abort();
    this.readyReject(error);
    for (const cell of this.cells.values()) {
      this.remove(cell);
      if (!cell.internal) this.onCell?.({ type: "cell_failure", cellId: cell.value.id, error: { name: error.name, message: error.message } });
      cell.reject(error);
    }
  }

  private send(request: object): void {
    if (this.failure) throw this.failure;
    this.process.stdin.write(JSON.stringify(request) + "\n");
  }

  private handle(event: RuntimeEvent): void {
    const pending = "id" in event && event.id ? this.cells.get(event.id) : undefined;
    if (event.event === "host_request" && event.data.type === "bot.outbox.send" && event.data.files !== undefined) {
      // L’enveloppe IPC n’est pas un événement de conversation, même pour les observateurs en mémoire.
      this.onEvent({ ...event, data: { type: event.data.type } });
    } else if (event.event === "host_request" && event.data.authorize !== undefined) {
      // Une fermeture sérialisée peut contenir des valeurs privées du parent. Jamais de copie vers les observateurs.
      this.onEvent({ ...event, data: { ...event.data, authorize: true } });
    } else if (!pending?.internal) this.onEvent(event);
    if (event.event === "ready") {
      if (event.protocol !== 3) throw new Error(`Unsupported Python protocol ${event.protocol}.`);
      this.readyResolve();
    } else if (event.event === "host_request") {
      // Ne jamais attendre ici : la cellule attend sa réponse sur ce même lecteur. Une requête détachée (gestionnaire
      // d'un widget) n'appartient à aucune cellule : elle ne suit que le kernel, jamais la cellule qui tourne à son arrivée.
      const detached = event.data.detached === true;
      const owner = detached ? undefined : event.owner === undefined ? this.foreground : this.cells.get(event.owner ?? "");
      const signal = owner ? AbortSignal.any([this.lifetime.signal, owner.controller.signal]) : this.lifetime.signal;
      void this.replyToHost(event, signal, detached, owner);
    } else if (pending && "id" in event && event.id) {
      if (event.event === "display") pending.onDisplay?.(event.data);
      else if (event.event === "stdout" || event.event === "stderr") this.capture(pending, event.event, event.text);
      else if (event.event === "result") this.capture(pending, "result", event.text);
      else if (event.event === "error") {
        pending.value.errorType = event.ename.slice(0, 120);
        this.capture(pending, "error.ename", event.ename);
        this.capture(pending, "error.evalue", event.evalue);
        this.capture(pending, "error.traceback", event.traceback.join(""));
      } else if (event.event === "done") {
        clearTimeout(pending.interruptDeadline);
        pending.value.status = event.status;
        const lengths = this.settle(pending);
        if (!pending.internal) {
          this.outputs.set(event.id, structuredClone(pending.value));
          if (pending.delta) this.deltas.set(event.id, this.snapshot(pending, pending.delta));
          if (this.outputs.size > OUTPUT_HISTORY_CELLS) {
            const oldest = this.outputs.keys().next().value!;
            this.outputs.delete(oldest);
            this.deltas.delete(oldest);
            this.images.discard(oldest);
            this.notices.delete(oldest);
          }
          this.onCell?.({ type: "cell_end", cellId: event.id, result: pending.value,
            lengths, lengthUnit: "JS UTF-16 code units", upstreamOmitted: "unknown" });
        }
        this.remove(pending);
        if (this.foreground?.wait?.target === event.id) this.foreground.wait.release();
        try { pending.receipt?.(event.id, event.status === "error"); }
        catch (error) {
          if (!pending.background) { pending.reject(error as Error); return; }
          // A failed late receipt remains unknown on disk. Never retry the code.
        }
        pending.resolve(pending.value);
      }
    }
  }

  private async replyToHost(event: Extract<RuntimeEvent, { event: "host_request" }>, signal: AbortSignal, detached = false, owner?: PendingCell): Promise<void> {
    // Une requête détachée n'occupe aucune cellule : l'écoute permanente d'un widget ne bloque pas l'inventaire des noms.
    const counted = !detached;
    if (counted) this.hostRequests++;
    try {
      let data: object;
      try {
        // Une cellule interrompue retire son attente : un refus remplacerait son KeyboardInterrupt par une erreur ordinaire.
        if (event.data.type !== "repl.cancel_wait" && event.data.type !== "wait.cancel") signal.throwIfAborted();
        if (event.data.type === "repl.wait") data = { status: "ok", result: await this.waitForCell(owner, event.data, signal) };
        else if (event.data.type === "repl.cancel_wait") {
          owner?.wait?.release(new Error("Wait cancelled."));
          data = { status: "ok", result: true };
        } else if (event.data.type === "repl.read") data = { status: "ok", result: this.readOutput(event.data) };
        else if (event.data.type === "repl.image") {
          if (!this.allowHostImages) throw new Error("repl.image is unavailable with an injected kernel.");
          const cell = owner?.value.id;
          if (!cell || owner?.internal || event.data.cell !== cell) throw new Error("Image outside a cell.");
          data = { status: "ok", result: await this.images.add(event.data.path, cell, signal) };
        } else if (event.data.type === "process.exit") {
          const { pid, code } = event.data;
          if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(code)) throw new Error("Invalid process notification.");
          this.processNotices.push(`[Process exited · pid ${pid} · code ${code}]`);
          if (this.processNotices.length > 32) this.processNotices.shift();
          data = { status: "ok", result: true };
        } else {
          if (owner?.turnEnded && /^(task|rlm|user|team|reminder|compaction)\./.test(String(event.data.type)))
            throw new Error("The originating turn has ended.");
          if (!this.hostHandler) throw new Error(`Unsupported host_request: ${event.data.type}`);
          const { type, waitId } = event.data;
          if (type === "wait.cancel" && typeof waitId === "string") {
            this.waits.get(waitId)?.abort();
            data = { status: "ok", result: true };
          } else if ((type === "task.spawn" || type === "rlm.run" || type === "task.wait" || type === "rlm.collect" || type === "user.wait" || type === "ui.wait" || type === "ui.next" || type === "decide.classify") && typeof waitId === "string") {
            if (this.waits.has(waitId)) throw new Error("Wait ID already in use.");
            const wait = new AbortController();
            this.waits.set(waitId, wait);
            try { data = { status: "ok", result: await this.hostHandler(event.data, AbortSignal.any([signal, wait.signal]), owner?.value.id) }; }
            finally { this.waits.delete(waitId); }
          } else data = { status: "ok", result: await this.hostHandler(event.data, signal, owner?.value.id, detached ? undefined : event.owner ?? undefined) };
        }
      } catch (error) {
        data = { status: "error", error: error instanceof Error ? error.message : "Host request failed." };
      }
      // Même pendant la fermeture, tant que Python peut lire : le nettoyage d'une cellule attend cette réponse.
      if (!this.failure && this.process.stdin.writable) {
        try { this.send({ type: "host_reply", id: event.id, data }); }
        catch (error) { this.fail(error instanceof Error ? error : new Error("host_reply failed.")); }
      }
    } finally { if (counted) this.hostRequests--; }
  }

  /** Capture of a cell among the last ones finished, or its current state while it runs. */
  retained(id: string): CellResult | undefined {
    const active = this.cells.get(id);
    return active && !active.internal ? { ...this.snapshot(active), status: "running" } : this.outputs.get(id);
  }

  /** Cell started by a tool call, known before the call returns its result. */
  cellOf(call: string): string | undefined { return this.calls.get(call); }
  /** A new response starts: some providers reuse the same tool call ids in each one. */
  forgetCalls(): void { this.calls.clear(); }

  /** Read retained host data only: never execute another cell while host_request is pending. */
  private readOutput(data: Record<string, unknown>) {
    if (typeof data.cell !== "string") throw new Error("repl.read: cell is required.");
    const cell = this.retained(data.cell);
    if (!cell) throw new Error("repl.read: unknown or expired cell in this runtime.");
    const channels: Record<string, string> = cellChannels(cell);
    if (typeof data.channel !== "string" || !Object.hasOwn(channels, data.channel)) throw new Error("repl.read: invalid channel.");
    const text = channels[data.channel]!;
    const offset = Number(data.offset), limit = Number(data.limit);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_OUTPUT_PAGE_CHARS) {
      throw new Error(`repl.read: offset must be 0..size and limit must be 1..${MAX_OUTPUT_PAGE_CHARS} UTF-16 code units.`);
    }
    const end = Math.min(offset + limit, text.length);
    return { cell: cell.id, channel: data.channel, offset, totalChars: text.length, text: text.slice(offset, end),
      next: end < text.length ? end : null, captureTruncated: cell.lost ? Object.hasOwn(cell.lost, data.channel) : cell.truncated, upstreamOmitted: "unknown", lengthUnit: "UTF-16 code units" };
  }

  /** Cell numbering and retained outputs, so a fork keeps reading the cells its transcript cites. */
  captureHistory(): RuntimeHistory { return { sequence: this.sequence, outputs: structuredClone([...this.outputs]) }; }

  adoptHistory(history: RuntimeHistory): void {
    if (this.cells.size) throw new Error("REPL history: runtime busy.");
    // Never reuse an id this runtime already issued for its own bootstrap cells.
    this.sequence = Math.max(this.sequence, history.sequence);
    this.inheritedThrough = this.sequence;
    this.outputs.clear();
    this.deltas.clear();
    for (const [id, cell] of structuredClone(history.outputs)) this.outputs.set(id, cell);
  }

  /** Each channel has its own bound, so a chatty stdout never costs the error. Only the middle is ever dropped. */
  private capture(pending: PendingCell, channel: Channel, text: string): void {
    this.append(pending.captured[channel], text);
    if (pending.delta) this.append(pending.delta[channel], text);
  }

  private append(captured: PendingCell["captured"][Channel], text: string) {
    captured.received += text.length;
    captured.text += text;
    // Slack between two cuts, so many small writes do not copy the buffer each time.
    if (captured.text.length > 4 * MAX_CELL_CHARS) {
      captured.text = captured.text.slice(0, MAX_CELL_CHARS) + captured.text.slice(-MAX_CELL_CHARS);
    }
  }

  /** Write the bounded channels into the cell. Returns lengths of original output, marks excluded. */
  private settle({ value, captured }: Pick<PendingCell, "value" | "captured">) {
    const kept = Object.fromEntries(CHANNELS.map(channel =>
      [channel, clip(captured[channel].text, MAX_CELL_CHARS, "lost: capture limit", captured[channel].received)])) as Record<Channel, ReturnType<typeof clip>>;
    value.stdout = kept.stdout.text;
    value.stderr = kept.stderr.text;
    value.result = kept.result.text;
    if (value.errorType !== undefined) {
      value.error = { ename: kept["error.ename"].text, evalue: kept["error.evalue"].text, traceback: [kept["error.traceback"].text] };
    }
    const lost = CHANNELS.filter(channel => kept[channel].omitted > 0);
    value.truncated = lost.length > 0;
    if (value.truncated) value.lost = Object.fromEntries(lost.map(channel => [channel, kept[channel].omitted]));
    return Object.fromEntries(CHANNELS.map(channel => {
      const { received } = captured[channel], { omitted } = kept[channel];
      return [channel, { received, retained: received - omitted, omitted, truncated: omitted > 0 }];
    }));
  }

  private interrupt(id: string): void {
    const pending = this.cells.get(id);
    // Agent/session teardown may follow AbortSignal cancellation while the
    // cell is already in its finally. Join that same cancellation and deadline.
    if (!pending || pending.value.id !== id || pending.interruptDeadline) return;
    clearTimeout(pending.timer);
    pending.controller.abort();
    this.send({ type: "interrupt", id });
    pending.interruptDeadline = setTimeout(() => {
      this.fail(new Error(`Python: no response to interrupt for ${id}.`));
      this.process.kill("SIGKILL");
    }, INTERRUPT_GRACE_MS);
  }

  private remove(cell: PendingCell) {
    clearTimeout(cell.timer);
    clearTimeout(cell.interruptDeadline);
    cell.cleanup();
    cell.wait?.release(new Error("Cell ended."));
    this.cells.delete(cell.value.id);
    if (this.foreground === cell) this.foreground = undefined;
    cell.finish();
  }

  private snapshot(cell: PendingCell, captured = cell.captured): CellResult {
    const value = { ...cell.value, lost: undefined };
    this.settle({ value, captured });
    return value;
  }

  private resumeBudget(cell: PendingCell) {
    if (cell.budget === undefined || cell.background || cell.interruptDeadline || cell.wait) return;
    cell.resumed = performance.now();
    cell.timer = setTimeout(() => this.background(cell.value.id), Math.ceil(cell.budget));
  }

  /** The tool returns once. Only the Python done frame completes the operation. */
  background(id: string): boolean {
    const cell = this.foreground;
    if (!cell || cell.value.id !== id || cell.budget === undefined || cell.interruptDeadline || this.closing) return false;
    clearTimeout(cell.timer);
    cell.background = true;
    this.foreground = undefined;
    // A manual yield ends the voluntary wait like a timeout. Never leave a chain of waiters.
    cell.wait?.release();
    const result = this.snapshot(cell);
    result.status = "running";
    result.elapsedMs = Math.round(performance.now() - cell.started);
    cell.delta = buffers();
    if (!cell.internal) this.onCell?.({ type: "cell_background", cellId: id });
    cell.resolve(result);
    return true;
  }

  correctWait() {
    this.foreground?.wait?.release("correction");
  }

  private async waitForCell(owner: PendingCell | undefined, data: Record<string, unknown>, signal: AbortSignal) {
    const { cell: id, timeout } = data;
    if (!owner || owner.internal || owner !== this.foreground || owner.wait || typeof id !== "string" || id === owner.value.id)
      throw new Error("repl.wait requires a foreground cell and a different target in this kernel.");
    if (timeout !== null && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout < 0 || timeout > 2147483))
      throw new Error("Invalid repl.wait timeout.");
    if (/^cell-[1-9]\d*$/.test(id) && Number(id.slice(5)) <= this.inheritedThrough) throw new Error("Use repl.read for captures inherited from another kernel.");
    const target = this.cells.get(id);
    if (target && !target.background) throw new Error("Cannot wait on the foreground cell.");
    if (target && timeout !== 0) {
      clearTimeout(owner.timer);
      if (owner.budget !== undefined) owner.budget = Math.max(0, owner.budget - (performance.now() - owner.resumed));
      try {
        const reason = await new Promise<"correction" | undefined>((resolve, reject) => {
          const abort = () => release(new Error("Wait interrupted."));
          const timer = timeout === null ? undefined : setTimeout(() => release(), Math.ceil(timeout * 1000));
          const release = (reason?: Error | "correction") => {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            owner.wait = undefined;
            if (reason instanceof Error) reject(reason); else resolve(reason);
          };
          owner.wait = { target: id, release };
          signal.addEventListener("abort", abort, { once: true });
          if (this.hasCorrection?.()) this.correctWait();
        });
        // Leave the target's unread output and images for the next explicit wait.
        if (reason === "correction") return { interrupted: true };
      } finally { this.resumeBudget(owner); }
    }
    const active = this.cells.get(id);
    const result = active ? this.snapshot(active, active.delta) : this.deltas.get(id) ?? this.outputs.get(id);
    if (!result) throw new Error("repl.wait: unknown or expired cell in this kernel.");
    if (active) {
      result.status = "running";
      active.delta = buffers();
    } else {
      this.deltas.set(id, { ...result, stdout: "", stderr: "" });
    }
    this.images.transfer(id, owner.value.id);
    for (const notice of this.takeNotices(id)) this.workerNotice(owner.value.id, notice);
    return { ...result, cell: id, error: result.error ?? null };
  }

  async execute(code: string, signal?: AbortSignal, { internal = false, numbered = true, onDisplay, yieldMs, receipt, call }: {
    internal?: boolean; numbered?: boolean; onDisplay?: PendingCell["onDisplay"];
    /** Tool call that runs this cell. */
    call?: string;
    yieldMs?: number; receipt?: PendingCell["receipt"];
  } = {}): Promise<CellResult> {
    if (this.closing) throw new Error("Python is shutting down.");
    if (this.failure) throw this.failure;
    if (this.foreground) throw new Error("A Python cell is already running. Run cells sequentially.");
    signal?.throwIfAborted();
    const id = internal && !numbered ? `internal-${++this.internalSequence}` : `cell-${++this.sequence}`;
    const abort = () => { if (!this.failure) this.interrupt(id); };
    let resolve!: PendingCell["resolve"], reject!: PendingCell["reject"], finish!: () => void;
    const promise = new Promise<CellResult>((ok, fail) => { resolve = ok; reject = fail; });
    const completion = new Promise<void>(done => { finish = done; });
    const cell: PendingCell = {
      value: { id, status: "ok", stdout: "", stderr: "", result: "", truncated: false },
      internal, onDisplay, resolve, reject, captured: buffers(), receipt,
      started: performance.now(), resumed: 0, budget: yieldMs, background: false,
      controller: new AbortController(), completion, finish,
      cleanup: () => signal?.removeEventListener("abort", abort),
    };
    this.cells.set(id, cell);
    this.foreground = cell;
    if (call !== undefined) this.calls.set(call, id);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      this.send({ type: "execute", id, code });
      if (!internal) this.onCell?.({ type: "cell_start", cellId: id, code, boundary: "execute accepted by stdin.write; acknowledgement in runtime events" });
      if (yieldMs === 0) this.background(id);
      else this.resumeBudget(cell);
    } catch (error) {
      this.remove(cell);
      throw error;
    }
    return promise;
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.lifetime.abort();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!this.failure && this.cells.size) {
        // Sending shutdown/EOF immediately would start the vendor's shorter
        // teardown window while the cell is still cleaning up. First collect
        // its error+done (or the interrupt failure), then close the protocol.
        const cells = [...this.cells.values()];
        for (const cell of cells) this.interrupt(cell.value.id);
        await Promise.all(cells.map(cell => cell.completion));
      }
      deadline = setTimeout(() => this.process.kill("SIGKILL"), 2_000);
      if (!this.failure) {
        this.send({ type: "shutdown", id: "shutdown" });
      }
      this.process.stdin.end();
      await this.exited;
      if (this.cleanupFailure) throw this.cleanupFailure;
    } finally {
      this.outputs.clear();
      this.deltas.clear();
      this.images.clear();
      this.notices.clear();
      clearTimeout(deadline);
    }
  }
}
