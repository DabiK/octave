import type { Attachment } from "../../attachments.ts";
// Trames du protocole moteur v1 (docs/protocole-moteur.md), vues du client web.
// Tout ce qui arrive du socket est validé ici : une trame inconnue ou mal formée rend `undefined` et le client l'ignore.

export const ENGINE_PROTOCOL = 1;
export const SCHEMA_VERSION = 1;

export type BtwStatus = "queued" | "delivered" | "overflow";
export interface BtwItem { role: "user" | "assistant" | "queued" | "error"; text: string; noteId?: string; status?: BtwStatus }
export type Activity = "idle" | "turn" | "closed";
export type Fields = Record<string, unknown>;

export interface JournalEvent {
  seq: number;
  at: string;
  turnId: string | null;
  type: string;
  agentId?: string;
  data: Fields;
}

export interface TaskResult {
  status: string;
  artifact: unknown;
  checks: string[];
  remaining: string[];
}

/** Un serveur MCP que l'agent propose : un mcp.json d'un seul serveur, sans valeur privée, et sa raison. */
export interface PluginProposal { server: string; reason?: string }

export type UserEvent =
  | { type: "question"; id: string; text: string; options: string[]; plugin?: PluginProposal }
  | { type: "notification"; text: string }
  | { type: "answered" | "expired"; id: string };

/** POC des widgets : surface HTML isolée que l'agent compose. Jamais journalisée. */
export interface WidgetState { id: string; agentId: string; cellId: string | null; title: string; html: string; data: unknown; pinned: boolean; version: number; createdAt: string }
export type WidgetFrame =
  | { op: "open"; widget: WidgetState }
  | { op: "data"; id: string; data: unknown; version: number }
  | { op: "pin"; id: string; pinned: boolean }
  | { op: "close"; id: string };

export interface ProviderAccess { id: string; name: string; method: "oauth" | "key" | "local"; connection: "oauth" | "key" | "local" | "environment" | "none" }
export interface ModelChoice { id: string; name: string; provider: string; connected: boolean; contextWindow: number;
  /** Modèle proposé quand on vient de connecter son fournisseur. */
  suggested?: boolean }
