import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { AgentSession } from "./session.ts";
import type { TaskResult } from "./task-result.ts";
import { AgentRunError } from "./agent-run.ts";
import type { ChatUI } from "./chat-ui.ts";
import { join } from "node:path";
import { CHAT_HELP } from "./chat-commands.ts";
import { inspectPython, inspectPythonValue } from "./chat-python.ts";
import { discoverSkills } from "./chat-skills.ts";
import { terminalText } from "./chat-cells.ts";

const help = CHAT_HELP;

/** Use the host result, never infer a task envelope from arbitrary assistant JSON. */
export function renderChatAnswer(answer: string, result?: TaskResult): string {
  if (!result) return answer;
  const artifact = result.artifact;
  const body = artifact && typeof artifact === "object" && !Array.isArray(artifact)
    ? (artifact as Record<string, unknown>).answer ?? (artifact as Record<string, unknown>).source ?? artifact
    : artifact;
  return [`[${result.status}]`, typeof body === "string" ? body : JSON.stringify(body, null, 2),
    ...(result.checks.length ? [`Vérifications : ${result.checks.join(" ; ")}`] : []),
    ...(result.remaining.length ? [`À suivre : ${result.remaining.join(" ; ")}`] : [])].join("\n");
}

export interface ChatOptions {
  input: Readable;
  output: Writable;
  diagnostics: Writable;
  terminal?: boolean;
  signal: AbortSignal;
  onInterrupt: () => void;
  /** Optional per-message deadline in milliseconds. No task timer when absent. */
  requestMs?: number;
  ui?: ChatUI;
  /** Called after the previous session has fully closed. Reattach UI/log observers here. */
  createSession?: (signal: AbortSignal) => Promise<AgentSession>;
  /** Explicit resource directories; defaults to project-local .agents/skills and .codex/skills. */
  skillDirectories?: readonly string[];
}

