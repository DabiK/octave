import { randomUUID } from "node:crypto";
import type { Agent } from "@earendil-works/pi-agent-core";
import type { Api, Model, ModelThinkingLevel, UserMessage } from "@earendil-works/pi-ai";
import { AgentRunError, ProviderFailureError } from "./agent-run.ts";
import type { AdvisedSession } from "./advisor.ts";
import type { ForkWorkspace } from "./fork-workspace.ts";
import type { ProviderFailure } from "./model-retry.ts";
import { MAX_CELL_CHARS, type PythonRuntime } from "./python-runtime.ts";
import type { Reminders } from "./reminders.ts";
import type { WorkerAttempt } from "./routing/learning.ts";
import type { Route } from "./routing/router.ts";
import type { TaskResult } from "./task-result.ts";

export type WorkerPhase = "authorize" | "kernel" | "bootstrap" | "restore" | "resources" | "agent" | "shutdown";

export function correctionText(text: unknown) {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_CELL_CHARS) throw new AgentRunError("Correction is empty or too long.");
  return text;
}

interface Assignment {
  id: string;
  name: string;
  parentId: string;
  depth: number;
  cwd: string;
  /** Chemin du montage tel que le voit le parent si celui-ci est invité. */
  parentCwd?: string;
  model: Model<Api>;
  effort: ModelThinkingLevel;
  /** Advisor de cet agent et, par défaut, de ses enfants : « provider/id » ou « off ». */
  advisor: string;
  teamBrief?: string;
  routing?: Route;
  costOwner?: WorkerAttempt;
}

type State =
  | { status: "running" }
  | { status: "done"; resume?: (text?: string) => void }
  | { status: "error"; error: string; failure?: ProviderFailure }
  | { status: "cancelled" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** Une remise par mission, même si le même Python sert à plusieurs missions. */
class Handoff {
  answer?: string;
  result?: TaskResult;
  known = false;
  private id?: string;

  peek() { return this.id ??= randomUUID(); }
  acknowledge(id: unknown) { if (this.id && id === this.id) this.known = true; }
}

export class Worker {
  readonly assignment: Assignment;
  readonly corrections: UserMessage[] = [];
  private state: State = { status: "running" };
  private handoff = new Handoff();
  private readonly started = Date.now();
  private duration?: number;
  private round?: ReturnType<typeof deferred<void>>;
  /** Fin du noyau, distincte de la remise intermédiaire d'un worker gardé. */
  done = Promise.resolve();
  attempt?: WorkerAttempt;
  workspace?: ForkWorkspace;
  /** Session d'un autre agent, chargée dans `session` : reçue par un advisor, puis par ses propres workers. */
  readonly session?: AdvisedSession;
  /** Cet agent est l'advisor, et non l'un de ses workers. */
  readonly advises: boolean;
  settledBy?: "merge" | "discard";
  phase?: WorkerPhase;
  cause?: Error;
  launch?: AbortController;
  runtime?: PythonRuntime;
  resourcePrompt = "";
  agent?: Agent;
  variablesObserved?: true;
  reminders?: Reminders;

  constructor(assignment: Assignment, options: { keep?: boolean; workspace?: ForkWorkspace; attempt?: WorkerAttempt; session?: AdvisedSession; advises?: boolean } = {}) {
    this.assignment = assignment;
    this.workspace = options.workspace;
    this.attempt = options.attempt;
    this.session = options.session;
    this.advises = options.advises === true;
    if (options.keep) this.round = deferred<void>();
  }

  get id() { return this.assignment.id; }
  get name() { return this.assignment.name; }
  get parentId() { return this.assignment.parentId; }
  get status() { return this.state.status; }
  get parked() { return this.state.status === "done" && !!this.state.resume; }
  get unread() { return !this.handoff.known && (this.status === "done" || this.status === "error"); }
  get result() { return this.handoff.result; }
  get error() { return this.state.status === "error" ? this.state.error : undefined; }
  get failure() { return this.state.status === "error" ? this.state.failure : undefined; }

  wait() { return this.round ? Promise.race([this.done, this.round.promise]) : this.done; }
  markRead() { this.handoff.known = true; }
  acknowledge(id: unknown) { this.handoff.acknowledge(id); }

  get sessionDir() { return this.assignment.parentCwd ?? this.assignment.cwd; }

  snapshot() {
    const { model, routing } = this.assignment;
    const { answer } = this.handoff;
    return {
      rlm_child_id: this.id, session_name: this.name, session_dir: this.sessionDir,
      model: `${model.provider}/${model.id}`, routing,
      status: this.status, settled: this.status !== "running",
      answer_text: answer ?? null, answer_preview: answer?.slice(0, 256) ?? null,
      result: this.result ?? null, error: this.error ?? null, duration_ms: this.duration ?? Date.now() - this.started,
    };
  }

  roster() { return { ...this.snapshot(), status: this.status === "done" ? "completed" : this.status }; }

  collect(peek: boolean, foreground: boolean) {
    const result = this.snapshot();
    if (!result.settled) return result;
    if (peek) return { ...result, handoffId: this.handoff.peek() };
    if (foreground) this.markRead();
    return result;
  }

  /** Sans keep, la réponse ne devient définitive qu'après l'inspection du noyau. */
  answer(text: string, result?: TaskResult): Promise<string | undefined> | undefined {
    this.handoff.answer = text;
    this.handoff.result = result;
    if (!this.round || this.status !== "running") return;
    this.reminders?.clear();
    const next = deferred<string | undefined>();
    this.state = { status: "done", resume: next.resolve };
    this.settle();
    this.round.resolve();
    return next.promise;
  }

  followUp(text: unknown) {
    if (this.state.status !== "done" || !this.state.resume) throw new AgentRunError("Only a finished worker started with keep=True can be resumed.");
    const message = correctionText(text);
    const { resume } = this.state;
    this.handoff = new Handoff();
    this.attempt = this.duration = undefined;
    this.round = deferred<void>();
    this.corrections.length = 0;
    this.state = { status: "running" };
    resume(message);
  }

  /** Rendre un worker en attente conserve sa dernière réponse. Seul un calcul actif doit être interrompu. */
  cancel(): boolean {
    if (this.state.status === "done" && this.state.resume) {
      const { resume } = this.state;
      this.state = { status: "done" };
      resume();
    }
    if (this.status !== "running") return false;
    this.state = { status: "cancelled" };
    return true;
  }

  finish() { if (this.status === "running") this.state = { status: "done" }; }

  fail(error: unknown) {
    if (this.status === "cancelled") return;
    const message = error instanceof AgentRunError ? error.message : "Child agent or Python runtime failed.";
    if (error instanceof ProviderFailureError) {
      this.state = { status: "error", failure: error.failure, error: message + " The worker's Python runtime has closed. Delegate again to continue." };
    } else {
      if (error instanceof Error) this.cause ??= error;
      this.state = { status: "error", error: message };
    }
  }

  failShutdown(error: unknown) {
    if (this.status === "cancelled" || this.status === "error") return;
    this.state = { status: "error", error: "Failed to close the child's Python runtime." };
    this.phase = "shutdown";
    if (error instanceof Error) this.cause = error;
  }

  settle() {
    this.duration = Date.now() - this.started;
    this.attempt?.settle(this.status);
    return this.duration;
  }
}