export type SandboxProfile = "local" | "gondolin";
interface SandboxCheck { id: string; label: string; ok: boolean; detail?: string }
export interface SandboxSettings { session: SandboxProfile; default?: SandboxProfile; override?: SandboxProfile; checks: SandboxCheck[] }
export type SandboxResult = { ok: true; launchMs: number; readyMs: number } | { ok: false; error: string };
/** Réglages publiés par le moteur. Aucun secret : des noms, des états et des chemins. */
export interface Settings {
  sandbox?: SandboxSettings;
  workerFilter?: { allow: string[] | null; crossProvider: boolean; available: string[] };
  discovery?: { enabled: boolean };
  model: string; effort: string; effectiveEffort: string; efforts: string[];
  /** Modèle consulté par les agents, ou « off » ; absent avec un moteur qui ne le publie pas. */
  advisor?: string;
  /** Advisor des sessions quand aucun défaut n'est enregistré. */
  originalAdvisor?: string;
  available: boolean; reason?: string;
  providers: ProviderAccess[]; models: ModelChoice[];
  /** Modèle par défaut des décisions typées et son accès ; absent avec un moteur qui ne le publie pas. */
  decisions?: { model: string; name: string; available: boolean };
  /** Modèles favoris, dans l'ordre où ils ont été ajoutés ; absent avec un moteur qui ne les garde pas. */
  favoriteModels?: string[];
  defaults: { onboarded?: true; model?: string; effort?: string; compactAt?: number; advisor?: string };
  storage: string;
  /** Compactage automatique du principal ; absent avec un moteur qui ne le publie pas. */
  compaction?: Compaction;
  budget?: ContextBudget;
  defaultBudget?: ContextBudget;
}
/** Choix conservés et budget effectivement appliqué par le moteur, pour la session ou les prochaines. */
export interface BudgetChoice { windowChoice?: number | "max"; compactTarget?: number | string }
export interface ContextBudget extends BudgetChoice {
  model: string; source?: string; window: number; defaultWindow: number; maxWindow?: number; windowReason?: string;
  enabled: boolean; compactAt?: number; automatic?: number; net: number; limit: number; compactReason?: string;
}
/** `compactAt` : seuil en vigueur, en jetons ; `automatic` : seuil d'origine ; `chosen` : choix de la session. */
export interface Compaction { enabled: boolean; window: number; compactAt?: number; automatic?: number; chosen?: number }
export const CONTEXT_PARTS = ["system", "tools", "user", "assistant", "thinking", "tool_calls", "tool_results", "summary"] as const;
export type ContextPartId = (typeof CONTEXT_PARTS)[number];
export interface ContextGauge { tokens: number; window: number; percent: number; source: "usage" | "estimate" }
/** Contexte du principal, en compteurs seulement. Les portions sont estimées ; le total est mesuré quand `source` vaut `usage`. */
export interface ContextBreakdown extends ContextGauge {
  parts: { id: ContextPartId; tokens: number; count: number }[];
  compaction: { enabled: boolean; compactAt?: number; compacted?: number };
}
/** Fenêtre de quota lue dans les en-têtes d'une réponse du fournisseur ou à son point d'usage. Rien n'y est déduit : un champ absent n'a pas été annoncé. */
export interface QuotaWindow {
  id: string; label: string; unit: "requests" | "tokens" | "percent";
  limit?: number; remaining?: number; usedPercent?: number; windowMinutes?: number; resetsAt?: string; observedAt?: string;
  /** Le fournisseur dit la limite atteinte. */
  exhausted?: true;
}
/** Fenêtres lues par le moteur au point d'usage du fournisseur à `at` ; sans fenêtre, `reason` dit pourquoi. */
export interface ProviderQuota { source: "usage-endpoint"; at: string; windows: QuotaWindow[]; reason?: string }
export interface ProviderLimits { at: string; status: number; windows: QuotaWindow[]; other: { name: string; value: string }[] }
export interface ModelConsumption { model: string; calls: number; input: number; output: number; cacheRead: number; cacheWrite: number }
export type PlanLimit = "plan-or-app" | "workspace";
/** Analytique des fournisseurs : limites vues et consommation par modèle depuis le lancement du moteur. */
export interface ProviderUsage { providers: { id: string; planLimit?: PlanLimit; limits?: ProviderLimits; quota?: ProviderQuota; models: ModelConsumption[] }[] }
export interface PythonVariable { name: string; type: string; preview: string }
/** Variables d'un agent : relues à la demande, ou enregistrées à la fermeture de son Python (`closed`). */
export interface VariablesSnapshot { variables: PythonVariable[]; omitted: number; closed: boolean; at: string }
export interface PythonValue {
  name: string; path: number[]; offset: number; type: string; preview: string; total: number; omitted: number; next: number | null; text?: string;
  children: { index: number; label: string; type: string; preview: string; expandable: boolean }[];
}
export type SharedRight = "read" | "append" | "write";
export interface SharedLot { id: string; version: number; owner: string | null; state: "available" | "reserved"; title?: string }
export interface Reminder { id: string; message: string; kind: string; minutes?: number; remaining?: number; calls?: number; space?: string; lot?: string }
export interface TeamMessage { seq: number; from: string; to: string; text: string; receivedAt: string }
/** Coordination de l'équipe lue dans le moteur : aucune valeur d'espace, seulement noms, versions, lots, droits, messages et rappels. */
export interface Coordination {
  spaces: { name: string; version: number }[];
  lots: { name: string; lots: SharedLot[] }[];
  access: Record<string, Record<string, SharedRight>>;
  messages: TeamMessage[];
  progress: Record<string, string>;
  reminders: Record<string, Reminder[]>;
}
/** Branche isolée encore ouverte : copie Git d'un worker, ni intégrée ni abandonnée. */
export interface Branch { id: string; name: string; running: boolean; status: string }
export type AuthStep =
  | { state: "url"; url: string } | { state: "code"; url: string; code: string } | { state: "info"; message: string }
  | { state: "prompt"; message: string; options?: { id: string; label: string }[] }
  | { state: "done" } | { state: "failed"; reason: string };

