// Bots persistants : demandes `POST /api/bots` et validation de leurs réponses. Les types viennent du contrat commun avec le service
// (gui/bot-contract.ts) ; un champ ajouté ou renommé là-bas fait échouer le contrôle de types ici.
import type { AutomationTrigger, BotActivity, BotAutomation, BotChannel, BotDetail, BotFact, BotGoal, BotNotification, BotPage, BotPass, BotReply,
  BotRequest, BotSettings, BotState, BotSummary, FactKind, FactStatus, GoalReview, GoalStatus, MemoryView, NotificationKind, OutboundStatus, PassKind,
  PassOperation, Trust } from "../../bot-contract.ts";

export type * from "../../bot-contract.ts";

export type Outbound = Extract<BotActivity, { type: "out" }>;
/** `outbox` : tous les envois en attente d'accord, du plus récent au plus ancien. */
export type Bot = BotDetail & { outbox: Outbound[] };
export type FreshNotification = BotNotification & { bot: string; desktop: boolean };
/** Un fait, les valeurs qu'il a remplacées (la plus récente d'abord) et les faits qu'il réunit. */
export interface FactTrace { fact: BotFact; before: BotFact[]; merged: BotFact[] }

type Notifications = BotSettings["notifications"];
/** Un changement de réglages. `quiet` à `null` retire les heures de silence ; sans lui, elles restent. */
export type SettingsChange = Partial<Omit<BotSettings, "notifications">> & { notifications?: Omit<Notifications, "quiet"> & { quiet?: Notifications["quiet"] | null } };

// Acceptés par le service, pas encore dans la copie du contrat de cette branche : `outbox`, `trace`, `promote`, `essential`, `quiet` à
// `null` et le moteur rendu par `open`. À retirer d'ici quand le contrat les porte.
type Added = { action: "update"; bot: string; change: SettingsChange } | { action: "trace"; bot: string; id: string } | { action: "fact"; bot: string; id: string; do: "promote" }
  | (Extract<BotRequest, { action: "memory" }> & { essential?: true });
export type BotCall = BotRequest | Added;
type Action = BotCall["action"];
/** Les demandes d'une action. Le contrat réunit parfois plusieurs actions dans une même forme. */
type Of<A extends Action, C = BotCall> = C extends { action: infer X } ? A extends X ? Omit<C, "action"> : never : never;
export type CallOf<A extends Action> = { action: A } & Of<A>;
type WithBot = "create" | "get" | "start" | "stop" | "update";
export type BotAnswer<A extends Action> = A extends WithBot ? { bot: Bot } : A extends "open" ? { link: string; engine: string }
  : A extends "trace" ? FactTrace : A extends BotRequest["action"] ? BotReply<A> : never;

// ------------------------------------------------------------ Lecture des réponses

class Malformed extends Error {}
type Read<T> = (value: unknown) => T;
const refuse = (): never => { throw new Malformed("Invalid response from the bots service."); };
const text: Read<string> = value => typeof value === "string" ? value : refuse();
const flag: Read<boolean> = value => typeof value === "boolean" ? value : refuse();
const number: Read<number> = value => typeof value === "number" && Number.isFinite(value) ? value : refuse();
const record = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : refuse();
const maybe = <T>(read: Read<T>): Read<T | undefined> => value => value === undefined || value === null ? undefined : read(value);
/** Toutes les valeurs d'un type : en oublier une ne passe pas le contrôle de types. */
const word = <T extends string>(all: Record<T, true>): Read<T> => value => typeof value === "string" && Object.hasOwn(all, value) ? value as T : refuse();
/** Un élément mal formé est écarté, pas deviné. */
const list = <T>(read: Read<T>): Read<T[]> => value => Array.isArray(value) ? value.flatMap(item => {
  try { return [read(item)]; } catch (cause) { if (cause instanceof Malformed) return []; throw cause; }
}) : refuse();
const shape = <T>(fields: { [K in keyof T]-?: Read<T[K]> }): Read<T> => value => {
  const source = record(value), out: Record<string, unknown> = {};
  for (const key of Object.keys(fields) as (keyof T & string)[]) {
    const read = fields[key](source[key]);
    if (read !== undefined) out[key] = read;
  }
  return out as T;
};
/** Choix de la forme par un champ : `type` d'un déclencheur, `op` d'une opération. */
const either = <T, K extends keyof T & string>(key: K, forms: Record<T[K] & string, Read<T>>): Read<T> => value => {
  const name = record(value)[key];
  return typeof name === "string" && Object.hasOwn(forms, name) ? forms[name as T[K] & string](value) : refuse();
};
const only = <T extends string>(value: T): Read<T> => found => found === value ? value : refuse();

