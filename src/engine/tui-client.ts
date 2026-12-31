import { randomUUID } from "node:crypto";
import type { Terminal } from "@earendil-works/pi-tui";
import type { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseAnswer } from "../user-channel.ts";
import { renderChatAnswer } from "../chat-answer.ts";
import { CHAT_COMMANDS, SESSION_COMMANDS, chatHelp } from "../chat-commands.ts";
import { browseBots } from "../chat-bots.ts";
import { browseSessions, folderFrom } from "../chat-sessions.ts";
import { ChatTheme } from "../chat-theme.ts";
import { ChatUsage } from "../chat-usage.ts";
import { ChatUI } from "../chat-ui.ts";
import type { ChatAgent, ChatAgentEvent } from "../chat-ui.ts";
import type { PythonValueRequest } from "../chat-python.ts";
import type { SessionEvent } from "../session-log.ts";
import { openEngineConnection } from "./connection.ts";
import type { EngineSocketFactory } from "./connection.ts";
import type { EngineInfo } from "./discovery.ts";
import type { AttachedSession, Sessions } from "./sessions.ts";
import type { EngineActivity, EngineControlCommand, EngineMessage } from "./protocol.ts";
import type { EngineSettings } from "./control.ts";
import { AgentRunError } from "../agent-run.ts";
import { ADVISOR_OFF } from "../advisor.ts";
import { connectProvider, disconnectProvider } from "../chat-connect.ts";
import type { ConnectAccess } from "../chat-connect.ts";
import type { ChatSource } from "../chat-source.ts";
import { CONNECTORS } from "../connectors/index.ts";
import { CHANNEL_SOURCE } from "../event-inbox.ts";
import { LOGIN_PROVIDERS, PROVIDERS } from "../models.ts";
import { terminalText as clean } from "../chat-cells.ts";

/** Ce que seul le processus du moteur peut faire, avec la marche à suivre. */
const engineOnly: Record<string, string> = {
  "/new": "This screen follows a single engine. Run octave to start, open and manage sessions.",
  "/skills": "The skill list is shown in a local chat only. Ask the agent which skills it can load.",
};
const commands = CHAT_COMMANDS.filter(({ name }) => !(`/${name}` in engineOnly)).map(command =>
  command.name === "exit" ? { ...command, description: "Leave the TUI. The session keeps running" } : command);
const help = chatHelp(commands, `Leaving keeps the session running. Come back with octave --attach, from the same folder.\n${engineOnly["/new"]}`);
const [first, ...others] = commands, sharedCommands = [first!, ...SESSION_COMMANDS, ...others];
const sharedHelp = chatHelp(sharedCommands, "Leaving keeps the session running, and the Octave app shows it too. The terminal then shows the command that brings you back.");

/** Une commande sans son identifiant, que `request` attribue. */
type Request = EngineControlCommand extends infer C ? C extends { id: string } ? Omit<C, "id"> : never : never;
type Frame<T extends EngineMessage["type"]> = Extract<EngineMessage, { type: T }>;
type AuthFrame = Frame<"auth">;

type AgentListener = (event: ChatAgentEvent) => void;
interface SignalSource {
  on(signal: NodeJS.Signals, listener: () => void): void;
  off(signal: NodeJS.Signals, listener: () => void): void;
}

function fakeAgent(model: string) {
  const slash = model.indexOf("/");
  const state = { model: slash < 0 ? { provider: "", id: model } : { provider: model.slice(0, slash), id: model.slice(slash + 1) } };
  let listener: AgentListener | undefined;
  const agent: ChatAgent = { state, subscribe(next) { listener = next; return () => { if (listener === next) listener = undefined; }; } };
  return { agent, emit(event: ChatAgentEvent) { listener?.(event); } };
}

function journalText(value: unknown, forceExcerpt = false): string | undefined {
  const excerpt = value as { text?: unknown; truncated?: unknown } | undefined;
  if (typeof excerpt?.text !== "string") return;
  return forceExcerpt || excerpt.truncated === true ? `${excerpt.text}\n[Log excerpt]` : excerpt.text;
}

interface TuiOptions {
  input?: Readable; output?: Writable; terminalAdapter?: Terminal; createSocket?: EngineSocketFactory;
  signals?: SignalSource;
  /** Dossier et nom de la première session ; le dossier de ce processus par défaut. */ folder?: string; name?: string;
  /** Sessions du service d'arrière-plan. Sans elles, l'écran suit un seul moteur. */ sessions?: Sessions;
}
/** Ce que la personne laisse dans une session, ou chez un bot, en passant à une autre, et retrouve en y revenant. */
interface Kept {
  title?: string; draft: string; workers: Map<string, string>; unsent: string[];
  unconfirmed?: { id: string; text: string }; unanswered: { question: string; text: string }[]; steers: string[];
  /** Ce qui a échoué ou n'est pas arrivé en y venant. */ missed: string[];
}

/** Suit un moteur, puis chaque session que la personne ouvre depuis cet écran, jusqu'à ce qu'elle parte. */
export async function runEngineTui(info: EngineInfo, options: TuiOptions = {}): Promise<number> {
  const theme = new ChatTheme(), kept = new Map<string, Kept>();
  let shown: AttachedSession = { engine: info, folder: options.folder ?? process.cwd(), ...(options.name ? { name: options.name } : {}) };
  try {
    for (;;) {
      const next = await followEngine(shown, options, theme, kept);
      if (typeof next === "number") {
        // Un message commencé ailleurs ne vit que dans cet écran : le terminal le rend au lieu de le perdre sans un mot.
        for (const { title, draft, workers, unsent, unconfirmed, unanswered, steers } of kept.values()) {
          const say = (state: string, text: string) => { if (text.trim()) (options.terminalAdapter ?? process.stdout)
            .write(`${clean(`${state} in ${title ? `"${title}"` : "a new session"}:\n${text}`).replace(/\r?\n/g, "\r\n")}\r\n`); };
          // Parti sans accusé, un message a pu arriver : le dire évite de l'envoyer deux fois.
          for (const { text } of [...unanswered, ...(unconfirmed ? [unconfirmed] : [])]) say("Not confirmed", text);
          for (const text of steers) say("Not confirmed", text);
          if (draft !== unconfirmed?.text && !steers.includes(draft)) say("Not sent", draft);
          for (const text of [...unsent, ...workers.values()]) say("Not sent", text);
        }
        return next;
      }
      shown = next;
    }
  } finally { options.sessions?.listen(undefined); }
}

