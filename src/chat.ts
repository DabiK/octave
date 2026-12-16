import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { AgentSession } from "./session.ts";
import type { TaskResult } from "./task-result.ts";
import { AgentRunError } from "./agent-run.ts";
import type { ChatUI } from "./chat-ui.ts";
import { CHAT_HELP } from "./chat-commands.ts";
import { inspectPython, inspectPythonValue } from "./chat-python.ts";
import { terminalText } from "./chat-cells.ts";
import { EFFORT_LEVELS } from "./models.ts";
import type { ManagedModelAccess } from "./models.ts";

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
  modelAccess?: ManagedModelAccess;
  verifyAccess?: ManagedModelAccess["verifyAccess"];
  authStorageNotice?: string;
  onConfigurationChange?: (session: AgentSession) => void;
}

/** Entrées redirigées séquentielles. La TUI transmet directement les corrections du tour. */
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
  const checkAccess = async () => {
    if (!options.ui || !options.verifyAccess) return;
    options.ui.setReadyStatus("Vérification de l’accès…");
    const check = await options.verifyAccess(session.agent.state.model, options.signal);
    options.ui.setReadyStatus({ verified: "Prêt", unverified: "Prêt (accès non vérifié)", denied: "Accès refusé", missing: "Accès non configuré" }[check.state]);
    if (check.note) note(check.note);
  };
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
    if (options.ui) {
      options.ui.setSession(session);
      const accessCheck = checkAccess();
      options.ui.start(`${session.agent.state.model.provider}/${session.agent.state.model.id}`);
      await accessCheck;
    }
    else options.diagnostics.write(`[chat] ${help}\n`);
    if (options.authStorageNotice) note(options.authStorageNotice);
    if (terminal) lines?.prompt();
    for await (const line of iterator) {
      if (options.signal.aborted) break;
      if (typeof line !== "string") {
        await session.waitForResumeSave();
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
      if (/^\/steer(?:\s|$)/.test(command)) note("En entrée redirigée les demandes sont séquentielles. Utilisez la TUI ou le protocole moteur pour réorienter un tour.");
      else if (command === "/help") view("Aide Octave", help);
      else if (/^\/(login|logout|model|effort)(?:\s|$)/.test(command)) {
        const [name, ...args] = command.split(/\s+/);
        const arg = args.join(" ");
        try {
          if (name === "/model" || name === "/effort") await session.waitForResumeSave();
          if ((name === "/login" || name === "/logout") && options.authStorageNotice) throw new AgentRunError(options.authStorageNotice);
          if (name === "/login") {
            if (!options.modelAccess) throw new AgentRunError("Connexion non configurée pour ce chat.");
            if (!terminal || !options.ui) throw new AgentRunError("/login nécessite la TUI interactive : lancez npm run chat dans un terminal.");
            const provider = arg || "openai";
            if (!["openai", "openai-codex"].includes(provider)) throw new AgentRunError("Usage : /login [openai|openai-codex]");
            const login = new AbortController();
            const signal = AbortSignal.any([options.signal, login.signal]);
            const ui = options.ui;
            let connected = false;
            ui.beginLogin(() => login.abort());
            try {
              await options.modelAccess.login(provider, { signal,
                prompt: prompt => ui.promptLogin(prompt, signal),
                notify(event) {
                  if (event.type === "auth_url") ui.showLoginUrl(event.url);
                  else if (event.type === "device_code") {
                    ui.showLoginUrl(event.verificationUri);
                    ui.note(`Code appareil : ${event.userCode}`);
                  }
                  else ui.note([event.message, ...(event.type === "info" ? (event.links ?? []).map(link => `${link.label ?? "Lien"} : ${link.url}`) : [])].join("\n"));
                },
              });
              signal.throwIfAborted();
              connected = true;
              note(`ChatGPT connecté (${provider}). /model pour choisir un modèle. L'usage consomme les limites de votre abonnement.`);
            } catch (error) {
              options.signal.throwIfAborted();
              note(login.signal.aborted ? "Connexion annulée." : error instanceof AgentRunError ? error.message
                : "Connexion échouée. Vérifiez le réseau, l'autorisation ChatGPT et la disponibilité du port 1455, puis relancez /login.");
            } finally { ui.endLogin(); }
            if (connected && session.agent.state.model.provider === provider) await checkAccess();
          } else if (name === "/logout") {
            if (!options.modelAccess) throw new AgentRunError("Connexion non configurée pour ce chat.");
            const provider = arg || "openai";
            await options.modelAccess.logout(provider, options.signal);
            note(`Connexion retirée (${provider}).`);
            if (session.agent.state.model.provider === provider) await checkAccess();
          } else if (name === "/model") {
            if (!options.modelAccess) throw new AgentRunError("Catalogue des modèles indisponible pour ce chat.");
            let selected = arg;
            if (!selected) {
              const models = options.modelAccess.list({ configuredOnly: true });
              const current = `${session.agent.state.model.provider}/${session.agent.state.model.id}`;
              if (terminal && options.ui && models.length) selected = await options.ui.chooseModel(models, current) ?? "";
              else view("Modèles connectés", [`Actuel : ${current}`,
                ...models.map(model => `${model.provider}/${model.id} · ${model.name}`),
                models.length ? "Choisir : /model provider/modèle." : "Aucun fournisseur connecté. /login openai pour connecter ChatGPT."].join("\n"));
            }
            if (selected) {
              session.configure({ model: selected }); options.onConfigurationChange?.(session); options.ui?.setSession(session);
              const policy = session.thinking;
              note(`Modèle : ${session.agent.state.model.provider}/${session.agent.state.model.id} · effort ${policy.effectiveThinkingLevel}${policy.thinkingLimitation ? `\n${policy.thinkingLimitation}` : ""}`);
              await checkAccess();
            }
          } else if (!arg) {
            const p = session.thinking;
            view("Effort de raisonnement", `Demandé : ${p.requestedThinkingLevel} · effectif : ${p.effectiveThinkingLevel}\nNiveaux du modèle : ${p.supportedThinkingLevels.join(", ")}\nChoisir : /effort ${EFFORT_LEVELS.join("|")}\nLes prochains workers héritent du réglage et Pi l'adapte à leur modèle. Au spawn, vous pouvez demander explicitement thinking='max'.`);
          } else {
            session.configure({ effort: arg }); options.onConfigurationChange?.(session); options.ui?.setSession(session);
            const p = session.thinking;
            note(`Effort demandé : ${p.requestedThinkingLevel} · effectif : ${p.effectiveThinkingLevel}${p.thinkingLimitation ? `\n${p.thinkingLimitation}` : ""}`);
          }
        } catch (error) {
          options.signal.throwIfAborted();
          note(error instanceof AgentRunError ? error.message : "Réglage impossible ; configuration actuelle conservée.");
        }
      }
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
          await checkAccess();
        }
      }
      else if (/^\/cells(?:\s|$)/.test(command)) {
        const arg = command.slice(6).trim();
        if (arg && (!/^[1-9]\d*$/.test(arg) || !Number.isSafeInteger(Number(arg)))) note("Usage : /cells ou /cells N (numéro de la liste).");
        else if (options.ui) options.ui.showCells(arg ? Number(arg) : undefined);
        else note("Cellules indisponibles : aucune TUI observatrice configurée.");
      }
      else if (/^\/vars(?:\s|$)/.test(command)) {
        await session.waitForResumeSave();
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
      else if (/^\/compact(?:\s|$)/.test(command)) {
        if (!session.compaction) note("Compaction désactivée pour cette session.");
        else if (/^\/compact\s+status$/.test(command)) {
          const state = session.compaction.status();
          const label = { idle: "au repos", pending: "en attente", published: "publiée", refused: "refusée" }[state.status];
          const source = state.source === "usage" ? "usage fournisseur + ajouts estimés" : "estimation";
          note(`Compaction · ${label} · ${state.percent} % · ${state.tokens} / ${state.window} jetons (${source})${state.reason ? " · " + state.reason : ""}`);
          const last = session.compaction.lastSummaryUsage;
          if (last) {
            const output = last.observed === null ? "sortie inconnue" : `${last.observed} jetons observés${last.partial ? " (partiel)" : ""}`;
            const excess = last.observed !== null && last.observed > last.requested ? " · dépassement de la demande" : "";
            note(`Dernière synthèse · ${last.durationMs} ms · ${last.requested} jetons demandés · ${output}${excess}`);
          }
        }
        else {
          try {
            session.compaction.request("user", command.slice("/compact".length).trim() || undefined);
            note("Compaction demandée pour la prochaine requête.");
          } catch (error) { note((error as Error).message); }
        }
      }
      else if (command === "/skills") {
        const { skills } = session.resources;
        view("Skills du catalogue de la session", skills.length
          ? skills.map(skill => `${skill.name}
${skill.description}
${skill.path}`).join("\n\n")
          : "Aucune ressource trouvée.");
      }
      else if (/^\/settings(?:\s|$)/.test(command)) {
        if (options.ui) options.ui.settings(command.split(/\s+/).slice(1));
        else note("Réglages d'affichage indisponibles sans TUI.");
      }
      else if (command.startsWith("/")) { if (options.ui) options.ui.note("Commande inconnue. /help pour l'aide."); else options.diagnostics.write("[chat] Commande inconnue. /help pour l'aide.\n"); }
      else if (command) {
        if (options.modelAccess) {
          try { options.modelAccess.resolve(`${session.agent.state.model.provider}/${session.agent.state.model.id}`); }
          catch (error) { note(error instanceof AgentRunError ? error.message : "Connexion indisponible. /login puis /model pour choisir un modèle."); continue; }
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
          if (deadline.signal.aborted && !options.signal.aborted) throw new AgentRunError("Délai du message dépassé ; conversation terminée.");
          if (options.signal.aborted || session.closed) throw error;
          const message = error instanceof AgentRunError ? error.message : "Échec de la requête.";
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
