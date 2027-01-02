// Bots persistants : demandes `POST /api/bots` et validation de leurs réponses. Les types viennent du contrat commun avec le service
// (gui/bot-contract.ts) ; un champ ajouté ou renommé là-bas fait échouer le contrôle de types ici.
import type { AutomationTrigger, BotActivity, BotAutomation, BotChannel, BotConnector, BotDetail, BotFact, BotGoal, BotInvite, BotLink, BotNotification, BotPage, BotPass, BotReply,
  BotRequest, BotSession, BotSettings, BotState, BotSummary, FactKind, FactStatus, GoalReview, GoalStatus, MemoryView, NotificationKind, OutboundStatus, PassKind,
  PassOperation, Trust } from "../../bot-contract.ts";

import { text, flag, number, record, maybe, word, list, shape, either, only, refuse } from "./shape.ts";
import type { Read } from "./shape.ts";

export type * from "../../bot-contract.ts";

export type Outbound = Extract<BotActivity, { type: "out" }>;
export type Bot = BotDetail;
export type FreshNotification = BotAnswer<"watch">["fresh"][number];
/** Un fait, les valeurs qu'il a remplacées (la plus récente d'abord) et les faits qu'il réunit. */
export type FactTrace = BotAnswer<"trace">;
export type BotCall = BotRequest;
type Action = BotRequest["action"];
export type BotAnswer<A extends Action> = BotReply<A>;
/** Les demandes d'une action. Le contrat réunit parfois plusieurs actions dans une même forme. */
type Of<A extends Action, C = BotRequest> = C extends { action: infer X } ? A extends X ? Omit<C, "action"> : never : never;
export type CallOf<A extends Action> = { action: A } & Of<A>;
export type SettingsChange = CallOf<"update">["change"];
export type Plugin = BotAnswer<"plugins">["plugins"][number];
export type PluginTool = BotAnswer<"plugin-tools">["tools"][number];
export type PluginReview = NonNullable<Plugin["mcp"]>;
export type PluginResult = BotAnswer<"plugin-call">["result"];

// ------------------------------------------------------------ Lecture des réponses

const state = word<BotState>({ stopped: true, starting: true, idle: true, working: true, error: true });
const kindOfFact = word<FactKind>({ preference: true, decision: true, fact: true, lesson: true, person: true });
const notificationKind = word<NotificationKind>({ message: true, approval: true, goal: true, memory: true, automation: true, error: true });
const outbound = word<OutboundStatus>({ waiting: true, sending: true, sent: true, rejected: true, failed: true, unknown: true });

const summaryFields = { id: text, name: text, state, problem: maybe(text), unreadable: maybe(flag), model: text, sessionId: maybe(text), unread: number, waiting: number, started: list(text), nextAt: maybe(text) };
const summary = shape<BotSummary>(summaryFields);

const settings = shape<BotSettings>({
  name: text, soul: text, folder: text, model: text, effort: text, timezone: text, recall: number,
  consolidation: shape<BotSettings["consolidation"]>({ model: text, time: text, nightly: flag, weekly: flag, monthly: flag }),
  notifications: shape<BotSettings["notifications"]>({ desktop: flag, muted: list(notificationKind), quiet: maybe(shape<{ from: string; to: string }>({ from: text, to: text })) }),
  outbox: word<BotSettings["outbox"]>({ ask: true, allow: true }), sessions: number,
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
  title: text, why: text, doneWhen: text, deadline: maybe(text), limits: maybe(text), review: word<GoalReview>({ daily: true, weekly: true, monthly: true }), budget: number, fromOutside: maybe(only(true)),
  id: text, status: word<GoalStatus>({ proposed: true, active: true, waiting: true, paused: true, claimed: true, done: true, dropped: true }), createdAt: text,
  nextStep: maybe(shape<{ text: string; at?: string }>({ text, at: maybe(text) })), stepFromOutside: maybe(only(true)), waitingFor: maybe(text), nextReviewAt: maybe(text), used: number, stalled: number,
  log: list(shape<BotGoal["log"][number]>({ at: text, kind: word<BotGoal["log"][number]["kind"]>({ evidence: true, step: true, review: true, status: true }), text, source: maybe(text), fromOutside: maybe(only(true)) })),
});