const state = word<BotState>({ stopped: true, starting: true, idle: true, working: true, error: true });
const kindOfFact = word<FactKind>({ preference: true, decision: true, fact: true, lesson: true, person: true });
const notificationKind = word<NotificationKind>({ message: true, approval: true, goal: true, memory: true, automation: true, error: true });
const outbound = word<OutboundStatus>({ waiting: true, sending: true, sent: true, rejected: true, failed: true, unknown: true });

const summaryFields = { id: text, name: text, state, problem: maybe(text), model: text, sessionId: maybe(text), unread: number, waiting: number, nextAt: maybe(text) };
const summary = shape<BotSummary>(summaryFields);

const settings = shape<BotSettings>({
  name: text, soul: text, folder: text, model: text, effort: text, timezone: text, recall: number,
  consolidation: shape<BotSettings["consolidation"]>({ model: text, time: text, nightly: flag, weekly: flag, monthly: flag }),
  notifications: shape<BotSettings["notifications"]>({ desktop: flag, muted: list(notificationKind), quiet: maybe(shape<{ from: string; to: string }>({ from: text, to: text })) }),
  outbox: word<BotSettings["outbox"]>({ ask: true, allow: true }),
});

const fact = shape<BotFact>({
  id: text, text, subject: text, kind: kindOfFact, trust: word<Trust>({ owner: true, agent: true, external: true }),
  status: word<FactStatus>({ active: true, superseded: true, archived: true, forgotten: true }),
  essential: word<BotFact["essential"]>({ no: true, proposed: true, yes: true }),
  createdAt: text, validFrom: text, validTo: maybe(text), supersededBy: maybe(text), mergedFrom: maybe(list(text)),
  source: shape<BotFact["source"]>({ label: text, at: text, session: maybe(text), turn: maybe(text) }), reads: number, lastReadAt: maybe(text),
});

const operationText = { fact: text, text };
const operation = either<PassOperation, "op">("op", {
  add: shape<Extract<PassOperation, { op: "add" }>>({ op: only("add"), ...operationText }),
  merge: shape<Extract<PassOperation, { op: "merge" }>>({ op: only("merge"), ...operationText, from: list(shape<{ id: string; text: string }>({ id: text, text })) }),
  replace: shape<Extract<PassOperation, { op: "replace" }>>({ op: only("replace"), ...operationText, before: text }),
  retire: shape<Extract<PassOperation, { op: "retire" }>>({ op: only("retire"), ...operationText, reason: text }),
  promote: shape<{ op: "promote"; fact: string; text: string }>({ op: only("promote"), ...operationText }),
  demote: shape<{ op: "demote"; fact: string; text: string }>({ op: only("demote"), ...operationText }),
  page: shape<Extract<PassOperation, { op: "page" }>>({ op: only("page"), subject: text }),
});
const pass = shape<BotPass>({
  id: text, kind: word<PassKind>({ night: true, week: true, month: true }),
  status: word<BotPass["status"]>({ running: true, done: true, nothing: true, failed: true, undone: true }), startedAt: text, finishedAt: maybe(text), summary: text,
  operations: list(operation), rejected: list(shape<{ op: string; reason: string }>({ op: text, reason: text })), cost: maybe(number), undoable: flag,
});

const goal = shape<BotGoal>({
  title: text, why: text, doneWhen: text, deadline: maybe(text), limits: maybe(text), review: word<GoalReview>({ daily: true, weekly: true, monthly: true }), budget: number,
  id: text, status: word<GoalStatus>({ proposed: true, active: true, waiting: true, paused: true, claimed: true, done: true, dropped: true }), createdAt: text,
  nextStep: maybe(shape<{ text: string; at?: string }>({ text, at: maybe(text) })), waitingFor: maybe(text), nextReviewAt: maybe(text), used: number, stalled: number,
  log: list(shape<BotGoal["log"][number]>({ at: text, kind: word<BotGoal["log"][number]["kind"]>({ evidence: true, step: true, review: true, status: true }), text, source: maybe(text) })),
});