async function followEngine({ engine: info, folder, name, bot }: AttachedSession, options: TuiOptions, theme: ChatTheme, kept: Map<string, Kept>): Promise<number | AttachedSession> {
  const { sessions } = options;
  const input = options.input ?? process.stdin;
  const signals = options.signals ?? process;
  const agents = new Map<string, ReturnType<typeof fakeAgent>>();
  const models = new Map<string, string>();
  const shown = new Set<string>();
  let turn: { id: string | null; startedAt?: number; begun?: boolean; assistant?: string; failure?: string } | undefined;
  let activity: EngineActivity = "idle", initialActivity: EngineActivity = "idle";
  // Tenue au premier raccordement, ou si l'écran se ferme avant : un message tapé plus tôt l'attend au lieu d'être refusé.
  let attached!: () => void;
  const attachment = new Promise<void>(resolve => { attached = resolve; });
  let joined = false, live = false, rejoining = false, finished = false, exitCode = 0, nextId = 0, closed = false;
  /** Consignes envoyées dont le moteur n'a pas encore accusé réception. */
  const steers = new Map<string, string>();
  /** Réponses parties sans accusé, puis celles qu'une coupure a laissées sans suite. */
  const answers = new Map<string, { question: string; text: string }>();
  /** Questions redonnées par le moteur depuis la dernière attache. */
  let reopened = new Set<string>();
  let connection: ReturnType<typeof openEngineConnection> | undefined;
  /** Bot dont l'écran montre la conversation. Il change de session en redémarrant : ce qu'on y laisse est rangé à son nom. */
  let shownBot = bot;
  const earlier = kept.get(bot ?? info.sessionId);
  kept.delete(bot ?? info.sessionId);
  let unconfirmed = earlier?.unconfirmed, unanswered = earlier?.unanswered ?? [];
  // Un panneau peut masquer l'avis de refus pendant qu'un autre texte occupe déjà l'éditeur.
  const unsent = earlier?.unsent ?? [];
  function notSent(text: string, reason: string): void {
    if (!ui.refused(text, reason)) unsent.push(text);
  }
  const uncertainSteers = new Set(earlier?.steers), workers = earlier?.workers ?? new Map<string, string>();
  const pendingSteers = () => [...uncertainSteers, ...steers.values()];
  // Une coupure garde la clé pour un nouvel essai, mais libère la saisie. Avant cela, on attend le reçu du moteur.
  let sending = false;
  /** La session choisie pour prendre la place de celle-ci, si celle-ci a déjà reçu un message, et celle qu'elle reprend. */
  let next: AttachedSession | undefined, opening = false, spoken = false, receipt = false, resumedFrom: string | undefined;
  /** Nom du bot affiché, supprimé depuis cet écran : sa conversation ne se reprend plus. */
  let deleted: string | undefined;
  /** Commandes en cours, avec les fenêtres qu'elles ouvrent. */
  let menus: Promise<unknown> = Promise.resolve();
  /** Ce qui a échoué ou n'est pas arrivé à la fermeture du moteur : l'écran qui suit le bot le redit. */
  const missed: string[] = [];
  const widgets = new Set<string>();
  /** Commandes envoyées dont l'accusé n'est pas revenu. La trame qui répond porte le même identifiant et arrive avant lui. */
  const requests = new Map<string, { frame?: EngineMessage; resolve(frame?: EngineMessage): void; reject(error: Error): void }>();
  let nextRequest = 0;
  let settings: EngineSettings | undefined;
  const stop = new AbortController();
  /** Connexion ouverte par cette TUI, et ce que le moteur a montré de la connexion en cours, la nôtre ou celle d'un autre client. */
  let login: { provider: string; receive(frame: AuthFrame): void; lost(): void } | undefined;
  let shownLogin: { provider: string; frames: Map<string, AuthFrame> } | undefined;
  /** Connexion annulée que le moteur n'a pas fini de fermer : la suivante attend, au lieu de rejoindre celle qui s'arrête. */
  let ending: { provider: string; done: Promise<void>; finish(): void } | undefined;

  // Le journal couvre aussi le rattrapage après coupure. Les messages Pi en
  // direct servent uniquement à afficher le texte, jamais à recompter un appel.
  const journalUsage = new ChatUsage();
  const source: ChatSource = {
    async context() {
      const [{ context }, limits] = await Promise.all([read("context", { type: "context" }),
        // Une limite illisible, ou un moteur plus ancien, ne cache pas le contexte.
        read("provider_usage", { type: "provider_usage" }).catch(() => undefined)]);
      return { context, ...(limits ? { usage: limits.usage } : {}) };
    },
    async lots() {
      const [{ coordination }, planned] = await Promise.all([read("coordination", { type: "coordination" }), read("schedules", { type: "schedules" }).catch(() => undefined)]);
      return { coordination, ...(planned ? { events: planned } : {}) };
    },
    async branches() { return (await read("branches", { type: "branches" })).branches; },
    async diff(agentId) { const { patch, truncated } = await read("branch_diff", { type: "branch_diff", agentId }); return { patch, truncated }; },
    async settle(agentId, action) { await request({ type: "branch_settle", agentId, action }); },
  };
  const ui = new ChatUI({ journalUsage, source, output: options.output ?? process.stdout, terminal: true, terminalAdapter: options.terminalAdapter, theme, place: folder,
    ...(sessions ? { welcome: "Type / for commands, /sessions to open another session" } : {}),
    commands: sessions ? sharedCommands : commands, models: () => settings ? connectedModels() : [], logins: [...LOGIN_PROVIDERS, ...PROVIDERS.map(({ id }) => id).filter(id => !LOGIN_PROVIDERS.includes(id))],
    inspectVariable: (agentId, key, request) => run(readVariable(agentId, key, request)), onInterrupt: finish, onDetach: endInput, interruptPendingTurn() {
      if (activity !== "turn") return false;
      interrupt();
      return true;
    }, onCommand(command) {
      if (command === "/exit" || command === "/quit") finish(0);
      else if (/^\/answer(?:\s|$)/.test(command)) {
        const answer = parseAnswer(command), id = "answer-" + ++nextId;
        answers.set(id, answer);
        if (!live || !connection?.send({ type: "answer", id, ...answer })) { answers.delete(id); throw new Error("Engine connection unavailable."); }
      }
      else if (/^\/steer(?:\s|$)/.test(command)) {
        const id = "steer-" + ++nextId, text = command.slice(6).trim();
        if (sending && unconfirmed?.text.trim() === text) throw new AgentRunError("Waiting for confirmation. This message was already sent.");
        steers.set(id, text);
        // Rendu après une coupure puis renvoyé comme consigne, le message est parti : il ne doit pas revenir une seconde fois.
        if (unconfirmed?.text.trim() === text) unconfirmed = undefined;
        if (!live || !connection?.send({ type: "steer", id, text })) { steers.delete(id); throw new Error("Engine connection unavailable."); }
      }
      else if (command === "/help") ui.showView("Octave help", sessions ? sharedHelp : help);
      else {
        const name = command.split(/\s+/, 1)[0]!, handler = handlers[name];
        if (handler) run(handler(command.slice(name.length).trim()));
        else if (name in engineOnly) ui.note(engineOnly[name]!);
        else return false;
      }
      return true;
    } });

  function run(work: Promise<unknown>): void {
    menus = Promise.allSettled([menus, work]);
    void work.catch(error => {
      const reason = error instanceof Error ? error.message : "Command failed.";
      // Demandé à un moteur qui n'est plus là : sans ce rappel, une clé collée passerait pour gardée.
      if (closed) missed.push(reason);
      if (!finished) ui.note(reason, "failed");
    });
  }
  /** Envoie une commande et rend la trame qui y répond. Un refus du moteur devient une erreur portant sa raison. */
  function request(command: Request): Promise<EngineMessage | undefined> {
    const id = `tui-${++nextRequest}`;
    return new Promise((resolve, reject) => {
      requests.set(id, { resolve, reject });
      if (live && connection?.send({ ...command, id } as EngineControlCommand)) return;
      requests.delete(id); reject(new AgentRunError("Engine connection unavailable."));
    });
  }
  const read = async <T extends EngineMessage["type"]>(type: T, command: Request): Promise<Frame<T>> => {
    const frame = await request(command);
    if (frame?.type !== type) throw new AgentRunError("The engine did not send the expected data.");
    return frame as Frame<T>;
  };
  async function currentSettings(): Promise<EngineSettings> {
    // Les réglages arrivent à toutes les pages, sans identifiant : l'accusé garantit qu'ils sont là.
    if (!settings) await request({ type: "settings" });
    if (!settings) throw new AgentRunError("Settings are unavailable on this engine.");
    return settings;
  }
  /** Modèles utilisables, favoris puis suggérés d'abord : la liste complète en compte des centaines. */
  function connectedModels() {
    const favorites = new Set(settings?.favoriteModels), rank = (id: string, suggested?: true) => favorites.has(id) ? 0 : suggested ? 1 : 2;
    return (settings?.models ?? []).filter(model => model.connected)
      .map(({ id, name, provider, suggested }) => ({ rank: rank(id, suggested), provider, id: id.slice(provider.length + 1),
        name: favorites.has(id) ? `Favorite · ${name}` : suggested ? `Suggested · ${name}` : name }))
      .sort((a, b) => a.rank - b.rank);
  }
  async function configure(change: { model?: string; effort?: string; advisor?: string }): Promise<void> {
    await request({ type: "configure", ...change });
    const now = await currentSettings();
    ui.note("advisor" in change ? now.advisor === ADVISOR_OFF ? "Advisor off. Workers inherit this setting." : `Advisor: ${now.advisor}. Workers inherit it.`
      : `Model: ${now.model} · effort ${now.effectiveEffort}${now.effort === now.effectiveEffort ? "" : ` (requested ${now.effort})`}`);
    if (!now.available && now.reason) ui.note(now.reason);
  }
  async function chooseModel(selected?: string): Promise<void> {
    const { model } = await currentSettings(), models = connectedModels();
    if (!models.length) { ui.note("No provider connected. Use /login to connect one."); return; }
    const chosen = await ui.chooseModel(models, model, undefined, selected);
    if (chosen) await configure({ model: chosen });
  }
  async function readVariables(filter: string): Promise<void> {
    const { id, key } = ui.viewed();
    try {
      const { snapshot } = await read("variables", { type: "variables", agentId: id });
      ui.showVariables(snapshot, key, snapshot.closed ? "Snapshot saved · kernel closed." : undefined, filter);
      if (!snapshot.closed && filter && snapshot.variables.some(({ name }) => name === filter)) await readVariable(id, key, { name: filter, path: [], offset: 0 });
    } catch (error) { ui.showVariables(undefined, key, error instanceof Error ? error.message : "Inspection failed.", filter); }
  }
  async function readVariable(agentId: string, key: string, wanted: PythonValueRequest): Promise<void> {
    try { ui.showVariableValue((await read("variable", { type: "variable", agentId, ...wanted })).value, key); }
    catch (error) { ui.showVariables(undefined, key, error instanceof Error ? error.message : "Inspection failed."); }
  }
  const access: ConnectAccess = {
    logins: LOGIN_PROVIDERS,
    async providers() { return (await currentSettings()).providers; },
    async saveKey(provider, key) { await request({ type: "set_key", provider, key }); },
    async forget(provider) { await request({ type: "logout", provider }); },
    async login(provider, interaction) {
      await ending?.done;
      if (interaction.signal.aborted) throw new AgentRunError("Login cancelled.");
      return new Promise<void>((resolve, reject) => {
        const { signal } = interaction;
        const settle = (work: () => void) => { signal.removeEventListener("abort", cancel); login = undefined; work(); };
        const cancel = () => { endLogin(provider); void request({ type: "login_cancel" }).catch(() => ending?.finish()); settle(() => reject(new AgentRunError("Login cancelled."))); };
        let asking: string | undefined;
        login = { provider, lost() { settle(() => reject(new AgentRunError(`Connection lost during sign-in. Type /login ${provider} to continue.`))); }, receive(frame) {
          if (frame.state === "url") interaction.notify({ type: "auth_url", url: frame.url });
          else if (frame.state === "code") interaction.notify({ type: "device_code", verificationUri: frame.url, userCode: frame.code });
          else if (frame.state === "info") interaction.notify({ type: "progress", message: frame.message });
          else if (frame.state === "done") settle(resolve);
          else if (frame.state === "failed") settle(() => reject(new AgentRunError(frame.reason)));
          else if (asking !== frame.message) {
            // Une reconnexion redonne la même question : la saisie déjà ouverte y répond.
            asking = frame.message;
            const { message, options } = frame;
            void interaction.prompt(options ? { type: "select", message, options } : { type: "manual_code", message })
              .then(async text => { asking = undefined; await request({ type: "login_input", text }); }).catch(error => { if (login && error instanceof AgentRunError) ui.note(error.message); });
          }
        } };
        signal.addEventListener("abort", cancel, { once: true });
        const earlier = shownLogin?.provider === provider ? [...shownLogin.frames.values()] : undefined;
        // Connexion déjà ouverte, par cette TUI avant une coupure ou par un autre client : la rejoindre au lieu de la refuser.
        if (earlier) for (const frame of earlier) login?.receive(frame);
        else request({ type: "login", provider }).catch((error: Error) => settle(() => reject(error)));
      });
    },
  };
  /** Les questions après une coupure. Encore ouverte, une question n'a pas reçu la réponse partie juste avant : elle revient à la personne. */
  function reconcile(open: ReadonlySet<string>, lost: typeof unconfirmed): void {
    const pending = unanswered;
    unanswered = [];
    ui.closeMissedQuestions(open);
    for (const { question, text } of pending) if (open.has(question)) ui.answerRefused(question, text, "The connection dropped before this answer arrived.");
    // Le journal relu aurait confirmé le message. Le renvoyer garde sa clé : le moteur ne le traite jamais deux fois.
    // Un message parti depuis le raccordement attend seulement son accusé.
    if (unconfirmed && unconfirmed === lost) ui.refused(unconfirmed.text, "The connection dropped before the engine confirmed this message. Press Enter to send it again, it will not run twice.");
  }
  function endLogin(provider: string): void {
    let finish!: () => void;
    // Trois secondes au plus : un moteur muet ne bloque pas la connexion suivante.
    const done = new Promise<void>(resolve => { const timer = setTimeout(resolve, 3000); finish = () => { clearTimeout(timer); setTimeout(resolve, 0); }; });
    const current = ending = { provider, done, finish };
    shownLogin = undefined;
    void done.then(() => { if (ending === current) ending = undefined; });
  }
  const handlers: Record<string, (args: string) => Promise<unknown>> = {
    "/model": args => args ? configure({ model: args }) : chooseModel(),
    async "/effort"(args) {
      const { efforts, effectiveEffort } = await currentSettings();
      const effort = args || await ui.choose({ title: "Choose the reasoning effort", current: effectiveEffort, items: efforts.map(value => ({ value })) });
      if (effort) await configure({ effort });
    },
    async "/advisor"(args) {
      const current = await currentSettings();
      const advisor = args || await ui.chooseModel(connectedModels(), current.advisor ?? ADVISOR_OFF, "No advisor");
      if (advisor) await configure({ advisor });
    },
    async "/compact"(args) {
      if (args === "status") {
        const { context } = await read("context", { type: "context" });
        ui.note(`Context · ${context.percent}% · ${context.tokens} / ${context.window} tokens (${context.source === "usage" ? "provider usage" : "estimate"})`);
        return;
      }
      await request({ type: "compact", ...(args ? { instructions: args } : {}) });
      ui.note("Compaction requested for the next request.");
    },
    "/vars": readVariables,
    async "/login"(args) {
      const provider = await connectProvider(ui, access, args, stop.signal);
      if (!provider) return;
      // Le moteur republie ses réglages après la connexion ; les demander attend ce nouvel état.
      await request({ type: "settings" });
      if (settings && !settings.available) await chooseModel(settings.models.find(model => model.provider === provider && model.suggested)?.id);
    },
    "/logout": args => disconnectProvider(ui, access, args),
    async "/session"() {
      ui.showView("Session", [`Session ${info.sessionId}`, `Model ${settings?.model ?? models.get("main") ?? "unknown"}`, `Engine process ${info.pid}, started ${new Date(info.startedAt).toLocaleString("en-US")}`,
        ...(ui.lastSave ? [ui.lastSave.note] : []), "", sessions ? `Leaving keeps it running. To come back, run octave --resume ${info.sessionId.slice(0, 8)} from ${folder}.` : "Leaving keeps it running. To come back, run octave --attach from the folder where the engine was started."].join("\n"));
    },
    ...(sessions ? {
      "/sessions": () => browseSessions({ ui, theme, sessions, current: { id: info.sessionId, folder }, open: async (request, title) => {
        try { await switchTo(sessions, () => sessions.open(request), request.resume ? "Opening the session" : "Starting a new session", title); }
        catch (error) {
          if (!request.resume || !(error instanceof Error) || !error.message.includes((await import("../session-resume.ts")).NOTHING_SAVED)) throw error;
          ui.note(`${error.message} History only. From ${request.folder}, run: octave --session ${request.resume}`, "failed");
        }
      } }),
      "/bots": () => browseBots({ ui, theme, bots: sessions.bots, current: info.sessionId, shown: shownBot, models: async () => { await currentSettings(); return connectedModels(); }, open: ({ id, name }) => switchTo(sessions, () => sessions.bots.open(id, stop.signal), `Opening ${name}`, name, id), deleting: name => { deleted = name; } }),
      async "/new"(args) {
        if (!args && !spoken && !resumedFrom && activity !== "turn") { ui.note("This session is already new. Type your first message."); return; }
        await switchTo(sessions, () => sessions.open({ folder: args ? folderFrom(folder, args) : folder }), "Starting a new session");
      },
    } satisfies typeof handlers : {}),
  };
  /**
   * Attend que la personne ait refermé ce qu'elle a ouvert. Une fenêtre retirée sous ses doigts laisserait la suite de la frappe,
   * peut-être une clé, tomber dans la conversation.
   */
  async function quiet(): Promise<void> {
    for (let seen: unknown; !finished && (seen !== menus || ui.occupied);) { seen = menus; await menus; await sleep(50); }
  }
  /**
   * Le moteur se ferme. Celui d'un bot repart quand un réglage ou son dossier change, depuis cet écran, l'app ou une messagerie :
   * l'écran le suit. Arrêté ou supprimé, il laisse l'écran se fermer.
   */
  async function leave(): Promise<void> {
    closed = true;
    if (!shownBot || !joined) return finish(0);
    const from = sessions!, id = shownBot, signing = login !== undefined;
    connection?.close();
    cut();
    // Les réponses à des questions du moteur précédent n'ont plus de destinataire.
    missed.push(...unanswered.map(({ text }) => `Not confirmed by the engine: ${text}`));
    // Un code collé trop tard tombe dans cette fenêtre, pas dans la conversation.
    if (signing) { await menus; await ui.choose({ title: "The sign-in stopped", about: "The engine closed before it finished. Use /login to start again.", items: [{ value: "ok", label: "Continue" }] }); }
    for (let said = false; ;) {
      await quiet();
      const before = menus, bot = finished ? undefined : await from.bots.ask({ action: "get", bot: id }).then(reply => reply.bot, () => undefined);
      if (!bot || bot.state === "stopped") return finish(0);
      // Encore le moteur qui se ferme : trop tôt pour savoir s'il repart. L'ouvrir maintenant relancerait un bot qu'on arrête.
      if ((bot.state === "idle" || bot.state === "working") && bot.sessionId === info.sessionId) { await sleep(200); continue; }
      if (!said) ui.note(`Opening ${bot.name} again`);
      said = true;
      let opened: AttachedSession;
      try { opened = await from.bots.open(id, stop.signal); }
      catch (error) { ui.note(error instanceof Error ? error.message : "The bot did not start again.", "failed"); return finish(0); }
      // Une liste ouverte entre-temps passe d'abord : elle peut encore renommer, arrêter ou supprimer le bot.
      if (menus === before && !ui.occupied) { pass(from, opened, bot.name, id); return finish(0); }
    }
  }
  /** Passe à une autre session. Celle-ci continue, et garde ce qui y était commencé. */
  async function switchTo(from: Sessions, open: () => Promise<AttachedSession>, saying: string, title?: string, bot?: string): Promise<void> {
    if (opening) { ui.note("Another session is already opening."); return; }
    if (!joined) { ui.note("Still connecting to this session. Try again in a moment."); return; }
    opening = true;
    ui.note(saying);
    try { pass(from, await open(), title, bot); } finally { opening = false; }
  }
  /** Le bot affiché, sous sa nouvelle session, reçoit aussitôt ce qui y était commencé. */
  function pass(from: Sessions, opened: AttachedSession, title?: string, bot?: string): void {
    if (finished || opened.engine.sessionId === info.sessionId) return;
    const draft = ui.draft(), heading = ui.heading(), same = bot !== undefined && bot === shownBot, pending = same ? [] : [...unanswered, ...answers.values()];
    for (const [id, text] of ui.takeWorkerDrafts()) workers.set(id, text);
    const instructions = pendingSteers();
    if (draft || workers.size || unsent.length || unconfirmed || pending.length || instructions.length || missed.length) kept.set(shownBot ?? info.sessionId,
      { title: heading, draft, workers, unsent, unconfirmed, unanswered: pending, steers: instructions, missed });
    else if (!same && blank()) void from.leaveBlank(info.sessionId).catch(() => { /* Déjà fermée. */ });
    next = { ...(title ? { name: title } : {}), ...(bot ? { bot } : {}), ...opened };
    finish(0);
  }

  /** Rien n'y a été dit : la garder ouverte ne ferait qu'occuper une place et un Python. */
  function blank(): boolean { return !spoken && !resumedFrom && !unconfirmed && activity === "idle" && !ui.draft().trim(); }

  function finish(code: number): void {
    if (finished) return;
    exitCode = code; finished = true; attached(); stop.abort(); connection?.close(); ui.endInput();
  }
  function endInput(): void { finish(0); }
  /** L'état au repos : la session finie, un accès au modèle qui manque, ou prête. */
  function ready(): void {
    ui.setReadyStatus(activity === "closed" ? "Session closed" : settings?.available !== false ? "Ready"
      : settings.reason?.startsWith("Access denied") ? "Access denied" : "Access not configured");
  }
  function interrupt(): void {
    if (!live || !connection?.send({ type: "interrupt", id: String(++nextId) })) ui.note("Engine connection unavailable.");
  }
  function signalInterrupt(): void { ui.handleInterrupt(); }
  function signalTerminate(): void { finish(143); }
  function signalHangup(): void { finish(129); }
  function begin(prompt?: string): void {
    turn ??= { id: null };
    if (turn.begun) return;
    turn.begun = true;
    ui.beginTurn(prompt, interrupt, turn.startedAt);
  }
  function finishFromJournal(): void {
    if (!turn) return;
    const { assistant, failure, begun } = turn;
    turn = undefined;
    if (failure) ui.failTurn(failure);
    else if (assistant) ui.finishTurn(assistant);
    else if (begun) ui.failTurn("Did not receive the end of the turn.");
  }
  function agent(id: string) {
    let source = agents.get(id);
    if (!source) {
      source = fakeAgent(models.get(id) ?? "");
      agents.set(id, source);
      ui.attach(source.agent, id);
    }
    return source;
  }
  function eventReceived(event: SessionEvent): void {
    const { agentId: id, type, data, turnId } = event;
    if (id && ["agent_created", "agent_configured", "worker_created"].includes(type) && typeof data.model === "string") {
      models.set(id, data.model);
      if (!live && id === "main" && type === "agent_configured") ui.trace({ ...data, type, agentId: id });
    }
    // Relu, un worker garde son fil, son temps et sa fin : ceux qui travaillent encore se voient dès l'arrivée.
    const replayed = !live && id && id !== "main", at = Date.parse(event.at);
    if (type === "worker_created" && replayed) {
      ui.trace({ type: "child_admitted", agentId: id, name: data.name ?? id, model: data.model ?? "", objective: journalText(data.objective) ?? "", at });
      const draft = workers.get(id);
      if (draft) { ui.setDraft(draft, id); workers.delete(id); }
    }
    if (type === "agent_settled" && replayed) { ui.trace({ type, agentId: id, status: data.status, at }); agents.delete(id); models.delete(id); }
    if (type === "resume_saved" || type === "resume_checkpoint" || type === "resume_save_failed") {
      ui.trace({ ...data, type });
      return;
    }
    if (type === "request_accepted") {
      receipt = true;
      if (unconfirmed && data.requestId === unconfirmed.id) { unconfirmed = undefined; sending = false; spoken = true; }
    }
    if (type === "session_resumed") { if (typeof data.from === "string") resumedFrom = data.from; ui.showResume(data); return; }
    if (type === "assistant_message") journalUsage.add(data.usage, id ?? "main", data.stopReason);
    if (id !== "main") {
      // Le bilan compte aussi les synthèses des enfants ; celles du principal passent par `ui.trace`.
      if ((type === "compaction_finished" || type === "compaction_refused") && typeof data.durationMs === "number") {
        journalUsage.add(data.usage, id ?? "main", data.usagePartial ? "error" : journalText(data.reason));
      }
      return;
    }
    if (type === "context_gauge" || type === "compaction_finished" || type === "compaction_refused") {
      ui.trace({ ...data, type, agentId: id, reason: journalText(data.reason) ?? data.reason });
      return;
    }
    if (type === "turn_started") {
      if (turn?.begun && (live || turn.id === null)) turn.id ??= turnId;
      else if (turn?.id !== turnId) { finishFromJournal(); turn = { id: turnId }; }
      if (turn) turn.startedAt ??= Date.parse(event.at);
      journalUsage.begin();
      if (live) activity = "turn";
      if (data.origin === "btw") {
        if (live && !turn?.begun) begin();
        ui.note("Reply requested via BTW.");
      }
    } else if (type === "widget_wake") {
      // Tour ouvert par un widget que l'agent a choisi pour le réveiller : aucun message de la personne à montrer.
      if (live && !turn?.begun) begin();
      ui.note("A widget started this turn without a message from you.");
    } else if (type === "event_wake") {
      // Horaire ou source externe : l'hôte a ouvert le tour, le journal n'en donne que l'id et la source.
      if (live && !turn?.begun) begin();
      // Son nom complet est dans la note de l'hôte : ici, seule la messagerie se lit dans la source.
      const from = Array.isArray(data.events) ? (data.events[0] as { source?: unknown } | undefined)?.source : undefined;
      ui.note(typeof from === "string" && from.startsWith(CHANNEL_SOURCE) ? `Message from ${CONNECTORS.find(item => CHANNEL_SOURCE + item.type === from)?.label ?? "a messaging app"}.` : "A scheduled or external event started this turn without a message from you.");
    } else if (type === "user_message") {
      spoken = true;
      const prompt = journalText(data.excerpt);
      if (prompt === undefined) return;
      if (live && !turn?.begun) begin(prompt);
      else ui.showUserMessage(prompt);
    } else if (type === "assistant_message" && turn && (turn.id === turnId || (live && turn.begun))) {
      turn.assistant = journalText(data.excerpt, true);
    } else if (type === "turn_failed") {
      if (turn?.id !== turnId && !turn?.begun) { finishFromJournal(); turn = { id: turnId }; }
      turn ??= { id: turnId };
      turn.failure = journalText(data.reason);
    } else if (type === "turn_settled") {
      if (typeof data.durationMs === "number") journalUsage.durationMs = data.durationMs;
      if (live && data.reusable === false) activity = "closed";
    }
  }
  function receive(message: EngineMessage): void {
    switch (message.type) {
      case "user":
        if (message.event.type === "question") reopened.add(message.event.id);
        ui.userEvent(message.event);
        break;
      case "hello":
        initialActivity = message.activity;
        models.set("main", message.model);
        agent("main");
        break;
      case "event": eventReceived(message.event); break;
      case "live":
        live = joined = true;
        attached();
        ui.setOffline(false);
        activity = initialActivity;
        if (activity === "turn") begin();
        else {
          finishFromJournal();
          ready();
        }
        // Sur un serveur neuf, le premier écran doit dire qu'il manque un compte. Un moteur sans réglages garde « ready ».
        // Au retour d'une coupure, l'accusé arrive après tout ce que le moteur redonne : ce qui manque alors s'est fermé entre-temps.
        if (!settings || rejoining) {
          const open = reopened, lost = unconfirmed;
          void Promise.resolve().then(() => request({ type: "settings" })).catch(() => {}).then(() => { if (live && open === reopened) reconcile(open, lost); });
        }
        if (rejoining) { ui.note("Engine connection restored."); rejoining = false; }
        break;
      case "agent": agent(message.agentId).emit(message.event); break;
      case "trace":
        if (message.event.type === "context_gauge" || message.event.type === "compaction_finished" || message.event.type === "compaction_refused") break;
        if (message.event.omitted === true) break;
        ui.trace(message.event);
        if (message.event.type === "agent_settled" && typeof message.event.agentId === "string" && message.event.agentId !== "main") {
          agents.delete(message.event.agentId); models.delete(message.event.agentId);
        }
        break;
      case "result":
        if (shown.has(message.turnId)) break;
        shown.add(message.turnId);
        if (turn?.id && turn.id !== message.turnId && !turn.begun) finishFromJournal();
        if (message.ok) ui.finishTurn(renderChatAnswer(message.text, message.task), message.task);
        else ui.failTurn(message.reason);
        turn = undefined;
        if (live && activity !== "closed") activity = "idle";
        if (live) ready();
        break;
      case "settings":
        settings = message.settings;
        models.set("main", settings.model);
        ui.setModel(settings.model, settings.effectiveEffort);
        if (live && activity !== "turn") ready();
        break;
      case "auth": {
        const over = message.state === "done" || message.state === "failed";
        if (ending?.provider === message.provider) { if (over) ending.finish(); break; }
        if (over) shownLogin = undefined;
        else {
          if (shownLogin?.provider !== message.provider) {
            shownLogin = { provider: message.provider, frames: new Map() };
            if (login?.provider !== message.provider) ui.note(`Sign-in to ${PROVIDERS.find(({ id }) => id === message.provider)?.name ?? message.provider} in progress. Type /login ${message.provider} to continue it here.`);
          }
          if (message.state !== "info") shownLogin.frames.set(message.state === "prompt" ? "prompt" : "page", message);
        }
        if (login?.provider === message.provider) login.receive(message);
        break;
      }
      case "variables": case "variable": case "context": case "provider_usage": case "coordination": case "schedules": case "branches": case "branch_diff": {
        const pending = requests.get(message.request);
        if (pending) pending.frame = message;
        break;
      }
      case "ack": {
        const pending = requests.get(message.id);
        if (pending) {
          requests.delete(message.id);
          if (message.ok) pending.resolve(pending.frame); else pending.reject(new AgentRunError(message.reason));
          break;
        }
        const sent = unconfirmed?.id === message.id ? unconfirmed.text : undefined;
        if (sent !== undefined) { unconfirmed = undefined; sending = false; }
        const steer = steers.get(message.id), answer = answers.get(message.id);
        steers.delete(message.id); answers.delete(message.id);
        if (message.ok && steer !== undefined) uncertainSteers.delete(steer);
        if (!message.ok) { if (answer) ui.answerRefused(answer.question, answer.text, message.reason); else if (steer !== undefined) ui.steerRefused(steer, message.reason); else if (sent !== undefined) notSent(sent, message.reason); else ui.note(message.reason, "failed"); }
        break;
      }
      case "widget":
        // Un terminal ne dessine pas la page d'un widget : il dit où elle se voit, une fois.
        if (message.op === "open" && !widgets.has(message.widget.id)) { widgets.add(message.widget.id); ui.note(`The agent shows "${message.widget.title}" in the Octave app. Open this session there to see it.`); }
        break;
      case "error": ui.note(message.reason); break;
      case "closing": ui.note(message.reason); void leave(); break;
    }
  }

  /** Plus de moteur au bout : ce qui attendait sa réponse n'en aura pas de lui. */
  function cut(): void {
    live = sending = false;
    ui.setOffline(true);
    rejoining = true;
    for (const { reject } of requests.values()) reject(new AgentRunError("Connection lost before the engine replied."));
    requests.clear();
    // Le moteur redonne la page et la question d'une connexion encore ouverte ; celle finie entre-temps ne reviendrait jamais.
    shownLogin = undefined;
    login?.lost();
    ending?.finish();
    // Rien ne dit si la consigne est arrivée : elle revient à la personne, et le journal montrera celle que l'agent a lue.
    for (const text of steers.values()) {
      uncertainSteers.add(text);
      ui.steerRefused(text, "The connection dropped before the engine confirmed this message. Check the thread before sending it again.", true);
    }
    steers.clear();
    // Chaque essai de reconnexion manqué repasse ici : ce qui attendait déjà reste.
    unanswered.push(...answers.values()); answers.clear(); reopened = new Set();
    ui.resetAgentStreams();
  }

  ui.setReadyStatus("Connecting to engine…");
  ui.start("");
  if (name) ui.setTitle(name);
  if (earlier?.draft) ui.setDraft(earlier.draft);
  for (const text of unsent) ui.note(`Not sent: ${text}`, "failed");
  for (const text of uncertainSteers) ui.note(`Not confirmed by the engine: ${text}`, "failed");
  if (earlier?.missed.length) ui.note(earlier.missed.join("\n"), "failed");
  sessions?.listen(line => ui.note(line));
  void sessions?.bots?.ask({ action: "list" }).then(({ bots }) => { shownBot ??= bots.find(bot => bot.sessionId === info.sessionId)?.id; }, () => { /* Un service trop ancien n'a pas de bots. */ });
  signals.on("SIGINT", signalInterrupt);
  signals.on("SIGTERM", signalTerminate);
  signals.on("SIGHUP", signalHangup);
  input.once("end", endInput);
  input.once("close", endInput);
  if (input.readableEnded || input.destroyed) endInput();
  try {
    connection = openEngineConnection(info, { receive, note: text => ui.note(text), createSocket: options.createSocket,
      disconnected: cut,
      failed() {
        finish(1);
      } });
    for await (const line of ui.messages()) {
      if (typeof line !== "string" || !line.trim()) continue;
      // L'écran se ferme avec des messages encore en file : ils restent lisibles au lieu de disparaître.
      if (finished) { if (!line.trimStart().startsWith("/")) unsent.push(line); continue; }
      if (line.trimStart().startsWith("/")) { ui.note("Unknown command. Type /help for help."); continue; }
      await attachment;
      const retry = unsent.indexOf(line);
      if (retry >= 0) unsent.splice(retry, 1);
      if (finished) { unsent.push(line); ui.note("Engine connection unavailable.", "failed"); }
      else if (!live) notSent(line, "Engine connection unavailable.");
      else if (sending) {
        if (unconfirmed?.text === line) ui.note("Waiting for confirmation. This message was already sent.");
        else notSent(line, "Waiting for confirmation of the previous message.");
      } else {
        const previous = unconfirmed;
        unconfirmed = { id: previous?.text === line ? previous.id : randomUUID(), text: line };
        sending = true;
        if (!connection.send({ type: "send", ...unconfirmed })) {
          sending = false; unconfirmed = previous;
          notSent(line, "Engine connection unavailable.");
        }
      }
    }
    // Ctrl+D ou l'entrée fermée finissent la saisie seule : rien ne doit continuer derrière, ni une attente, ni une réouverture.
    finish(exitCode);
  } finally {
    connection?.close();
    signals.off("SIGINT", signalInterrupt);
    signals.off("SIGTERM", signalTerminate);
    signals.off("SIGHUP", signalHangup);
    input.off("end", endInput); input.off("close", endInput); input.pause();
    if (!next) {
      unsent.push(...workers.values(), ...ui.takeWorkerDrafts().values());
      const draft = ui.draft();
      if (draft.trim()) {
        if (draft !== unconfirmed?.text && !uncertainSteers.has(draft)) unsent.push(draft);
        ui.setDraft(""); // Éviter de rendre aussi un extrait tronqué dans le dernier dessin de l’écran.
      }
    }
    ui.close();
  }
  if (next) return next;
  // F1 peut masquer tout le fil, et la saisie n'en montre que quelques lignes. Rendre les envois incertains
  // après la sortie de l'écran alternatif. Lors d'un changement de session, c'est `kept` qui les garde.
  const say = (line: string) => (options.terminalAdapter ?? process.stdout).write(`${clean(line).replace(/\r?\n/g, "\r\n")}\r\n`);
  const pending = [...unanswered, ...answers.values(), ...(unconfirmed ? [unconfirmed] : [])];
  for (const text of [...pending.map(item => item.text), ...pendingSteers()]) say(`Not confirmed by the engine: ${text}`);
  for (const text of unsent) say(`Not sent: ${text}`);
  // Avant de rendre la main : la fenêtre du service se ferme juste après, et avec elle le droit de le demander. Quittée avant le
  // raccordement, la session n'a rien reçu non plus. Le service vérifie qu'elle est vierge, et garde celle que l'app a montrée. S'il ne répond
  // plus, elle n'a rien à reprendre.
  const reachable = !closed && exitCode !== 1, left = reachable && !unsent.length && blank() ? await sessions?.leaveBlank(info.sessionId).catch(() => true) : undefined;
  // Une session sauvegardée sans nouveau message laisse celle qu'elle reprenait à reprendre.
  const save = ui.lastSave, noSave = closed && save?.failed && !save.turns;
  const session = reachable || spoken ? info.sessionId : resumedFrom;
  const state = closed ? (save?.failed ? `Session closed. ${save.note}. ` : "Session saved and closed. ")
    : live || left === false ? "Session still running. " : "";
  const where = options.folder && options.folder !== folder ? `, from ${folder}` : "";
  let last: string | undefined;
  if (deleted !== undefined) last = `${deleted} is deleted.`;
  else if (!sessions) {
    if (closed && save?.failed) last = state.trim();
    else if (live && !closed) last = `${state}Come back with: octave --attach`;
  } else if (noSave) {
    // Même avant le premier point de reprise, un reçu durable peut permettre une récupération sans rejouer la demande.
    const recover = receipt ? info.sessionId : resumedFrom;
    last = `${state}Inspect the log: octave --session ${info.sessionId}${where}`;
    if (recover) last += `\nTry recovery: octave --resume ${recover.slice(0, 8)}${where}`;
  } else if (!left && session && (reachable || closed)) last = `${state}Come back with: octave --resume ${session.slice(0, 8)}${where}`;
  if (last) say(last);
  return exitCode;
}