const session = shape<BotSession>({
  id: text, title: text, folder: text, status: word<BotSession["status"]>({ starting: true, working: true, asking: true, done: true, failed: true, stopped: true }), createdAt: text, changedAt: text,
  sessionId: maybe(text), question: maybe(text), reply: maybe(text), problem: maybe(text), fromOutside: maybe(only(true)),
});

const trigger = either<AutomationTrigger, "type">("type", {
  cron: shape<Extract<AutomationTrigger, { type: "cron" }>>({ type: only("cron"), expression: text, timezone: text }),
  once: shape<Extract<AutomationTrigger, { type: "once" }>>({ type: only("once"), at: text }),
  hook: shape<Extract<AutomationTrigger, { type: "hook" }>>({ type: only("hook"), url: text }),
});
const automation = shape<BotAutomation>({
  id: text, name: text, instruction: text, trigger, enabled: flag, createdBy: word<BotAutomation["createdBy"]>({ owner: true, agent: true }), fromOutside: maybe(only(true)),
  nextAt: maybe(text), lastAt: maybe(text), lastResult: maybe(word<"delivered" | "failed">({ delivered: true, failed: true })),
});

const sent = shape<Outbound>({ type: only("out"), id: text, at: text, channel: text, text, status: outbound, error: maybe(text), decidedAt: maybe(text), fromOutside: maybe(only(true)) });
const activity = either<BotActivity, "type">("type", {
  in: shape<Extract<BotActivity, { type: "in" }>>({ type: only("in"), id: text, at: text, source: text, text, status: word<"waiting" | "working" | "answered" | "failed">({ waiting: true, working: true, answered: true, failed: true }) }),
  out: sent,
});
const channel = shape<BotChannel>({ id: text, type: word<BotChannel["type"]>({ gui: true, webhook: true, link: true }), name: text, url: maybe(text), enabled: flag });
const link = shape<BotLink>({ id: text, type: text, label: text, account: text, person: maybe(text), linkedAt: maybe(text), pairing: maybe(only(true)), disabled: maybe(only(true)), mentions: maybe(only(true)), state: word<BotLink["state"]>({ connecting: true, online: true, offline: true }), problem: maybe(text) });
type Gmail = NonNullable<Bot["gmail"]>;
const gmail = shape<Gmail>({
  account: text, grants: list(text), filter: text, disabled: maybe(only(true)), problem: maybe(text), lastSync: maybe(text),
  drafts: list(shape<Gmail["drafts"][number]>({ id: text, to: text, subject: text, body: text })),
});
const invite = shape<BotInvite>({ code: text, until: text, url: maybe(text) });
const connector = shape<BotConnector>({ logo: maybe(list(shape<NonNullable<BotConnector["logo"]>[number]>({ color: text, path: text }))), primary: maybe(only(true)), mentions: maybe(only(true)), qr: maybe(text), prefix: maybe(text), type: text, label: text, steps: list(text), fields: list(shape<BotConnector["fields"][number]>({ name: text, label: text, help: text, secret: maybe(only(true)) })) });
type Target = NonNullable<BotNotification["target"]>;
const notificationFields = {
  id: text, at: text, kind: notificationKind, title: text, text, read: flag,
  target: maybe(shape<Target>({ view: word<Target["view"]>({ conversation: true, memory: true, passes: true, goals: true, automations: true, activity: true, connections: true }), id: maybe(text) })),
};

const detail = shape<Bot>({ ...summaryFields, settings, goals: list(goal), sessions: list(session), automations: list(automation), channels: list(channel), links: list(link), gmail: maybe(gmail), passes: list(pass), proposals: list(fact), outbox: list(sent) });
const withBot = shape<{ bot: Bot }>({ bot: detail });
const nothing: Read<Record<string, never>> = value => { record(value); return {}; };