const trigger = either<AutomationTrigger, "type">("type", {
  cron: shape<Extract<AutomationTrigger, { type: "cron" }>>({ type: only("cron"), expression: text, timezone: text }),
  once: shape<Extract<AutomationTrigger, { type: "once" }>>({ type: only("once"), at: text }),
  hook: shape<Extract<AutomationTrigger, { type: "hook" }>>({ type: only("hook"), url: text }),
});
const automation = shape<BotAutomation>({
  id: text, name: text, instruction: text, trigger, enabled: flag, createdBy: word<BotAutomation["createdBy"]>({ owner: true, agent: true }),
  nextAt: maybe(text), lastAt: maybe(text), lastResult: maybe(word<"delivered" | "failed">({ delivered: true, failed: true })),
});

const sent = shape<Outbound>({ type: only("out"), id: text, at: text, channel: text, text, status: outbound, error: maybe(text), decidedAt: maybe(text) });
const activity = either<BotActivity, "type">("type", {
  in: shape<Extract<BotActivity, { type: "in" }>>({ type: only("in"), id: text, at: text, source: text, text, status: word<"waiting" | "working" | "answered" | "failed">({ waiting: true, working: true, answered: true, failed: true }) }),
  out: sent,
});
const channel = shape<BotChannel>({ id: text, type: word<BotChannel["type"]>({ gui: true, webhook: true }), name: text, url: maybe(text), enabled: flag });
type Target = NonNullable<BotNotification["target"]>;
const notificationFields = {
  id: text, at: text, kind: notificationKind, title: text, text, read: flag,
  target: maybe(shape<Target>({ view: word<Target["view"]>({ conversation: true, memory: true, passes: true, goals: true, automations: true, activity: true }), id: maybe(text) })),
};

const detail = shape<Bot>({ ...summaryFields, settings, goals: list(goal), automations: list(automation), channels: list(channel), passes: list(pass), proposals: list(fact), outbox: list(sent) });
const withBot = shape<{ bot: Bot }>({ bot: detail });
const nothing: Read<Record<string, never>> = value => { record(value); return {}; };

const readers: { [A in Action]: Read<BotAnswer<A>> } = {
  list: shape<BotAnswer<"list">>({ revision: number, bots: list(summary) }),
  watch: shape<BotAnswer<"watch">>({ revision: number, bots: list(summary), fresh: list(shape<FreshNotification>({ ...notificationFields, bot: text, desktop: flag })) }),
  create: withBot, get: withBot, start: withBot, stop: withBot, update: withBot, remove: nothing,
  open: shape<BotAnswer<"open">>({ link: text, engine: text }),
  memory: shape<MemoryView>({ facts: list(fact), total: number, subjects: list(shape<{ subject: string; facts: number }>({ subject: text, facts: number })),
    essential: shape<MemoryView["essential"]>({ tokens: number, limit: number }) }),
  page: shape<BotPage>({ subject: text, body: text, generatedAt: text, facts: list(fact) }),
  trace: shape<FactTrace>({ fact, before: list(fact), merged: list(fact) }),
  remember: shape<BotAnswer<"remember">>({ fact }), fact: shape<BotAnswer<"fact">>({ fact: maybe(fact) }),
  consolidate: shape<BotAnswer<"consolidate">>({ pass }), undo: shape<BotAnswer<"undo">>({ pass }),
  goal: shape<BotAnswer<"goal">>({ goal }), "goal-status": shape<BotAnswer<"goal-status">>({ goal }),
  automation: shape<BotAnswer<"automation">>({ automation, secret: maybe(text) }), "automation-do": shape<BotAnswer<"automation-do">>({ automation: maybe(automation) }),
  "automation-secret": shape<BotAnswer<"automation-secret">>({ secret: text }),
  channel: shape<BotAnswer<"channel">>({ channel }), "channel-remove": nothing,
  activity: shape<BotAnswer<"activity">>({ items: list(activity), more: flag }), decide: shape<BotAnswer<"decide">>({ item: activity }),
  notifications: shape<BotAnswer<"notifications">>({ items: list(shape<BotNotification & { bot: string }>({ ...notificationFields, bot: text })), more: flag }), read: nothing,
};

export interface BotsClient {
  /** Rejette avec la phrase du service. `Refusal.status` distingue un service qui ne connaît pas les bots. */
  call<A extends Action>(request: CallOf<A>, signal?: AbortSignal): Promise<BotAnswer<A>>;
}

export function createBotsClient(post: (path: string, body: object, signal?: AbortSignal) => Promise<unknown>): BotsClient {
  return {
    async call(request, signal) {
      const reply = await post("/api/bots", request, signal);
      return readers[request.action](reply);
    },
  };
}