export type Frame =
  | { type: "settings"; settings: Settings }
  | { type: "sandbox_progress"; state: "running" | "done" | "failed"; message: string; /** Avec `failed` : arrêtée à la demande d'une page. */ canceled?: true }
  | { type: "sandbox_testing"; request: string; profile: SandboxProfile }
  | { type: "sandbox_result"; request: string; profile: SandboxProfile; result: SandboxResult }
  | { type: "variables"; request: string; agentId: string; snapshot: VariablesSnapshot; live?: true }
  | { type: "variable"; request: string; agentId: string; value: PythonValue }
  | { type: "coordination"; request: string; coordination: Coordination }
  | { type: "context"; request: string; context: ContextBreakdown }
  | { type: "provider_usage"; request: string; usage: ProviderUsage }
  /** Relecture : étape dont la page n'a pas vu la fin du message, notée au journal à `seq`. `title` nul : elle n'a pas de nom. `open` : message encore en cours, sans `title` tant qu'il n'a rien donné à lire. */
  | { type: "step_title"; agentId: string; seq: number; title?: string | null; open?: true }
  | { type: "cell_image"; agentId: string; cellId: string; id: number; name: string; src: string }
  | { type: "btw_delivery"; noteId: string; text: string; status: BtwStatus }
  | { type: "btw"; chat: string | null; busy: boolean; item?: BtwItem }
  | { type: "branches"; request: string; branches: Branch[] }
  | { type: "branch_diff"; request: string; agentId: string; patch: string; truncated: boolean }
  | ({ type: "auth"; provider: string } & AuthStep)
  | { type: "hello"; protocol: number; schemaVersion: number; sessionId: string; model: string; activity: Activity }
  | { type: "event"; event: JournalEvent }
  | { type: "live"; seq: number }
  | { type: "ack"; id: string; ok: boolean; reason?: string }
  | { type: "error"; reason: string }
  | { type: "result"; turnId: string; ok: true; text: string; task?: TaskResult }
  | { type: "result"; turnId: string; ok: false; reason: string }
  | { type: "agent"; agentId: string; event: Fields & { type: string } }
  | { type: "user"; event: UserEvent }
  | ({ type: "widget" } & WidgetFrame)
  | { type: "trace"; event: Fields & { type: string } }
  | { type: "closing"; reason: string };

export type Command =
  | { type: "send" | "steer"; id: string; text: string }
  | { type: "send_files"; id: string; text: string; attachments: Attachment[] }
  | { type: "background"; id: string; agentId: string; cellId: string }
  | { type: "interrupt"; id: string }
  | { type: "answer"; id: string; question: string; text: string }
  /** `gesture` : l'événement suit un clic ou une touche dans le cadre ; seul un tel événement peut réveiller l'agent. */
  | { type: "widget_event"; id: string; widget: string; name: string; value: unknown; gesture?: true }
  | ControlCommand;
/** Commandes de réglage : extension additive, qu'un moteur plus ancien refuse par un accusé négatif. */
export type ControlCommand =
  | { type: "settings" | "login_cancel"; id: string }
  | (BudgetChoice & { type: "configure"; id: string; model?: string; effort?: string; compactAt?: number; advisor?: string })
  | (BudgetChoice & { type: "set_default"; id: string; model?: string; effort?: string; compactAt?: number; advisor?: string; childSandbox?: SandboxProfile })
  | { type: "set_worker_filter"; id: string; allow: string[] | null; crossProvider: boolean; expected: { allow: string[] | null; crossProvider: boolean } }
  | { type: "set_discovery"; id: string; enabled: boolean }
  | { type: "set_favorite"; id: string; model: string; favorite: boolean }
  | { type: "sandbox_prepare" | "sandbox_cancel"; id: string }
  | { type: "sandbox_test"; id: string; profile: SandboxProfile }
  | { type: "onboard"; id: string; later: true }
  | { type: "onboard"; id: string; provider: string; connection: "oauth" | "local" | "key" | "environment" }
  | { type: "login" | "logout"; id: string; provider: string }
  | { type: "login_input"; id: string; text: string }
  | { type: "set_key"; id: string; provider: string; key: string; onboard?: true }
  | { type: "variables"; id: string; agentId: string }
  | { type: "watch_variables"; id: string; agentId: string; on: boolean }
  | { type: "variable"; id: string; agentId: string; name: string; path: number[]; offset: number }
  | { type: "coordination" | "context" | "provider_usage"; id: string }
  | { type: "compact"; id: string; instructions?: string }
  | { type: "btw_open"; id: string; text?: string }
  | { type: "btw_send"; id: string; chat: string; text: string }
  | { type: "btw_forward"; id: string; chat: string; noteId: string; text: string; reply?: boolean }
  | { type: "btw_close"; id: string; chat: string }
  | { type: "branches"; id: string }
  | { type: "branch_diff"; id: string; agentId: string }
  | { type: "branch_settle"; id: string; agentId: string; action: "merge" | "discard" };
export type ControlRequest = ControlCommand extends infer C ? C extends { id: string } ? Omit<C, "id"> : never : never;

export const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string";
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function task(value: unknown): TaskResult | undefined {
  if (!isFields(value) || !text(value.status)) return;
  return { status: value.status, artifact: value.artifact, checks: texts(value.checks) ? value.checks : [], remaining: texts(value.remaining) ? value.remaining : [] };
}

function userEvent(value: unknown): UserEvent | undefined {
  if (!isFields(value)) return;
  if (value.type === "notification" && text(value.text)) return { type: "notification", text: value.text };
  if (value.type === "question" && text(value.id) && text(value.text))
    return { type: "question", id: value.id, text: value.text, options: texts(value.options) ? value.options : [],
      ...(isFields(value.plugin) && text(value.plugin.server) ? { plugin: { server: value.plugin.server, ...(text(value.plugin.reason) ? { reason: value.plugin.reason } : {}) } } : {}) };
  if ((value.type === "answered" || value.type === "expired") && text(value.id)) return { type: value.type, id: value.id };
}

