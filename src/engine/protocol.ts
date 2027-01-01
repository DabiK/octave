import { validChoices, type BudgetChoices } from "../context-budget.ts";
import { validAttachments, type Attachment } from "../attachments.ts";
import { selector } from "../routing/config.ts";
import { isSandboxProfile, type SandboxProfile } from "../child-sandbox.ts";
import type { SandboxResult } from "../infra/gondolin-setup.ts";
import type { UserEvent } from "../user-channel.ts";
import type { SessionEvent } from "../session-log.ts";
import type { ChatAgentEvent } from "../chat-ui.ts";
import type { ReplObserver } from "../repl-tool.ts";
import type { TaskResult } from "../task-result.ts";
import type { AuthNotice, EngineSettings } from "./control.ts";
import type { PythonValue, PythonValueRequest } from "../chat-python.ts";
import type { VariablesSnapshot } from "./pythons.ts";
import type { AgentSession } from "../session.ts";
import type { ContextBreakdown } from "../context-breakdown.ts";
import type { ProviderUsage } from "../provider-usage.ts";
import type { WidgetFrame } from "../widgets.ts";
import type { EventsOverview } from "../session-events.ts";
import type { BtwStatus } from "../btw-inbox.ts";
export interface BtwItem { role: "user" | "assistant" | "queued" | "error"; text: string; noteId?: string; status?: BtwStatus }
export type Coordination = ReturnType<AgentSession["coordination"]>;
export type Branch = ReturnType<AgentSession["branches"]>[number];
/** Ce que le moteur offre des branches isolées de la session. */
export interface EngineBranches {
  branches(): Branch[];
  branchDiff(id: string, signal: AbortSignal): Promise<string>;
  settleBranch(id: string, action: "merge" | "discard", signal: AbortSignal): Promise<void>;
}

export const ENGINE_PROTOCOL = 1;
export type EngineActivity = "idle" | "turn" | "closed";
export type EngineCommand = { type: "send" | "steer"; id: string; text: string }
  | { type: "send_files"; id: string; text: string; attachments: Attachment[] } | { type: "interrupt"; id: string }
  | { type: "background"; id: string; agentId: string; cellId: string }
  | { type: "answer"; id: string; question: string; text: string }
  /** POC des widgets : événement `octave.emit` d'un widget, remis au Python du principal. */
  /** `gesture` : la page a vu l'événement suivre un clic ou une touche dans le cadre ; seul un tel événement réveille l'agent. */
  | { type: "widget_event"; id: string; widget: string; name: string; value: unknown; gesture?: true } | EngineControlCommand;
/** Réglages : extension additive à la v1, refusée par un moteur qui ne l'offre pas. */
export type EngineControlCommand = { type: "settings" | "login_cancel"; id: string }
  | (BudgetChoices & { type: "configure"; id: string; model?: string; effort?: string; advisor?: string })
  | { type: "set_worker_filter"; id: string; allow: string[] | null; crossProvider: boolean; expected: { allow: string[] | null; crossProvider: boolean } }
  | { type: "set_discovery"; id: string; enabled: boolean }
  | (BudgetChoices & { type: "set_default"; id: string; model?: string; effort?: string; advisor?: string; childSandbox?: SandboxProfile })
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
  | { type: "coordination" | "context" | "provider_usage" | "schedules"; id: string }
  | { type: "schedule_cancel"; id: string; schedule: string }
  | { type: "compact"; id: string; instructions?: string }
  | { type: "btw_open"; id: string; text?: string }
  | { type: "btw_send"; id: string; chat: string; text: string }
  | { type: "btw_forward"; id: string; chat: string; noteId: string; text: string; reply?: boolean }
  | { type: "btw_close"; id: string; chat: string }
  | { type: "branches"; id: string }
  | { type: "branch_diff"; id: string; agentId: string }
  | { type: "branch_settle"; id: string; agentId: string; action: "merge" | "discard" }
  | ({ type: "variable"; id: string; agentId: string } & PythonValueRequest);
export type EngineResult =
  | { type: "result"; turnId: string; ok: true; text: string; task?: TaskResult }
  | { type: "result"; turnId: string; ok: false; reason: string };

export type EngineLiveMessage =
  | { type: "agent"; agentId: string; event: ChatAgentEvent }
  | { type: "trace"; event: Parameters<ReplObserver>[0] };

