// Serveurs de la personne et déplacement d'une session : demandes `POST /api/servers` et validation de leurs réponses (gui/server-contract.ts).
import type { Maintenance, ServerHealth, MovePlan, MoveView, SavedServer, ServerCheck, ServerReply, ServerRequest, ServerState, SetupStep, StepId } from "../../server-contract.ts";
import { either, flag, list, maybe, number, only, record, shape, text, word } from "./shape.ts";
import type { Read } from "./shape.ts";

export type * from "../../server-contract.ts";
type Action = ServerRequest["action"];

const step = shape<SetupStep>({ id: word<StepId>({ connect: true, account: true, tools: true, octave: true, boot: true, model: true }),
  state: word<SetupStep["state"]>({ done: true, todo: true, optional: true, later: true }), detail: text, command: maybe(text), local: maybe(only(true)), on: maybe(text),
  link: maybe(shape<{ label: string; url: string }>({ label: text, url: text })), use: maybe(text) });
const operation = word<Maintenance>({ tools: true, install: true, enableBoot: true, disableBoot: true, update: true, restart: true });
const health = shape<ServerHealth>({ service: word<ServerHealth["service"]>({ running: true, stopped: true, stopping: true, unknown: true }),
  version: maybe(word<NonNullable<ServerHealth["version"]>>({ current: true, previous: true, other: true })), cpus: maybe(number), load: maybe(number), availableMiB: maybe(number), freeMiB: maybe(number),
  kernels: maybe(number), total: maybe(number), running: maybe(number), events: list(text),
  sessions: list(shape<ServerHealth["sessions"][number]>({ id: text, state: word<"idle" | "running" | "closing">({ idle: true, running: true, closing: true }) })) });
const check = shape<ServerCheck>({ host: text, ready: flag, root: maybe(only(true)), steps: list(step), operations: maybe(list(operation)), health: maybe(health) });
const server = shape<SavedServer>({ host: text, ready: flag, checkedAt: text, enabled: maybe(flag), root: maybe(only(true)) });
const change = shape<{ path: string; kind: "add" | "modify" | "delete" }>({ path: text, kind: word({ add: true, modify: true, delete: true }) });
const returnTo = shape<NonNullable<MovePlan["returnTo"]>>({ folder: text, changes: list(text), details: maybe(list(change)), conflicts: list(text), worktree: maybe(text) });
const plan = shape<MovePlan>({ session: text, returnTo: maybe(returnTo), title: maybe(text), host: text, folder: text, platform: text, free: number, goes: list(shape<MovePlan["goes"][number]>({ name: text, text })),
  restarts: list(text), left: list(shape<MovePlan["left"][number]>({ path: text, secret: flag })), stays: list(text), notices: list(text), bytes: number });
const base = { id: text, session: text, host: text, source: maybe(text) };
type Phase<P extends MoveView["phase"]> = Extract<MoveView, { phase: P }>;
const ended = { reason: text, closed: flag, reopen: maybe(shape<{ session: string; folder: string }>({ session: text, folder: text })) };
const move = either<MoveView, "phase">("phase", {
  working: shape<Phase<"working">>({ ...base, phase: only("working"), step: text, sent: maybe(number), total: maybe(number) }),
  review: shape<Phase<"review">>({ ...base, phase: only("review"), revision: maybe(text), plan, problem: maybe(text) }),
  done: shape<Phase<"done">>({ ...base, phase: only("done"), resume: text, folder: text, command: text, notes: list(text) }),
  failed: shape<Phase<"failed">>({ ...base, phase: only("failed"), ...ended, unsure: maybe(only(true)) }),
  cancelled: shape<Phase<"cancelled">>({ ...base, phase: only("cancelled"), ...ended }),
});
const state = shape<ServerState>({ servers: list(server), aliases: list(text), terminal: flag, moveBlocked: maybe(text), move: maybe(move) }), moving = shape<{ move: MoveView }>({ move });

const readers: { [A in Action]: Read<ServerReply<A>> } = {
  state, forget: state, autoconnect: state, setup: shape<{ check: ServerCheck }>({ check }), check: shape<{ check: ServerCheck }>({ check }), move: moving, progress: moving, confirm: moving, cancel: moving,
  terminal: value => { record(value); return {}; }, dismiss: value => { record(value); return {}; },
};

export type ServersClient = <R extends ServerRequest>(request: R, signal?: AbortSignal) => Promise<ServerReply<R["action"]>>;
export function createServersClient(post: (path: string, body: object, signal?: AbortSignal) => Promise<unknown>): ServersClient {
  return async <R extends ServerRequest>(request: R, signal?: AbortSignal) => readers[request.action as R["action"]](await post("/api/servers", request, signal));
}

/** Fini : plus rien ne changera. */
export const moveEnded = (view: MoveView) => view.phase === "done" || view.phase === "failed" || view.phase === "cancelled";