function widget(value: Fields): Frame | undefined {
  const w = value.widget;
  if (value.op === "open" && isFields(w) && text(w.id) && text(w.agentId) && (w.cellId === null || text(w.cellId)) && text(w.title) && text(w.html)
    && typeof w.pinned === "boolean" && count(w.version) && text(w.createdAt))
    return { type: "widget", op: "open", widget: { id: w.id, agentId: w.agentId, cellId: w.cellId, title: w.title, html: w.html, data: w.data ?? null,
      pinned: w.pinned, version: w.version, createdAt: w.createdAt } };
  if (value.op === "data" && text(value.id) && count(value.version)) return { type: "widget", op: "data", id: value.id, data: value.data ?? null, version: value.version };
  if (value.op === "pin" && text(value.id) && typeof value.pinned === "boolean") return { type: "widget", op: "pin", id: value.id, pinned: value.pinned };
  if (value.op === "close" && text(value.id)) return { type: "widget", op: "close", id: value.id };
}

const isHttp = (value: unknown): value is string => text(value) && /^https?:\/\//i.test(value);
/** `gondolin-rw`, publié par un moteur lancé avant la VM unique, désigne la même VM. */
function profileOf(value: unknown): SandboxProfile | undefined {
  const name = value === "gondolin-rw" ? "gondolin" : value;
  return name === "local" || name === "gondolin" ? name : undefined;
}
function sandboxSettings(value: unknown): SandboxSettings | undefined {
  if (!isFields(value) || !Array.isArray(value.checks)) return;
  const session = profileOf(value.session);
  if (!session) return;
  const checks = value.checks.filter((item): item is SandboxCheck => isFields(item) && text(item.id) && text(item.label)
    && typeof item.ok === "boolean" && (item.detail === undefined || text(item.detail)));
  const preferred = profileOf(value.default), override = profileOf(value.override);
  return { session, checks, ...(preferred ? { default: preferred } : {}), ...(override ? { override } : {}) };
}

function contextBudget(value: unknown): ContextBudget | undefined {
  if (!isFields(value) || !text(value.model) || !count(value.window) || !count(value.defaultWindow) || typeof value.enabled !== "boolean"
    || typeof value.net !== "number" || value.net < 0 || value.net > 100 || !count(value.limit)) return;
  return {
    model: value.model, window: value.window, defaultWindow: value.defaultWindow, enabled: value.enabled, net: value.net, limit: value.limit,
    ...(text(value.source) ? { source: value.source } : {}), ...(count(value.maxWindow) && value.maxWindow > 0 ? { maxWindow: value.maxWindow } : {}),
    windowChoice: value.windowChoice === "max" || count(value.windowChoice) ? value.windowChoice : undefined,
    ...(text(value.windowReason) ? { windowReason: value.windowReason } : {}),
    ...(count(value.compactTarget) || (text(value.compactTarget) && /^(?:[1-9]\d?|100)%$/.test(value.compactTarget)) ? { compactTarget: value.compactTarget } : {}),
    ...(count(value.compactAt) ? { compactAt: value.compactAt } : {}), ...(count(value.automatic) ? { automatic: value.automatic } : {}),
    ...(text(value.compactReason) ? { compactReason: value.compactReason } : {}),
  };
}