export type EngineMessage =
  | { type: "user"; event: UserEvent }
  | ({ type: "widget" } & WidgetFrame)
  | { type: "hello"; protocol: 1; schemaVersion: 1; sessionId: string; model: string; activity: EngineActivity }
  | { type: "event"; event: SessionEvent }
  | { type: "live"; seq: number }
  /**
   * Relecture seulement : nom d'une étape dont le client n'a pas vu la fin du message. En direct, il se lit dans la réflexion.
   * `seq` : numéro du journal à la fin de ce message, pour reconnaître une étape déjà reçue. `title` nul : ce message a réfléchi sans nommer
   * son étape. `open` : il est encore en cours, `seq` est son début, et `title` manque tant qu'il n'a rien donné à lire.
   */
  | { type: "step_title"; agentId: string; seq: number; title?: string | null; open?: true }
  /** Aperçu réduit d'une image jointe par `repl.image`, pour la cellule qui l'a jointe. Jamais journalisé. `id` croît avec les images du moteur. */
  | { type: "cell_image"; agentId: string; cellId: string; id: number; name: string; mimeType: string; data: string }
  | { type: "ack"; id: string; ok: true }
  | { type: "ack"; id: string; ok: false; reason: string }
  | { type: "error"; reason: string }
  | EngineLiveMessage
  | { type: "settings"; settings: EngineSettings }
  | { type: "sandbox_progress"; state: "running" | "done" | "failed"; message: string; /** Avec `failed` : arrêtée à la demande d'une page. */ canceled?: true }
  | { type: "sandbox_testing"; request: string; profile: SandboxProfile }
  | { type: "sandbox_result"; request: string; profile: SandboxProfile; result: SandboxResult }
  | { type: "variables"; request: string; agentId: string; snapshot: VariablesSnapshot; live?: true }
  | { type: "variable"; request: string; agentId: string; value: PythonValue }
  | { type: "coordination"; request: string; coordination: Coordination }
  | { type: "context"; request: string; context: ContextBreakdown }
  | { type: "provider_usage"; request: string; usage: ProviderUsage }
  | ({ type: "schedules"; request: string } & EventsOverview)
  | { type: "btw_delivery"; noteId: string; text: string; status: BtwStatus }
  | { type: "btw"; chat: string | null; busy: boolean; item?: BtwItem }
  | { type: "branches"; request: string; branches: Branch[] }
  | { type: "branch_diff"; request: string; agentId: string; patch: string; truncated: boolean }
  | ({ type: "auth"; provider: string } & (AuthNotice | { state: "done" } | { state: "failed"; reason: string }))
  | EngineResult
  | { type: "closing"; reason: string };