/** Sequential terminal input; no steering while a tool/child is running. Owns cleanup. */
export async function runChat(session: AgentSession, options: ChatOptions): Promise<void> {
  const terminal = options.terminal ?? false;
  const lines = options.ui && terminal ? undefined : createInterface({ input: options.input, output: options.output, terminal, prompt: "vous> " });
  // Subscribe before any asynchronous work so piped lines and EOF are retained.
  const iterator = lines ? lines[Symbol.asyncIterator]() : options.ui!.messages();
  const endInput = () => options.ui?.endInput();
  if (!lines) {
    options.input.once("end", endInput);
    options.input.once("close", endInput);
    if (options.input.readableEnded || options.input.destroyed) endInput();
  }
  const note = (text: string) => options.ui ? options.ui.note(text) : options.output.write(`${terminalText(text)}\n`);
  const view = (title: string, text: string) => options.ui ? options.ui.showView(title, text) : note(`${title}\n${text}`);
  let inputClosed = false;
  lines?.once("close", () => { inputClosed = true; });
  const abort = () => {
    options.ui?.note("Conversation annulée · fermeture des agents et de Python…");
    lines?.close();
    options.ui?.endInput();
  };
  lines?.on("SIGINT", options.onInterrupt);
  options.signal.addEventListener("abort", abort, { once: true });
  try {
    if (options.requestMs !== undefined && (!Number.isSafeInteger(options.requestMs) || options.requestMs < 1 || options.requestMs > 2_147_483_647)) {
      throw new AgentRunError("requestMs : entier de 1 à 2147483647 millisecondes requis.");
    }
    options.signal.throwIfAborted();
    if (options.ui) { options.ui.setSession(session); options.ui.start(`${session.agent.state.model.provider}/${session.agent.state.model.id}`); }
    else options.diagnostics.write(`[chat] ${help}\n`);
    if (terminal) lines?.prompt();
    for await (const line of iterator) {
      if (options.signal.aborted) break;
      if (typeof line !== "string") {
        const { target, request } = line;
        options.ui?.beginInspection(target.key);
        try {
          const value = await inspectPythonValue(target, request, AbortSignal.any([options.signal, AbortSignal.timeout(5000)]));
          options.ui?.showVariableValue(value, target.key);
        } catch (error) {
          options.signal.throwIfAborted();
          options.ui?.showVariables(undefined, target.key, error instanceof Error ? error.message : "Inspection échouée.");
          if (target.runtime === session.runtime && !session.runtime.usable) throw new AgentRunError("Python indisponible ; conversation terminée.");
        } finally { options.ui?.endInspection(target.key); }
        continue;
      }
      const command = line.trim();
      if (["/exit", "/quit"].includes(command)) break;
      if (command === "/help") view("Aide Harness", help);
      else if (command === "/new") {
        if (!options.createSession) note("/new indisponible : aucune factory de session configurée. Le contexte actuel est conservé.");
        else {
          const previous = session;
          note("Fermeture de l'ancien contexte et du Python…");
          await previous.close();
          options.ui?.resetSession();
          session = await options.createSession(options.signal);
          options.ui?.setSession(session);
          options.signal.throwIfAborted();
          if (session === previous || session.runtime === previous.runtime || session.agent === previous.agent
            || session.agent.sessionId === previous.agent.sessionId || !session.runtime.usable) {
            throw new AgentRunError("/new : la factory n'a pas créé une session et un Python neufs.");
          }
          note(`Nouveau contexte · ${session.agent.state.model.provider}/${session.agent.state.model.id} · Python neuf (PID ${session.runtime.process.pid})`);
        }
      }
      else if (/^\/cells(?:\s|$)/.test(command)) {
        const arg = command.slice(6).trim();
        if (arg && (!/^[1-9]\d*$/.test(arg) || !Number.isSafeInteger(Number(arg)))) note("Usage : /cells ou /cells N (numéro de la liste).");
        else if (options.ui) options.ui.showCells(arg ? Number(arg) : undefined);
        else note("Cellules indisponibles : aucune TUI observatrice configurée.");
      }
      else if (/^\/vars(?:\s|$)/.test(command)) {
        const target = options.ui ? options.ui.variableTarget() : { key: "main", agent: session.agent, runtime: session.runtime };
        if (!target) { view("Variables Python", "Kernel de cet agent indisponible ; aucun instantané récupérable."); continue; }
        note("/vars · inspection locale du namespace Python au repos ; une cellule d'inspection, aucun appel modèle.");
        options.ui?.beginInspection(target.key);
        try {
          const snapshot = await inspectPython(target, AbortSignal.any([options.signal, AbortSignal.timeout(5000)]));
          if (options.ui) options.ui.showVariables(snapshot, target.key, undefined, command.slice(5).trim());
          else view("Variables Python · instantané local", ["Noms publics uniquement ; objets personnalisés non inspectés ; aucune variable d'environnement shell.",
            ...snapshot.variables.map(row => `${row.name} · ${row.type} · ${row.preview}`),
            `${snapshot.omitted} noms omis (64 lignes / 20000 caractères JSON maximum).`].join("\n"));
          const name = command.slice(5).trim();
          if (options.ui && name && snapshot.variables.some(v => v.name === name)) {
            const value = await inspectPythonValue(target, { name, path: [], offset: 0 }, AbortSignal.any([options.signal, AbortSignal.timeout(5000)]));
            options.ui.showVariableValue(value, target.key);
          }
        } catch (error) {
          options.signal.throwIfAborted();
          const message = error instanceof Error ? error.message : "Inspection Python échouée.";
          if (options.ui) options.ui.showVariables(undefined, target.key, message);
          else note(message);
          if (target.runtime === session.runtime && !session.runtime.usable) throw new AgentRunError("Python indisponible ; conversation terminée.");
        } finally { options.ui?.endInspection(target.key); }
      }
      else if (command === "/compact" || command === "/compact status") {
        if (!session.compaction) note("Compaction non configurée pour cette session ; aucune synthèse demandée.");
        else if (command === "/compact status") note(`Compaction · ${JSON.stringify(session.compaction.status())}`);
        else {
          const status = await session.compaction.handle({ type: "compaction.compact" }, options.signal);
          note(`Compaction demandée · pending : synthèse à la prochaine requête normale, dans son budget existant. Aucune synthèse publiée par cette commande.\n${JSON.stringify(status)}`);
        }
      }
      else if (command === "/skills") {
        const inventory = await discoverSkills(options.skillDirectories ?? [join(session.runtime.cwd, ".agents/skills"), join(session.runtime.cwd, ".codex/skills")]);
        view("Skills · ressources locales disponibles", ["Inventaire de SKILL.md seulement. Aucun moteur de skills ni chargement/injection d'instructions dans ce harness.",
          ...inventory.resources.map(row => `${row.name} · disponible, non chargée\n${row.description}\n${row.path}`),
          ...(!inventory.resources.length ? ["Aucune ressource trouvée."] : []), ...inventory.notes].join("\n\n"));
      }
      else if (/^\/settings(?:\s|$)/.test(command)) {
        if (options.ui) options.ui.settings(command.split(/\s+/).slice(1));
        else note("Réglages d'affichage indisponibles sans TUI.");
      }
      else if (command.startsWith("/")) { if (options.ui) options.ui.note("Commande inconnue. /help pour l'aide."); else options.diagnostics.write("[chat] Commande inconnue. /help pour l'aide.\n"); }
      else if (command) {
        options.ui?.beginTurn(line);
        const deadline = new AbortController();
        const timer = options.requestMs === undefined ? undefined : setTimeout(() => deadline.abort(), options.requestMs);
        try {
          const answer = await session.runTurn(line, AbortSignal.any([options.signal, deadline.signal]));
          options.signal.throwIfAborted();
          const rendered = renderChatAnswer(answer, session.result);
          if (options.ui) options.ui.finishTurn(rendered, session.result);
          else options.output.write(`${rendered}\n`);
        } catch (error) {
          if (deadline.signal.aborted && !options.signal.aborted) throw new AgentRunError("Délai du message dépassé ; conversation terminée.");
          throw error;
        } finally { clearTimeout(timer); }
      }
      if (terminal && !options.signal.aborted && !inputClosed) lines?.prompt();
    }
  } finally {
    options.signal.removeEventListener("abort", abort);
    options.input.off("end", endInput);
    options.input.off("close", endInput);
    lines?.off("SIGINT", options.onInterrupt);
    lines?.close();
    options.input.pause();
    try { await session.close(); }
    finally { options.ui?.close(); }
  }
}