function settings(value: unknown): Settings | undefined {
  if (!isFields(value) || !text(value.model) || typeof value.effort !== "string" || typeof value.available !== "boolean") return;
  const providers = Array.isArray(value.providers) ? value.providers.filter((item): item is ProviderAccess => isFields(item) && text(item.id) && text(item.name)
    && ["oauth", "key", "local"].includes(item.method as string) && ["oauth", "key", "local", "environment", "none"].includes(item.connection as string)) : [];
  const models = Array.isArray(value.models) ? value.models.filter((item): item is ModelChoice => isFields(item) && text(item.id) && typeof item.name === "string"
    && text(item.provider) && typeof item.connected === "boolean").map(item => ({ ...item, contextWindow: typeof item.contextWindow === "number" ? item.contextWindow : 0 })) : [];
  const sandbox = sandboxSettings(value.sandbox), decisions = value.decisions;
  const budget = contextBudget(value.budget), defaultBudget = contextBudget(value.defaultBudget);
  const defaults = isFields(value.defaults) ? value.defaults : {}, policy = value.compaction;
  const compaction: Compaction | undefined = isFields(policy) && typeof policy.enabled === "boolean" && count(policy.window) ? { enabled: policy.enabled, window: policy.window,
    ...(count(policy.compactAt) ? { compactAt: policy.compactAt } : {}), ...(count(policy.automatic) ? { automatic: policy.automatic } : {}),
    ...(count(policy.chosen) ? { chosen: policy.chosen } : {}) } : undefined;
  return {
    model: value.model, effort: value.effort, effectiveEffort: typeof value.effectiveEffort === "string" ? value.effectiveEffort : value.effort,
    efforts: texts(value.efforts) ? value.efforts : [], available: value.available, ...(text(value.reason) ? { reason: value.reason } : {}),
    providers, models, ...(text(value.advisor) ? { advisor: value.advisor } : {}), ...(text(value.originalAdvisor) ? { originalAdvisor: value.originalAdvisor } : {}),
    ...(isFields(decisions) && text(decisions.model) && text(decisions.name) && typeof decisions.available === "boolean"
      ? { decisions: { model: decisions.model, name: decisions.name, available: decisions.available } } : {}),
    defaults: { ...(defaults.onboarded === true ? { onboarded: true as const } : {}), ...(text(defaults.model) ? { model: defaults.model } : {}), ...(text(defaults.effort) ? { effort: defaults.effort } : {}), ...(text(defaults.advisor) ? { advisor: defaults.advisor } : {}),
      ...(count(defaults.compactAt) && defaults.compactAt > 0 ? { compactAt: defaults.compactAt } : {}) },
    storage: typeof value.storage === "string" ? value.storage : "",
    ...(texts(value.favoriteModels) ? { favoriteModels: value.favoriteModels } : {}),
    ...(budget ? { budget } : {}), ...(defaultBudget ? { defaultBudget } : {}),
    ...(compaction ? { compaction } : {}), ...(sandbox ? { sandbox } : {}),
    ...(isFields(value.workerFilter) && (value.workerFilter.allow === null || texts(value.workerFilter.allow))
      && texts(value.workerFilter.available) && typeof value.workerFilter.crossProvider === "boolean"
      ? { workerFilter: { allow: value.workerFilter.allow, available: value.workerFilter.available, crossProvider: value.workerFilter.crossProvider } } : {}),
    ...(isFields(value.discovery) && typeof value.discovery.enabled === "boolean"
      ? { discovery: { enabled: value.discovery.enabled } } : {}),
  };
}
/** Jauge du contexte, telle que le journal et le moteur la donnent. */
export function contextGauge(value: unknown): ContextGauge | undefined {
  if (!isFields(value) || !count(value.tokens) || !count(value.window) || typeof value.percent !== "number" || !Number.isFinite(value.percent)) return;
  return { tokens: value.tokens, window: value.window, percent: value.percent, source: value.source === "usage" ? "usage" : "estimate" };
}
function contextBreakdown(value: unknown): ContextBreakdown | undefined {
  const gauge = contextGauge(value);
  if (!gauge || !isFields(value) || !Array.isArray(value.parts)) return;
  // Une portion par nom connu, dans l'ordre d'affichage : un doublon, un nom inconnu ou un compteur illisible est écarté.
  const parts = CONTEXT_PARTS.flatMap(id => {
    const part = (value.parts as unknown[]).find((item): item is Fields => isFields(item) && item.id === id && count(item.tokens) && count(item.count));
    return part ? [{ id, tokens: part.tokens as number, count: part.count as number }] : [];
  });
  const policy = isFields(value.compaction) ? value.compaction : {};
  return { ...gauge, parts, compaction: { enabled: policy.enabled === true, ...(count(policy.compactAt) ? { compactAt: policy.compactAt } : {}),
    ...(count(policy.compacted) ? { compacted: policy.compacted } : {}) } };
}
/** Une fenêtre sans identifiant, sans libellé ou au compteur illisible est écartée ; un champ illisible d'une fenêtre lisible est omis. */
function quotaWindow(value: unknown): QuotaWindow | undefined {
  if (!isFields(value) || !text(value.id) || !text(value.label) || !["requests", "tokens", "percent"].includes(value.unit as string)) return;
  const numbers = [value.limit, value.remaining, value.usedPercent, value.windowMinutes];
  if (numbers.some(item => item !== undefined && (typeof item !== "number" || !Number.isFinite(item) || item < 0))) return;
  const [limit, remaining, usedPercent, windowMinutes] = numbers as (number | undefined)[];
  return { id: value.id, label: value.label, unit: value.unit as QuotaWindow["unit"], ...(limit !== undefined ? { limit } : {}), ...(remaining !== undefined ? { remaining } : {}),
    ...(usedPercent !== undefined ? { usedPercent } : {}), ...(windowMinutes !== undefined ? { windowMinutes } : {}),
    ...(text(value.observedAt) && Number.isFinite(Date.parse(value.observedAt)) ? { observedAt: value.observedAt } : {}),
    ...(text(value.resetsAt) && Number.isFinite(Date.parse(value.resetsAt)) ? { resetsAt: value.resetsAt } : {}), ...(value.exhausted === true ? { exhausted: true as const } : {}) };
}
/** Une lecture d'une source inconnue ou sans heure lisible est écartée ; une raison illisible est omise. */
function providerQuota(value: unknown): ProviderQuota | undefined {
  if (!isFields(value) || value.source !== "usage-endpoint" || !text(value.at) || !Number.isFinite(Date.parse(value.at))) return;
  return { source: value.source, at: value.at, windows: list(value.windows, quotaWindow), ...(text(value.reason) ? { reason: value.reason.slice(0, 200) } : {}) };
}
function providerUsage(value: unknown): ProviderUsage | undefined {
  if (!isFields(value) || !Array.isArray(value.providers)) return;
  return { providers: list(value.providers, provider => {
    if (!isFields(provider) || !text(provider.id)) return;
    const limits = provider.limits, quota = providerQuota(provider.quota);
    return { id: provider.id, ...(quota ? { quota } : {}),
      ...(provider.id === "openai" && (provider.planLimit === "plan-or-app" || provider.planLimit === "workspace") ? { planLimit: provider.planLimit } : {}),
      ...(isFields(limits) && text(limits.at) && typeof limits.status === "number" ? { limits: { at: limits.at, status: limits.status, windows: list(limits.windows, quotaWindow),
        other: list(limits.other, header => isFields(header) && text(header.name) && text(header.value) ? { name: header.name, value: header.value } : undefined) } } : {}),
      models: list(provider.models, model => isFields(model) && text(model.model) && [model.calls, model.input, model.output, model.cacheRead, model.cacheWrite].every(count)
        ? { model: model.model, calls: model.calls as number, input: model.input as number, output: model.output as number, cacheRead: model.cacheRead as number, cacheWrite: model.cacheWrite as number } : undefined) };
  }) };
}
function snapshot(value: unknown): VariablesSnapshot | undefined {
  if (!isFields(value) || !Array.isArray(value.variables)) return;
  const variables = value.variables.filter((row): row is PythonVariable => isFields(row) && text(row.name) && typeof row.type === "string" && typeof row.preview === "string")
    .map(({ name, type, preview }) => ({ name, type, preview }));
  return { variables, omitted: count(value.omitted) ? value.omitted : 0, closed: value.closed === true, at: typeof value.at === "string" ? value.at : "" };
}
function pythonValue(value: unknown): PythonValue | undefined {
  if (!isFields(value) || !text(value.name) || !Array.isArray(value.path) || !value.path.every(count) || typeof value.type !== "string" || typeof value.preview !== "string") return;
  const children = Array.isArray(value.children) ? value.children.filter((child): child is PythonValue["children"][number] => isFields(child) && count(child.index)
    && typeof child.label === "string" && typeof child.type === "string" && typeof child.preview === "string" && typeof child.expandable === "boolean") : [];
  return { name: value.name, path: value.path as number[], offset: count(value.offset) ? value.offset : 0, type: value.type, preview: value.preview,
    total: count(value.total) ? value.total : 0, omitted: count(value.omitted) ? value.omitted : 0, next: count(value.next) ? value.next : null,
    ...(typeof value.text === "string" ? { text: value.text } : {}), children };
}
const rights = new Set(["read", "append", "write"]);
const list = <T,>(value: unknown, item: (entry: unknown) => T | undefined): T[] => Array.isArray(value) ? value.map(item).filter((entry): entry is T => entry !== undefined) : [];
function coordination(value: unknown): Coordination | undefined {
  if (!isFields(value)) return;
  const record = <T,>(source: unknown, item: (entry: unknown) => T | undefined): Record<string, T> => isFields(source)
    ? Object.fromEntries(Object.entries(source).map(([key, entry]) => [key, item(entry)] as const).filter((pair): pair is [string, T] => pair[1] !== undefined)) : {};
  return {
    spaces: list(value.spaces, space => isFields(space) && text(space.name) && count(space.version) ? { name: space.name, version: space.version } : undefined),
    lots: list(value.lots, table => isFields(table) && text(table.name) ? { name: table.name, lots: list(table.lots, lot => isFields(lot) && text(lot.id) && count(lot.version)
      && (lot.owner === null || text(lot.owner)) && (lot.state === "available" || lot.state === "reserved")
      ? { id: lot.id, version: lot.version, owner: lot.owner as string | null, state: lot.state, ...(text(lot.title) ? { title: lot.title } : {}) } : undefined) } : undefined),
    access: record(value.access, access => isFields(access) ? Object.fromEntries(Object.entries(access).filter((pair): pair is [string, SharedRight] => typeof pair[1] === "string" && rights.has(pair[1]))) : undefined),
    messages: list(value.messages, message => isFields(message) && count(message.seq) && text(message.from) && text(message.to) && text(message.text) && text(message.receivedAt)
      ? { seq: message.seq, from: message.from, to: message.to, text: message.text, receivedAt: message.receivedAt } : undefined),
    progress: record(value.progress, entry => text(entry) ? entry : undefined),
    reminders: record(value.reminders, entries => Array.isArray(entries) ? list(entries, entry => isFields(entry) && text(entry.id) && text(entry.message) && text(entry.kind) ? {
      id: entry.id, message: entry.message, kind: entry.kind,
      ...(typeof entry.minutes === "number" && Number.isFinite(entry.minutes) ? { minutes: entry.minutes } : {}),
      ...(count(entry.remaining) ? { remaining: entry.remaining } : {}), ...(typeof entry.calls === "number" && Number.isSafeInteger(entry.calls) ? { calls: entry.calls } : {}),
      ...(text(entry.space) ? { space: entry.space } : {}), ...(text(entry.lot) ? { lot: entry.lot } : {}) } : undefined) : undefined),
  };
}
function auth(value: Fields): Frame | undefined {
  if (!text(value.provider)) return;
  const base = { type: "auth" as const, provider: value.provider };
  // Seul un lien http(s) est gardé : il sera ouvert par l'utilisateur.
  if (value.state === "url" && isHttp(value.url)) return { ...base, state: "url", url: value.url };
  if (value.state === "code" && isHttp(value.url) && text(value.code)) return { ...base, state: "code", url: value.url, code: value.code };
  if (value.state === "info" && typeof value.message === "string") return { ...base, state: "info", message: value.message };
  if (value.state === "prompt" && typeof value.message === "string") {
    const options = Array.isArray(value.options) ? value.options.filter((item): item is { id: string; label: string } => isFields(item) && text(item.id) && typeof item.label === "string")
      .map(({ id, label }) => ({ id, label })) : [];
    return { ...base, state: "prompt", message: value.message, ...(options.length ? { options } : {}) };
  }
  if (value.state === "done") return { ...base, state: "done" };
  if (value.state === "failed") return { ...base, state: "failed", reason: text(value.reason) ? value.reason : "Sign-in failed." };
}