// Do not silently drop a malformed argument, permission or field from a consent screen.
const complete = <T>(read: Read<T>): Read<T[]> => value => Array.isArray(value) ? value.map(item => read(item)) : refuse();
const strings = complete(text);
const tools = complete(shape<PluginTool>({
  revision: maybe(text), name: text, original: text, description: text, signature: text, example: text, writes: maybe(only(true)),
  fields: complete(shape<PluginTool["fields"][number]>({ name: text, original: text, type: text, required: flag, choices: maybe(strings), description: maybe(text) })),
}));
const review = shape<PluginReview>({
  revision: text, name: maybe(text), transport: text, command: maybe(text), args: strings, cwd: maybe(text), url: maybe(text),
  selected: maybe(strings), missing: maybe(strings), reviewRequired: maybe(flag), manualRestart: maybe(flag), waiting: maybe(flag),
  package: maybe(text), version: maybe(text), skipped: maybe(strings), withheld: maybe(strings), problem: maybe(text),
  signIn: maybe(shape<NonNullable<PluginReview["signIn"]>>({ host: text, key: maybe(only(true)), server: maybe(text) })), signedIn: maybe(only(true)),
  keys: strings, sources: strings, inputs: strings, timeoutMs: number, allowedTools: maybe(strings), tools: maybe(tools),
});
const plugin = shape<Plugin>({
  id: text, revision: maybe(text), granted: maybe(strings), limited: maybe(flag), publicPreset: maybe(flag), account: maybe(text), label: text, source: text, access: text, enabled: flag, blocked: maybe(text), mcp: maybe(review),
});
const plugins = shape<BotAnswer<"plugins">>({
  google: maybe(only(true)), installed: maybe(strings), sessions: maybe(complete(shape<{ id: string; name: string }>({ id: text, name: text }))),
  storage: maybe(word({ new: true, damaged: true, locked: true, saved: true })), cleanup: maybe(flag), recoverable: maybe(flag),
  plugins: complete(plugin) });
const readers: { [A in Action]: Read<BotAnswer<A>> } = {
  "plugin-mail": shape<BotAnswer<"plugin-mail">>({
    sources: complete(shape<BotAnswer<"plugin-mail">["sources"][number]>({ source: text, name: text, account: text, revision: text })),
    connection: maybe(shape<NonNullable<BotAnswer<"plugin-mail">["connection"]>>({ account: text, source: maybe(text), revision: text, available: flag })),
  }),
  "plugin-mail-authorize": shape<BotAnswer<"plugin-mail-authorize">>({ id: text }),
  "plugin-mail-authorization": shape<BotAnswer<"plugin-mail-authorization">>({ url: maybe(text), done: maybe(only(true)) }),
  "plugin-mail-reuse": nothing, "plugin-mail-disconnect": nothing,
  "plugin-jira": shape<BotAnswer<"plugin-jira">>({ attempt: maybe(text), launch: maybe(text), done: maybe(only(true)) }),
  "plugin-install": nothing, "plugin-grant": nothing, "plugin-connect": shape<BotAnswer<"plugin-connect">>({ plugin }),
  "plugin-signin": shape<BotAnswer<"plugin-signin">>({ attempt: maybe(text), launch: maybe(text), done: maybe(only(true)) }),
  plugins, "plugin-unlock": plugins, "plugin-import": plugins, "plugin-remove": plugins, "plugin-inspect": plugins, "plugin-toggle": plugins,
  "plugin-tools": shape<BotAnswer<"plugin-tools">>({ tools }),
  "plugin-call": shape<BotAnswer<"plugin-call">>({ result: shape<PluginResult>({
    source: text, untrusted: only(true), warning: text, notes: maybe(strings), ids: maybe(strings), text: maybe(strings),
    images: maybe(complete(shape<NonNullable<PluginResult["images"]>[number]>({ type: text, data: text }))), truncated: maybe(only(true)),
  }) }),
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
  "session-stop": shape<BotAnswer<"session-stop">>({ session }), goal: shape<BotAnswer<"goal">>({ goal }), "goal-status": shape<BotAnswer<"goal-status">>({ goal }),
  automation: shape<BotAnswer<"automation">>({ automation, secret: maybe(text) }), "automation-do": shape<BotAnswer<"automation-do">>({ automation: maybe(automation) }),
  "automation-secret": shape<BotAnswer<"automation-secret">>({ secret: text }),
  channel: shape<BotAnswer<"channel">>({ channel }), "channel-remove": nothing,
  connectors: shape<BotAnswer<"connectors">>({ connectors: list(connector) }), link: shape<BotAnswer<"link">>({ link, invite: maybe(invite) }), "link-invite": shape<BotAnswer<"link-invite">>({ invite }), "link-remove": nothing,
  integration: shape<BotAnswer<"integration">>({ message: text }), draft: nothing, authorize: shape<BotAnswer<"authorize">>({ id: text }),
  authorization: shape<BotAnswer<"authorization">>({ url: maybe(text), qr: maybe(text), done: maybe(only(true)), link: maybe(link), invite: maybe(invite) }),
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
