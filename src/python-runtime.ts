import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { localKernel, localKernelRoot } from "./infra/local-kernel.ts";
import { SESSION_ID_PATTERN } from "./session-log.ts";
import type { KernelLaunch, KernelLauncher, KernelProcess } from "./ports/kernel.ts";
import { ReplImages } from "./repl-images.ts";

export type RuntimeEvent =
  | { event: "ready"; protocol: number; python: string }
  | { event: "stdout" | "stderr"; id: string | null; text: string }
  | { event: "result"; id: string; text: string }
  | { event: "error"; id: string | null; ename: string; evalue: string; traceback: string[] }
  | { event: "done"; id: string; status: "ok" | "error" }
  | { event: "host_request"; id: string; data: Record<string, unknown> }
  | { event: "display"; id: string | null; data: Record<string, unknown> };

export type HostRequestHandler = (data: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

export interface CellResult {
  id: string;
  status: "ok" | "error";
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
  const room = Math.max(0, limit - mark(total).length);
  const half = Math.floor(room / 2);
  // A surrogate pair cut in two is dropped whole.
  const head = text.slice(0, room - half).replace(/[\uD800-\uDBFF]$/, "");
  const tail = text.slice(text.length - half).replace(/^[\uDC00-\uDFFF]/, "");
  const omitted = total - head.length - tail.length;
  return { text: head + mark(omitted) + tail, omitted };
}

interface PendingCell {
  value: CellResult;
  internal: boolean;
  onDisplay?: (data: Record<string, unknown>) => void;
  captured: Record<Channel, { text: string; received: number }>;
  traceback: string[];
  resolve: (value: CellResult) => void;
  reject: (error: Error) => void;
  interruptDeadline?: ReturnType<typeof setTimeout>;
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
  private cellSignal?: AbortSignal;
  private readonly hostHandler?: HostRequestHandler;
  readonly exited: Promise<void>;
  private readonly ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private pending?: PendingCell;
  private pendingCompletion?: Promise<void>;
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
  readonly workerNotices: string[] = [];
  readonly processNotices: string[] = [];
  private readonly outputs = new Map<string, CellResult>();
  private stderrChars = 0;
  private started = { launchMs: 0, readyMs: 0 };
  /** Durées du lancement (environnement compris) et de l’attente de ready, pour le journal. */
  get startup(): { readonly launchMs: number; readonly readyMs: number } { return this.started; }
  /**
   * Entre deux cellules de l'agent : `python_repl` l'attend après chaque cellule, avant de rendre son résultat.
   * Le kernel est alors libre et la cellule suivante ne peut pas encore partir. Absent, il ne coûte rien.
   */
  afterCell?: (signal?: AbortSignal) => Promise<void>;

  get activeCellId(): string | undefined { return this.pending?.value.id; }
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
    const deadline = setTimeout(() => stop(new PythonStartError(child.readyTimeoutMs === undefined
      ? "Python: timed out waiting for ready. Run npm run setup:python."
      : `Python: not ready after ${seconds(timeout)} s, including sandbox startup.`, timeout, runtime.stderrChars)), timeout);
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
    }
  }

  private fail(error: Error): void {
    this.failure ??= error;
    this.lifetime.abort();
    this.readyReject(error);
    clearTimeout(this.pending?.interruptDeadline);
    this.pending?.reject(error);
    this.pending = undefined;
  }

  private send(request: object): void {
    if (this.failure) throw this.failure;
    this.process.stdin.write(JSON.stringify(request) + "\n");
  }

  private handle(event: RuntimeEvent): void {
    if (event.event === "host_request" && event.data.authorize !== undefined) {
      // Une fermeture sérialisée peut contenir des valeurs privées du parent. Jamais de copie vers les observateurs.
      this.onEvent({ ...event, data: { ...event.data, authorize: true } });
    } else if (!this.pending?.internal || !("id" in event) || event.id !== this.pending.value.id) this.onEvent(event);
    if (event.event === "ready") {
      if (event.protocol !== 3) throw new Error(`Unsupported Python protocol ${event.protocol}.`);
      this.readyResolve();
    } else if (event.event === "host_request") {
      // Ne jamais attendre ici : la cellule attend sa réponse sur ce même lecteur. Une requête détachée (gestionnaire
      // d'un widget) n'appartient à aucune cellule : elle ne suit que le kernel, jamais la cellule qui tourne à son arrivée.
      const detached = event.data.detached === true;
      const signal = this.cellSignal && !detached
        ? AbortSignal.any([this.lifetime.signal, this.cellSignal]) : this.lifetime.signal;
      void this.replyToHost(event, signal, detached);
    } else if ("id" in event && event.id === this.pending?.value.id) {
      const pending = this.pending;
      if (!pending) return;
      if (event.event === "display") pending.onDisplay?.(event.data);
      else if (event.event === "stdout" || event.event === "stderr") this.capture(pending, event.event, event.text);
      else if (event.event === "result") this.capture(pending, "result", event.text);
      else if (event.event === "error") {
        pending.value.errorType = event.ename.slice(0, 120);
        this.capture(pending, "error.ename", event.ename);
        this.capture(pending, "error.evalue", event.evalue);
        this.capture(pending, "error.traceback", event.traceback.join(""));
        pending.traceback = event.traceback;
      } else if (event.event === "done") {
        clearTimeout(pending.interruptDeadline);
        pending.value.status = event.status;
        const lengths = this.settle(pending);
        if (!pending.internal) {
          this.outputs.set(event.id, structuredClone(pending.value));
          if (this.outputs.size > OUTPUT_HISTORY_CELLS) this.outputs.delete(this.outputs.keys().next().value!);
          this.onCell?.({ type: "cell_end", cellId: event.id, result: pending.value,
            lengths, lengthUnit: "JS UTF-16 code units", upstreamOmitted: "unknown" });
        }
        this.pending = undefined;
        pending.resolve(pending.value);
      }
    }
  }

  private async replyToHost(event: Extract<RuntimeEvent, { event: "host_request" }>, signal: AbortSignal, detached = false): Promise<void> {
    // Une requête détachée n'occupe aucune cellule : l'écoute permanente d'un widget ne bloque pas l'inventaire des noms.
    const counted = !detached;
    if (counted) this.hostRequests++;
    try {
      let data: object;
      try {
        signal.throwIfAborted();
        if (event.data.type === "repl.read") data = { status: "ok", result: this.readOutput(event.data) };
        else if (event.data.type === "repl.image") {
          if (!this.allowHostImages) throw new Error("repl.image is unavailable with an injected kernel.");
          const cell = this.activeCellId;
          if (!cell || this.pending?.internal || event.data.cell !== cell) throw new Error("Image outside a cell.");
          data = { status: "ok", result: await this.images.add(event.data.path, cell, signal) };
        } else if (event.data.type === "process.exit") {
          const { pid, code } = event.data;
          if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(code)) throw new Error("Invalid process notification.");
          this.processNotices.push(`[Process exited · pid ${pid} · code ${code}]`);
          if (this.processNotices.length > 32) this.processNotices.shift();
          data = { status: "ok", result: true };
        } else {
          if (!this.hostHandler) throw new Error(`Unsupported host_request: ${event.data.type}`);
          const { type, waitId } = event.data;
          if (type === "wait.cancel" && typeof waitId === "string") {
            this.waits.get(waitId)?.abort();
            data = { status: "ok", result: true };
          } else if ((type === "task.spawn" || type === "rlm.run" || type === "task.wait" || type === "user.wait" || type === "ui.wait" || type === "ui.next" || type === "decide.classify") && typeof waitId === "string") {
            if (this.waits.has(waitId)) throw new Error("Wait ID already in use.");
            const wait = new AbortController();
            this.waits.set(waitId, wait);
            try { data = { status: "ok", result: await this.hostHandler(event.data, AbortSignal.any([signal, wait.signal])) }; }
            finally { this.waits.delete(waitId); }
          } else data = { status: "ok", result: await this.hostHandler(event.data, signal) };
        }
      } catch (error) {
        data = { status: "error", error: error instanceof Error ? error.message : "Host request failed." };
      }
      if (!this.failure && !this.closing) {
        try { this.send({ type: "host_reply", id: event.id, data }); }
        catch (error) { this.fail(error instanceof Error ? error : new Error("host_reply failed.")); }
      }
    } finally { if (counted) this.hostRequests--; }
  }

  /** Read retained host data only: never execute another cell while host_request is pending. */
  private readOutput(data: Record<string, unknown>) {
    if (typeof data.cell !== "string") throw new Error("repl.read: cell is required.");
    const cell = this.outputs.get(data.cell);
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
    if (this.pending) throw new Error("REPL history: runtime busy.");
    // Never reuse an id this runtime already issued for its own bootstrap cells.
    this.sequence = Math.max(this.sequence, history.sequence);
    this.outputs.clear();
    for (const [id, cell] of structuredClone(history.outputs)) this.outputs.set(id, cell);
  }

  /** Each channel has its own bound, so a chatty stdout never costs the error. Only the middle is ever dropped. */
  private capture(pending: PendingCell, channel: Channel, text: string): void {
    const captured = pending.captured[channel];
    captured.received += text.length;
    captured.text += text;
    // Slack between two cuts, so many small writes do not copy the buffer each time.
    if (captured.text.length > 4 * MAX_CELL_CHARS) {
      captured.text = captured.text.slice(0, MAX_CELL_CHARS) + captured.text.slice(-MAX_CELL_CHARS);
    }
  }

  /** Write the bounded channels into the cell. Returns lengths of original output, marks excluded. */
  private settle({ value, captured, traceback }: PendingCell) {
    const kept = Object.fromEntries(CHANNELS.map(channel =>
      [channel, clip(captured[channel].text, MAX_CELL_CHARS, "lost: capture limit", captured[channel].received)])) as Record<Channel, ReturnType<typeof clip>>;
    value.stdout = kept.stdout.text;
    value.stderr = kept.stderr.text;
    value.result = kept.result.text;
    if (value.errorType !== undefined) {
      // Intact entries stay separate: the live relay keeps the shortest ones first.
      value.error = { ename: kept["error.ename"].text, evalue: kept["error.evalue"].text,
        traceback: kept["error.traceback"].omitted ? [kept["error.traceback"].text] : traceback };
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
    const pending = this.pending;
    // Agent/session teardown may follow AbortSignal cancellation while the
    // cell is already in its finally. Join that same cancellation and deadline.
    if (!pending || pending.value.id !== id || pending.interruptDeadline) return;
    this.send({ type: "interrupt", id });
    pending.interruptDeadline = setTimeout(() => {
      this.fail(new Error(`Python: no response to interrupt for ${id}.`));
      this.process.kill("SIGKILL");
    }, INTERRUPT_GRACE_MS);
  }

  async execute(code: string, signal?: AbortSignal, { internal = false, numbered = true, onDisplay }: {
    internal?: boolean; numbered?: boolean; onDisplay?: PendingCell["onDisplay"];
  } = {}): Promise<CellResult> {
    if (this.closing) throw new Error("Python is shutting down.");
    if (this.failure) throw this.failure;
    if (this.pending) throw new Error("A Python cell is already running. Run cells sequentially.");
    signal?.throwIfAborted();
    const id = internal && !numbered ? `internal-${++this.internalSequence}` : `cell-${++this.sequence}`;
    this.cellSignal = signal;
    const abort = () => {
      // L'interruption et sa récupération sont entièrement celles du runtime upstream.
      if (this.failure) return;
      this.interrupt(id);
    };
    try {
      const result = new Promise<CellResult>((resolve, reject) => {
        this.pending = {
          value: { id, status: "ok", stdout: "", stderr: "", result: "", truncated: false },
          internal, onDisplay, resolve, reject, traceback: [],
          captured: Object.fromEntries(CHANNELS.map(channel => [channel, { text: "", received: 0 }])) as PendingCell["captured"],
        };
      });
      this.pendingCompletion = result.then(() => {}, () => {});
      signal?.addEventListener("abort", abort, { once: true });
      this.send({ type: "execute", id, code });
      if (!internal) this.onCell?.({ type: "cell_start", cellId: id, code, boundary: "execute accepted by stdin.write; acknowledgement in runtime events" });
      return await result;
    } catch (error) {
      if (!internal) this.onCell?.({ type: "cell_failure", cellId: id,
        error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) } });
      throw error;
    } finally {
      this.pendingCompletion = undefined;
      this.cellSignal = undefined;
      signal?.removeEventListener("abort", abort);
    }
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.lifetime.abort();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!this.failure && this.pending) {
        // Sending shutdown/EOF immediately would start the vendor's shorter
        // teardown window while the cell is still cleaning up. First collect
        // its error+done (or the interrupt failure), then close the protocol.
        this.interrupt(this.pending.value.id);
        await this.pendingCompletion;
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
      clearTimeout(deadline);
    }
  }
}