/** Rend la trame si elle est d'un type connu et bien formée, `undefined` sinon. Ne lève jamais. */
export function parseFrame(raw: string): Frame | undefined {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return; }
  if (!isFields(value)) return;
  switch (value.type) {
    case "hello":
      if (!text(value.sessionId) || !text(value.model) || typeof value.protocol !== "number" || typeof value.schemaVersion !== "number") return;
      return { type: "hello", protocol: value.protocol, schemaVersion: value.schemaVersion, sessionId: value.sessionId, model: value.model,
        activity: value.activity === "turn" || value.activity === "closed" ? value.activity : "idle" };
    case "event": {
      const event = value.event;
      if (!isFields(event) || !count(event.seq) || event.seq < 1 || !text(event.type)) return;
      return { type: "event", event: { seq: event.seq, type: event.type, at: text(event.at) ? event.at : "",
        turnId: text(event.turnId) ? event.turnId : null, ...(text(event.agentId) ? { agentId: event.agentId } : {}),
        data: isFields(event.data) ? event.data : {} } };
    }
    case "live": return count(value.seq) ? { type: "live", seq: value.seq } : undefined;
    case "ack":
      if (!text(value.id) || typeof value.ok !== "boolean") return;
      return { type: "ack", id: value.id, ok: value.ok, ...(text(value.reason) ? { reason: value.reason } : {}) };
    case "error": return { type: "error", reason: text(value.reason) ? value.reason : "Engine error." };
    case "result": {
      if (!text(value.turnId)) return;
      if (value.ok === true && text(value.text)) {
        const remise = task(value.task);
        return { type: "result", turnId: value.turnId, ok: true, text: value.text, ...(remise ? { task: remise } : {}) };
      }
      if (value.ok === false) return { type: "result", turnId: value.turnId, ok: false, reason: text(value.reason) ? value.reason : "Request failed." };
      return;
    }
    case "agent": {
      const event = value.event;
      if (!text(value.agentId) || !isFields(event) || !text(event.type)) return;
      return { type: "agent", agentId: value.agentId, event: event as Fields & { type: string } };
    }
    case "step_title":
      if (!text(value.agentId) || typeof value.seq !== "number" || (value.title !== undefined && value.title !== null && !text(value.title))) return;
      return { type: "step_title", agentId: value.agentId, seq: value.seq, ...(value.title === undefined ? {} : { title: value.title }), ...(value.open === true ? { open: true as const } : {}) };
    case "cell_image":
      if (!text(value.agentId) || !text(value.cellId) || !count(value.id) || !text(value.name) || !text(value.data)
        || (value.mimeType !== "image/png" && value.mimeType !== "image/jpeg")) return;
      return { type: "cell_image", agentId: value.agentId, cellId: value.cellId, id: value.id, name: value.name, src: `data:${value.mimeType};base64,${value.data}` };
    case "user": {
      const event = userEvent(value.event);
      return event ? { type: "user", event } : undefined;
    }
    case "widget": return widget(value);
    case "trace": {
      const event = value.event;
      if (!isFields(event) || !text(event.type)) return;
      return { type: "trace", event: event as Fields & { type: string } };
    }
    case "settings": { const parsed = settings(value.settings); return parsed && { type: "settings", settings: parsed }; }
    case "sandbox_progress":
      if (text(value.message) && (value.state === "running" || value.state === "done" || value.state === "failed"))
        return { type: "sandbox_progress", state: value.state, message: value.message, ...(value.canceled === true ? { canceled: true as const } : {}) };
      return;
    case "sandbox_testing": {
      const profile = profileOf(value.profile);
      if (profile && text(value.request)) return { type: "sandbox_testing", request: value.request, profile };
      return;
    }
    case "sandbox_result": {
      const result = value.result;
      const profile = profileOf(value.profile);
      if (!profile || !text(value.request) || !isFields(result)) return;
      const base = { type: "sandbox_result" as const, profile, request: value.request };
      if (result.ok === true && count(result.launchMs) && count(result.readyMs))
        return { ...base, result: { ok: true, launchMs: result.launchMs, readyMs: result.readyMs } };
      if (result.ok === false && text(result.error)) return { ...base, result: { ok: false, error: result.error } };
      return;
    }
    case "auth": return auth(value);
    case "variables": {
      const parsed = snapshot(value.snapshot);
      return parsed && text(value.request) && text(value.agentId) ? { type: "variables", request: value.request, agentId: value.agentId, snapshot: parsed, ...(value.live === true ? { live: true as const } : {}) } : undefined;
    }
    case "btw_delivery":
      if (text(value.noteId) && text(value.text) && (value.status === "queued" || value.status === "delivered" || value.status === "overflow"))
        return { type: "btw_delivery", noteId: value.noteId, text: value.text, status: value.status };
      return;
    case "btw": {
      const { chat, busy, item } = value;
      if (!(chat === null || text(chat)) || typeof busy !== "boolean") return;
      if (item === undefined) return { type: "btw", chat, busy };
      if (!isFields(item) || !text(item.text)) return;
      const { role } = item;
      if (role === "user" || role === "assistant" || role === "queued" || role === "error")
        return { type: "btw", chat, busy, item: { role, text: item.text, ...(role === "queued" && text(item.noteId) ? { noteId: item.noteId, status: item.status === "delivered" || item.status === "overflow" ? item.status : "queued" } : {}) } };
      return;
    }
    case "branches": return text(value.request) && Array.isArray(value.branches) ? { type: "branches", request: value.request,
      branches: list(value.branches, branch => isFields(branch) && text(branch.id) && text(branch.name) && typeof branch.running === "boolean" && text(branch.status)
        ? { id: branch.id, name: branch.name, running: branch.running, status: branch.status } : undefined) } : undefined;
    case "branch_diff": return text(value.request) && text(value.agentId) && text(value.patch) && typeof value.truncated === "boolean"
      ? { type: "branch_diff", request: value.request, agentId: value.agentId, patch: value.patch, truncated: value.truncated } : undefined;
    case "coordination": {
      const parsed = coordination(value.coordination);
      return parsed && text(value.request) ? { type: "coordination", request: value.request, coordination: parsed } : undefined;
    }
    case "context": {
      const parsed = contextBreakdown(value.context);
      return parsed && text(value.request) ? { type: "context", request: value.request, context: parsed } : undefined;
    }
    case "provider_usage": {
      const parsed = providerUsage(value.usage);
      return parsed && text(value.request) ? { type: "provider_usage", request: value.request, usage: parsed } : undefined;
    }
    case "variable": {
      const parsed = pythonValue(value.value);
      return parsed && text(value.request) && text(value.agentId) ? { type: "variable", request: value.request, agentId: value.agentId, value: parsed } : undefined;
    }
    case "closing": return { type: "closing", reason: text(value.reason) ? value.reason : "Engine shutting down." };
  }
}