export function parseCommand(text: string, current?: (link: string, association: number) => boolean): EngineCommand | Extract<EngineMessage, { ok: false; id: string } | { type: "error" }> {
  let value: Partial<EngineCommand> | null;
  try { value = JSON.parse(text); } catch { return { type: "error", reason: "Invalid JSON." }; }
  if (typeof value?.id !== "string") return { type: "error", reason: "Missing or invalid command ID." };
  const { id } = value;
  // Une enveloppe distincte : un moteur sans ce contrôle doit refuser, jamais ignorer la condition.
  const envelope = value as Record<string, unknown>;
  if (envelope.type === "linked_command") {
    const { link, association, command } = envelope;
    if (typeof link !== "string" || typeof association !== "number" || !command || typeof command !== "object" ||
        !current?.(link, association)) return { type: "ack", id, ok: false, reason: "This connection has changed." };
    value = { ...command, id } as Partial<EngineCommand>;
  }
  if (value.type === "answer" && typeof value.question === "string" && typeof value.text === "string")
    return { type: "answer", id, question: value.question, text: value.text };
  if (value.type === "background" && typeof value.agentId === "string" && typeof value.cellId === "string")
    return { type: "background", id, agentId: value.agentId, cellId: value.cellId };
  if (value.type === "interrupt") return { type: "interrupt", id };
  // A distinct command prevents older engines from accepting the text but silently dropping files.
  if (value.type === "send_files" && typeof value.text === "string") {
    if (!validAttachments(value.attachments)) return { type: "ack", id, ok: false, reason: "Invalid attachments. Select up to 8 files (12 MiB total)." };
    return { type: "send_files", id, text: value.text, attachments: value.attachments };
  }
  if ((value.type === "send" || value.type === "steer") && typeof value.text === "string") return { type: value.type, id, text: value.text };
  const fields = value as Record<string, unknown>, field = (name: string) => typeof fields[name] === "string" ? fields[name] as string : undefined;
  if (value.type === "widget_event" && typeof fields.widget === "string" && typeof fields.name === "string")
    return { type: "widget_event", id, widget: fields.widget, name: fields.name, value: fields.value ?? null, ...(fields.gesture === true ? { gesture: true as const } : {}) };
  if (value.type === "settings" || value.type === "login_cancel") return { type: value.type, id };
  if (value.type === "set_worker_filter" && Object.keys(fields).length === 5 && typeof fields.crossProvider === "boolean"
    && (fields.allow === null || (Array.isArray(fields.allow) && fields.allow.every(selector)))) {
    const expected = value.expected;
    if (expected && typeof expected === "object" && Object.keys(expected).length === 2 && typeof expected.crossProvider === "boolean"
      && (expected.allow === null || (Array.isArray(expected.allow) && expected.allow.every(selector))))
      return { type: value.type, id, allow: fields.allow, crossProvider: fields.crossProvider, expected };
  }
  if (value.type === "set_discovery" && typeof fields.enabled === "boolean" && Object.keys(fields).length === 3)
    return { type: value.type, id, enabled: fields.enabled };
  if (value.type === "set_favorite" && selector(fields.model) && typeof fields.favorite === "boolean")
    return { type: value.type, id, model: fields.model as string, favorite: fields.favorite };
  if (value.type === "sandbox_prepare" || value.type === "sandbox_cancel") return { type: value.type, id };
  if (value.type === "sandbox_test" && isSandboxProfile(fields.profile)) return { type: value.type, id, profile: fields.profile };
  // `compactAt` : seuil du compactage automatique en jetons ; zéro rend le seuil d'origine.
  const { childSandbox } = fields;
  const budget = { compactAt: fields.compactAt, windowChoice: fields.windowChoice, compactTarget: fields.compactTarget };
  if ((value.type === "configure" || value.type === "set_default") && [fields.model, fields.effort, fields.advisor].every(item => item === undefined || typeof item === "string")
    && validChoices(budget)
    && (childSandbox === undefined || (value.type === "set_default" && isSandboxProfile(childSandbox)))
    && (fields.model !== undefined || fields.effort !== undefined || fields.advisor !== undefined || Object.values(budget).some(v => v !== undefined) || childSandbox !== undefined)) {
    const { compactAt, windowChoice, compactTarget } = budget;
    const model = field("model"), effort = field("effort"), advisor = field("advisor");
    return { type: value.type, id, ...(childSandbox !== undefined ? { childSandbox } : {}), ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(advisor !== undefined ? { advisor } : {}), ...(compactAt !== undefined ? { compactAt } : {}),
      ...(windowChoice !== undefined ? { windowChoice } : {}), ...(compactTarget !== undefined ? { compactTarget } : {}) };
  }
  const provider = field("provider");
  if (value.type === "onboard") {
    if (fields.later === true && !provider) return { type: "onboard", id, later: true };
    const { connection } = fields;
    if (provider && fields.later === undefined && (connection === "oauth" || connection === "key" || connection === "local" || connection === "environment"))
      return { type: "onboard", id, provider, connection };
  }
  if ((value.type === "login" || value.type === "logout") && provider) return { type: value.type, id, provider };
  if (value.type === "login_input" && typeof value.text === "string") return { type: "login_input", id, text: value.text };
  const agentId = field("agentId");
  if (value.type === "variables" && agentId) return { type: "variables", id, agentId };
  if (value.type === "watch_variables" && agentId && typeof fields.on === "boolean") return { type: "watch_variables", id, agentId, on: fields.on };
  if (value.type === "coordination" || value.type === "context" || value.type === "provider_usage" || value.type === "schedules") return { type: value.type, id };
  if (value.type === "schedule_cancel" && typeof value.schedule === "string") return { type: "schedule_cancel", id, schedule: value.schedule };
  // Consigne facultative pour le résumeur : sa longueur est vérifiée par la compaction, qui en donne la raison.
  if (value.type === "compact" && (fields.instructions === undefined || typeof fields.instructions === "string"))
    return { type: "compact", id, ...(fields.instructions !== undefined ? { instructions: fields.instructions as string } : {}) };
  if (value.type === "btw_open" && (value.text === undefined || typeof value.text === "string"))
    return { type: "btw_open", id, text: value.text };
  if (value.type === "btw_send" && typeof value.chat === "string" && typeof value.text === "string")
    return { type: "btw_send", id, chat: value.chat, text: value.text };
  if (value.type === "btw_forward" && typeof value.chat === "string" && typeof value.text === "string" && typeof value.noteId === "string"
    && (value.reply === undefined || typeof value.reply === "boolean"))
    return { type: "btw_forward", id, chat: value.chat, text: value.text, noteId: value.noteId, ...(value.reply ? { reply: true } : {}) };
  if (value.type === "btw_close" && typeof value.chat === "string") return { type: "btw_close", id, chat: value.chat };
  if (value.type === "branches") return { type: "branches", id };
  if (value.type === "branch_diff" && agentId) return { type: "branch_diff", id, agentId };
  if (value.type === "branch_settle" && agentId && (fields.action === "merge" || fields.action === "discard")) return { type: "branch_settle", id, agentId, action: fields.action };
  const name = field("name"), path = fields.path, offset = fields.offset ?? 0;
  if (value.type === "variable" && agentId && name && Array.isArray(path) && path.every(item => Number.isSafeInteger(item)) && Number.isSafeInteger(offset))
    return { type: "variable", id, agentId, name, path: path as number[], offset: offset as number };
  if (value.type === "set_key" && provider && typeof fields.key === "string") return { type: "set_key", id, provider, key: fields.key, ...(fields.onboard === true ? { onboard: true as const } : {}) };
  return { type: "ack", id, ok: false, reason: "Unknown or invalid command." };
}
