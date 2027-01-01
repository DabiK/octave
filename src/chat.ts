import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { AgentSession } from "./session.ts";
import type { TaskResult } from "./task-result.ts";
import { ADVISOR_OFF } from "./advisor.ts";
import { AgentRunError } from "./agent-run.ts";
import type { ChatUI } from "./chat-ui.ts";
import { renderChatAnswer } from "./chat-answer.ts";
import { CHAT_HELP, PIPED_HELP } from "./chat-commands.ts";
import { inspectPython, inspectPythonValue } from "./chat-python.ts";
import { terminalText } from "./chat-cells.ts";
import { connectProvider, disconnectProvider } from "./chat-connect.ts";
import type { ConnectAccess } from "./chat-connect.ts";
import { CHATGPT_MODEL, EFFORT_LEVELS, LOGIN_PROVIDERS, suggestedModel, saveCheckedKey } from "./models.ts";
import type { ManagedModelAccess } from "./models.ts";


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
  modelAccess?: ManagedModelAccess;
  initialChatGPT?: boolean;
  verifyAccess?: ManagedModelAccess["verifyAccess"];
  authStorageNotice?: string;
  onConfigurationChange?: (session: AgentSession) => void;
}

/** Entrées redirigées séquentielles. La TUI transmet directement les corrections du tour. */
export async function runChat(session: AgentSession, options: ChatOptions): Promise<void> {
  const terminal = options.terminal ?? false;
  const lines = options.ui && terminal ? undefined : createInterface({ input: options.input, output: options.output, terminal, prompt: "you> " });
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
  /** Raison pour laquelle Ollama ne peut pas répondre, relue avant l'envoi suivant : il a pu démarrer entre-temps. */
  let missing: string | undefined;
  const checkAccess = async (sending = false) => {
    if (!options.ui || !options.verifyAccess) return;
    options.ui.setReadyStatus("Checking access…");
    const check = await options.verifyAccess(session.agent.state.model, options.signal);
    options.ui.setReadyStatus({ verified: "Ready", unverified: "Ready (access unverified)", denied: "Access denied", missing: "Access not configured" }[check.state]);
    missing = check.state === "missing" && session.agent.state.model.provider === "ollama" ? check.note : undefined;
    // À l'envoi, la raison accompagne le message rendu.
    if (check.note && !(sending && missing)) note(check.note);
  };
  const access = options.modelAccess;
  const connect: ConnectAccess | undefined = access && { get logins() { return access.logins ?? LOGIN_PROVIDERS; },
    // Le mode ChatGPT est le seul à retirer Copilot, et il ignore les clés API : ne proposer que ses connexions.
    async providers() { const logins = access.logins ?? LOGIN_PROVIDERS; return (await access.providers(options.signal)).filter(({ id }) => logins.includes("github-copilot") || logins.includes(id)); },
    login: (provider, interaction) => access.login(provider, interaction),
    saveKey: (provider, key) => saveCheckedKey(access, provider, key, options.signal),
    forget: provider => access.forget(provider, options.signal) };
  const accessible = (current: AgentSession) => { try { access?.resolve(`${current.agent.state.model.provider}/${current.agent.state.model.id}`); return true; } catch { return false; } };
  let initialChatGPT = options.initialChatGPT;
  const suggested = (provider: string) => suggestedModel(provider,
    new Set(access!.list({ configuredOnly: true }).map(item => `${item.provider}/${item.id}`)));
  const pickModel = (selected?: string) => options.ui!.chooseModel(access!.list({ configuredOnly: true }), `${session.agent.state.model.provider}/${session.agent.state.model.id}`, undefined, selected);
  const setModel = async (selected: string | undefined) => {
    if (!selected) return;
    session.configure({ model: selected }); initialChatGPT = false; options.onConfigurationChange?.(session); options.ui?.setSession(session);
    const policy = session.thinking;
    note(`Model: ${session.agent.state.model.provider}/${session.agent.state.model.id} · effort ${policy.effectiveThinkingLevel}${policy.thinkingLimitation ? `\n${policy.thinkingLimitation}` : ""}`);
    await checkAccess();
  };
  const setEffort = (effort: string) => {
    session.configure({ effort }); options.onConfigurationChange?.(session); options.ui?.setSession(session);
    const p = session.thinking;
    note(`Requested effort: ${p.requestedThinkingLevel} · effective: ${p.effectiveThinkingLevel}${p.thinkingLimitation ? `\n${p.thinkingLimitation}` : ""}`);
  };
  let inputClosed = false;
  lines?.once("close", () => { inputClosed = true; });
  const abort = () => {
    options.ui?.note("Chat cancelled · closing agents and Python…");
    lines?.close();
    options.ui?.endInput();
  };
  lines?.on("SIGINT", options.onInterrupt);
  options.signal.addEventListener("abort", abort, { once: true });
  try {
    if (options.requestMs !== undefined && (!Number.isSafeInteger(options.requestMs) || options.requestMs < 1 || options.requestMs > 2_147_483_647)) {
      throw new AgentRunError("requestMs must be an integer from 1 to 2147483647 milliseconds.");
    }
    options.signal.throwIfAborted();
    if (options.ui) {
      options.ui.setSession(session);
      const accessCheck = checkAccess();
      options.ui.start(`${session.agent.state.model.provider}/${session.agent.state.model.id}`);
      await accessCheck;
    }
    else options.diagnostics.write(`[chat] ${PIPED_HELP}\n`);
    if (options.authStorageNotice) note(options.authStorageNotice);
    if (terminal) lines?.prompt();
    for await (const line of iterator) {
      if (options.signal.aborted) break;
      if (typeof line !== "string") {
        await session.waitForResumeSave();
        const { target, request } = line;
        options.ui?.beginInspection(target.key);
        try {
          const value = await inspectPythonValue(target, request, options.signal);
          options.ui?.showVariableValue(value, target.key);
        } catch (error) {
          options.signal.throwIfAborted();
          options.ui?.showVariables(undefined, target.key, error instanceof Error ? error.message : "Inspection failed.");
          if (target.runtime === session.runtime && !session.runtime.usable) throw new AgentRunError("Python unavailable. Chat ended.");
        } finally { options.ui?.endInspection(target.key); }
        continue;
      }
      const command = line.trim();
      if (["/exit", "/quit"].includes(command)) break;
      if (/^\/steer(?:\s|$)/.test(command)) note("Piped requests run sequentially. Use the TUI or engine protocol to steer a turn.");
      else if (command === "/help") view("Octave help", terminal ? CHAT_HELP : PIPED_HELP);
      else if (/^\/(login|logout|model|effort|advisor)(?:\s|$)/.test(command)) {
        const [name, ...args] = command.split(/\s+/);
        const arg = args.join(" ");
        try {
          if (["/model", "/effort", "/advisor"].includes(name!)) await session.waitForResumeSave();
          if ((name === "/login" || name === "/logout") && options.authStorageNotice) throw new AgentRunError(options.authStorageNotice);
          if (name === "/login" || name === "/logout") {
            if (!connect) throw new AgentRunError("Login is not configured for this chat.");
            const current = () => session.agent.state.model;
            if (name === "/login") {
              if (!terminal || !options.ui) throw new AgentRunError("/login requires the interactive TUI. Run npm run chat in a terminal.");
              const initial = initialChatGPT && !session.agent.state.messages.length && !accessible(session);
              const provider = await connectProvider(options.ui, connect, arg, options.signal);
              if (provider === "openai" && initial) {
                initialChatGPT = false;
                if (await access?.initialChatGPT?.(options.signal)) await setModel(CHATGPT_MODEL);
                else await checkAccess();
              } else if (provider === current().provider) await checkAccess();
              // Le modèle courant n'a toujours pas d'accès : le choix suivant est celui d'un modèle, sans commande à deviner.
              else if (provider && !accessible(session)) await setModel(await pickModel(suggested(provider)));
            } else if (terminal && options.ui) {
              if (await disconnectProvider(options.ui, connect, arg) === current().provider) await checkAccess();
            } else {
              const provider = arg || "openai";
              await options.modelAccess!.logout(provider, options.signal);
              note(`Disconnected (${provider}).`);
              if (provider === current().provider) await checkAccess();
            }
          } else if (name === "/model") {
            if (!options.modelAccess) throw new AgentRunError("Model catalog unavailable for this chat.");
            if (arg) await setModel(arg);
            else if (terminal && options.ui && options.modelAccess.list({ configuredOnly: true }).length) await setModel(await pickModel());
            else {
              const models = options.modelAccess.list({ configuredOnly: true });
              view("Connected models", [`Current: ${session.agent.state.model.provider}/${session.agent.state.model.id}`,
                ...models.map(model => `${model.provider}/${model.id} · ${model.name}`),
                models.length ? "Select with /model provider/model." : "No provider connected. Use /login to connect one."].join("\n"));
            }
          } else if (name === "/advisor") {
            let selected = arg;
            if (!selected) {
              const models = options.modelAccess?.list({ configuredOnly: true }) ?? [];
              if (terminal && options.ui && models.length) selected = await options.ui.chooseModel(models, session.advisor, "No advisor") ?? "";
              else view("Advisor", [`Current: ${session.advisor}`, ...models.map(model => `${model.provider}/${model.id} · ${model.name}`),
                "Select with /advisor provider/model or turn it off with /advisor off."].join("\n"));
            }
            if (selected) {
              session.configure({ advisor: selected }); options.onConfigurationChange?.(session);
              note(session.advisor === ADVISOR_OFF ? "Advisor off. Workers inherit this setting." : `Advisor: ${session.advisor}. Workers inherit it.`);
            }
          } else if (!arg && terminal && options.ui) {
            const { supportedThinkingLevels, effectiveThinkingLevel } = session.thinking;
            const effort = await options.ui.choose({ title: "Choose the reasoning effort", current: effectiveThinkingLevel, items: supportedThinkingLevels.map(value => ({ value })) });
            if (effort) setEffort(effort);
          } else if (!arg) {
            const p = session.thinking;
            view("Reasoning effort", `Requested: ${p.requestedThinkingLevel} · effective: ${p.effectiveThinkingLevel}\nModel levels: ${p.supportedThinkingLevels.join(", ")}\nSelect with /effort ${EFFORT_LEVELS.join("|")}\nNew workers inherit this setting. Pi adapts it to their model. You can set another level with thinking= at spawn.`);
          } else {
            setEffort(arg);
          }
        } catch (error) {
          options.signal.throwIfAborted();
          note(error instanceof AgentRunError ? error.message : "Could not apply the setting. Current configuration retained.");
        }
      }
      else if (command === "/new") {
        if (!options.createSession) note("/new unavailable. No session factory configured. Current context retained.");
        else {
          const previous = session;
          note("Closing the previous context and Python session…");
          await previous.close();
          options.ui?.resetSession();
          session = await options.createSession(options.signal);
          options.ui?.setSession(session);
          options.signal.throwIfAborted();
          if (session === previous || session.runtime === previous.runtime || session.agent === previous.agent
            || session.agent.sessionId === previous.agent.sessionId || !session.runtime.usable) {
            throw new AgentRunError("/new failed. The factory did not create a fresh session and Python process.");
          }
          note(`New context · ${session.agent.state.model.provider}/${session.agent.state.model.id} · fresh Python (PID ${session.runtime.process.pid})`);
          await checkAccess();
        }
      }
      else if (/^\/cells(?:\s|$)/.test(command)) {
        const arg = command.slice(6).trim();
        if (arg && (!/^[1-9]\d*$/.test(arg) || !Number.isSafeInteger(Number(arg)))) note("Usage: /cells or /cells N (number from the list).");
        else if (options.ui) options.ui.showCells(arg ? Number(arg) : undefined);
        else note("Cells unavailable. No TUI observer configured.");
      }
      else if (/^\/vars(?:\s|$)/.test(command)) {
        await session.waitForResumeSave();
        const target = options.ui ? options.ui.variableTarget() : { key: "main", agent: session.agent, runtime: session.runtime };
        if (!target) { view("Python variables", "This agent’s kernel is unavailable. No snapshot can be retrieved."); continue; }
        note("/vars · local inspection of the idle Python namespace using one inspection cell and no model call.");
        options.ui?.beginInspection(target.key);
        try {
          const snapshot = await inspectPython(target, options.signal);
          if (options.ui) options.ui.showVariables(snapshot, target.key, undefined, command.slice(5).trim());
          else view("Python variables · local snapshot", ["Public names only. Custom objects and shell environment variables are excluded.",
            ...snapshot.variables.map(row => `${row.name} · ${row.type} · ${row.preview}`),
            `${snapshot.omitted} names omitted (limit of 64 rows / 20,000 JSON characters).`].join("\n"));
          const name = command.slice(5).trim();
          if (options.ui && name && snapshot.variables.some(v => v.name === name)) {
            const value = await inspectPythonValue(target, { name, path: [], offset: 0 }, options.signal);
            options.ui.showVariableValue(value, target.key);
          }
        } catch (error) {
          options.signal.throwIfAborted();
          const message = error instanceof Error ? error.message : "Python inspection failed.";
          if (options.ui) options.ui.showVariables(undefined, target.key, message);
          else note(message);
          if (target.runtime === session.runtime && !session.runtime.usable) throw new AgentRunError("Python unavailable. Chat ended.");
        } finally { options.ui?.endInspection(target.key); }
      }
      else if (/^\/compact(?:\s|$)/.test(command)) {
        if (!session.compaction) note("Compaction disabled for this session.");
        else if (/^\/compact\s+status$/.test(command)) {
          const state = session.compaction.status();
          const label = { idle: "idle", pending: "pending", published: "published", refused: "refused" }[state.status];
          const source = state.source === "usage" ? "provider usage + estimated additions" : "estimate";
          note(`Compaction · ${label} · ${state.percent}% · ${state.tokens} / ${state.window} tokens (${source})${state.reason ? " · " + state.reason : ""}`);
          const last = session.compaction.lastSummaryUsage;
          if (last) {
            const output = last.observed === null ? "unknown output" : `${last.observed} tokens observed`;
            const excess = last.observed !== null && last.observed > last.requested ? " · exceeded requested length" : "";
            note(`Last summary · ${last.durationMs} ms · ${last.requested} tokens requested · ${output}${excess}`);
          }
        }
        else {
          try {
            session.compaction.request("user", command.slice("/compact".length).trim() || undefined);
            note("Compaction requested for the next request.");
          } catch (error) { note((error as Error).message); }
        }
      }
      else if (command === "/skills") {
        const { skills } = session.resources;
        view("Session skills", skills.length
          ? skills.map(skill => `${skill.name}
${skill.description}
${skill.path}`).join("\n\n")
          : "No resources found.");
      }
      else if (/^\/settings(?:\s|$)/.test(command)) {
        if (options.ui && terminal) options.ui.settings(command.split(/\s+/).slice(1));
        else note("Display settings require the TUI.");
      }
      else if (command.startsWith("/")) { if (options.ui) options.ui.note("Unknown command. Use /help for help."); else options.diagnostics.write("[chat] Unknown command. Use /help for help.\n"); }
      else if (command) {
        if (options.modelAccess) {
          try { options.modelAccess.resolve(`${session.agent.state.model.provider}/${session.agent.state.model.id}`); }
          catch (error) {
            const reason = error instanceof AgentRunError ? error.message : "Connection unavailable. Use /login and then /model to choose a model.";
            if (options.ui) options.ui.refused(line, reason); else note(reason);
            continue;
          }
          if (missing) await checkAccess(true);
          if (missing) { options.ui?.refused(line, missing); continue; }
        }
        options.ui?.beginTurn(line, () => session.interrupt());
        const deadline = new AbortController();
        const timer = options.requestMs === undefined ? undefined : setTimeout(() => deadline.abort(), options.requestMs);
        try {
          const answer = await session.runTurn(line, AbortSignal.any([options.signal, deadline.signal]));
          options.signal.throwIfAborted();
          const rendered = renderChatAnswer(answer, session.result);
          if (options.ui) options.ui.finishTurn(rendered, session.result);
          else options.output.write(`${rendered}\n`);
        } catch (error) {
          if (deadline.signal.aborted && !options.signal.aborted) throw new AgentRunError("Message timed out. Chat ended.");
          if (options.signal.aborted || session.closed) throw error;
          const message = error instanceof AgentRunError ? error.message : "Request failed.";
          if (options.ui) options.ui.failTurn(message);
          else note(message);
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
