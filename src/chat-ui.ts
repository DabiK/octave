import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, AuthPrompt } from "@earendil-works/pi-ai";
import { Editor, Input, SelectList, Markdown, hyperlink, ProcessTerminal, Text, TuiAltScreen, CombinedAutocompleteProvider, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Component, Focusable, Terminal, OverlayHandle, TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Writable } from "node:stream";
import { execFile, spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { ReplObserver } from "./repl-tool.ts";
import type { TaskResult } from "./task-result.ts";
import type { AgentSession } from "./session.ts";
import type { PythonRuntime } from "./python-runtime.ts";
import type { PythonVariables, PythonValue, PythonValueRequest } from "./chat-python.ts";
import { inspectPython } from "./chat-python.ts";
import { parseAnswer, questionText, renderUserEvent } from "./user-channel.ts";
import type { UserEvent } from "./user-channel.ts";
import type { ProviderUsage } from "./provider-usage.ts";
import { ChatCells, terminalText } from "./chat-cells.ts";
import { ChatUsage } from "./chat-usage.ts";
import { ChatLayout, shortModel } from "./chat-layout.ts";
import type { ChatEntry, Panel, TabKind, WorkspaceAgent } from "./chat-layout.ts";
import { ChatTheme, formatElapsed } from "./chat-theme.ts";
import type { Tone } from "./chat-theme.ts";
import { sessionSource } from "./chat-source.ts";
import type { Branch, ChatSource } from "./chat-source.ts";
import { contextRows, lotRows } from "./chat-views.ts";
import { CHAT_COMMANDS, CHAT_HELP } from "./chat-commands.ts";
import { EFFORT_LEVELS, LOGIN_PROVIDERS, PROVIDERS } from "./models.ts";
import { failureLabel } from "./model-retry.ts";
import type { FailureCategory } from "./model-retry.ts";
import { PYTHON_RESUME_MISSING } from "./resume-notice.ts";

const clean = terminalText;
const short = (s: string, n = 160) => { const t = clean(s).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
const execute = promisify(execFile);
const SIGN_INS = new Set<string>([...LOGIN_PROVIDERS, ...PROVIDERS.map(({ id }) => id)]);
const ANSWERED_ELSEWHERE: ChatEntry = { kind: "note", text: "Answered from another window.", tone: "done" };
interface AgentView extends WorkspaceAgent {
  toolCell?: number; closed?: boolean;
  unsubscribe?: () => void; agent?: Agent; runtime?: PythonRuntime; bubble?: Markdown; lastText?: string; result?: TaskResult;
}
type ModelChoice = { provider: string; id: string; name: string };
interface Choice { value: string; label?: string; description?: string }
export type ChatAgentEvent =
  | { type: "agent_start" }
  | { type: "message_start" | "message_update" | "message_end"; message: Pick<AssistantMessage, "role" | "usage" | "stopReason"> & {
      // Le moteur relaie aussi la réflexion lisible ; la TUI ne garde que le texte.
      content: (Extract<AssistantMessage["content"][number], { type: "text" }> | { type: "thinking"; thinking: string })[] } }
  | { type: "tool_execution_start"; toolName: string }
  | { type: "tool_execution_end"; toolName: string; isError: boolean };
export interface ChatAgent {
  state: { model: { provider: string; id: string } };
  subscribe(listener: (event: ChatAgentEvent) => void): () => void;
}
export interface ChatUIOptions { output: Writable; terminal: boolean; onInterrupt: (exitCode: number) => void; terminalAdapter?: Terminal;
  /** En mode attaché, le journal fournit aussi les réponses antérieures à la connexion. */
  journalUsage?: ChatUsage;
  maskCellText?: (text: string) => string;
  commands?: readonly { name: string; description: string }[];
  onCommand?: (command: string) => boolean;
  interruptPendingTurn?: () => boolean;
  /** Ctrl+D doit aussi libérer un écran qui attend encore son moteur. */
  onDetach?: () => void;
  models?: () => readonly ModelChoice[];
  /** En mode attaché, le Python est dans le moteur : il répond aux lectures d'une variable. */
  inspectVariable?: (agentId: string, key: string, request: PythonValueRequest) => void;
  /** Contexte, lots et branches d'un moteur rattaché ; sans lui, la session de ce processus les donne. */
  source?: ChatSource;
  providerUsage?: () => ProviderUsage | Promise<ProviderUsage>;
  /** Dossier de la session, nommé à droite de l'entête avec la machine ; par défaut celui de ce processus. */
  place?: string;
  /** Écran vide : ce qui aide à démarrer. */
  welcome?: string;
  theme?: ChatTheme;
  /** Connexions que `/login` propose ; par défaut `LOGIN_PROVIDERS`. Le mode ChatGPT en accepte moins. */
  logins?: readonly string[];
  openLoginUrl?: (url: string) => Promise<void>;
  copyLoginUrl?: (url: string) => Promise<void>;
}
export interface VariableTarget { key: string; agent: Agent; runtime: PythonRuntime }
export type ChatInput = string | { type: "inspect_variable"; target: VariableTarget; request: PythonValueRequest };

/** Host projection only. Neither provider payloads nor private thinking enter the workspace. */
export class ChatUI {
  readonly cells: ChatCells;
  private readonly options: ChatUIOptions;
  private readonly tui?: TuiAltScreen;
  private readonly workspace?: ChatLayout;
  private readonly agents = new Map<string, AgentView>();
  private generation = 1;
  private toolStatus = true;
  private journal?: string;
  private queue: ChatInput[] = [];
  private pendingInput?: (value: ChatInput | undefined) => void;
  private inputEnded = false;
  private started = false;
  private session?: AgentSession;
  private turn?: { startedAt: number; lastSignal: number };
  private get running(): boolean { return this.turn !== undefined; }
  private readyStatus = "Ready";
  private resumeSaveFailed = false;
  private saved?: { note: string; turns: number; failed: boolean };
  get lastSave() { return this.saved; }
  private interruptTurn?: () => void;
  private lastIdleInterrupt = -Infinity;
  private inspecting = false;
  private timer?: ReturnType<typeof setInterval>;
  private readonly usage: ChatUsage;
  private mainFinalText?: string;
  private cancelLogin?: () => void;
  private loginEditor?: Editor;
  private cancelLoginPrompt?: () => void;
  private loginUrl?: string;
  private cancelOverlay?: () => void;
  /** Ce que Ctrl+C fait à la saisie ouverte, si elle ne se ferme pas aussitôt. */
  private interruptOverlay?: () => void;
  private readonly terminal?: Terminal;
  private readonly theme: ChatTheme;
  private source?: ChatSource;
  private readonly closing = new AbortController();
  private readonly questions = new Map<string, Extract<UserEvent, { type: "question" }>>();
  /** Réponses parties de cet écran : le moteur n'en confirme que l'identifiant. */
  private readonly answers = new Map<string, string>();
  /** Réponses affichées dans le fil, à corriger si le moteur en a retenu une autre. */
  private readonly answered = new Map<string, ChatEntry>();
  private title?: string;
  private spent?: string;
  private offline = false;

  constructor(options: ChatUIOptions) {
    this.options = options;
    // Hors terminal, `/cells` garde la numérotation de toutes les cellules, celles de l'hôte comprises.
    this.cells = new ChatCells(options.maskCellText, !options.terminal);
    this.usage = options.journalUsage ?? new ChatUsage();
    this.theme = options.theme ?? new ChatTheme();
    this.source = options.source;
    if (options.terminal) {
      const terminal = options.terminalAdapter ?? new ProcessTerminal();
      this.terminal = terminal;
      this.tui = new TuiAltScreen(terminal, true, undefined, { mouse: true });
      this.view("main");
      this.workspace = new ChatLayout({ theme: this.theme, agents: () => [...this.agents.values()], rows: () => terminal.rows,
        redraw: () => this.render(), turn: () => this.turn, cells: this.cells, showTools: () => this.toolStatus,
        title: () => this.title, offline: () => this.offline, leave: options.onCommand ? "leave it running" : "quit",
        place: [basename(options.place ?? process.cwd()), ...(this.theme.remote ? [hostname().split(".")[0]!] : [])].join(" · "),
        welcome: options.welcome ?? "Type / for commands, F1 for help",
        question: () => { const next = this.questions.values().next().value; return next && { ...next, count: this.questions.size }; },
        answer: text => { const next = this.questions.values().next().value; if (next) this.answerQuestion(next.id, text); },
        inspect: (key, request) => this.requestVariable(key, request),
        open: kind => { if (kind === "vars") this.submit("/vars", this.agents.get(this.workspace!.current.key)!, false); else void this.openPanel(kind); },
        copy: () => this.local("/copy"), branch: (action, branch) => void this.branch(action, branch) });
      this.tui.setLayoutRoot(this.workspace); this.tui.setFocus(this.workspace);
      this.tui.addInputListener(data => {
        if (!this.cancelLogin && !this.cancelOverlay && matchesKey(data, "f1")) {
          if (!this.options.onCommand?.("/help")) this.local("/help");
          return { consume: true };
        }
        if (matchesKey(data, "ctrl+c")) { this.handleInterrupt(); return { consume: true }; }
        if (this.loginUrl && matchesKey(data, "ctrl+o")) { void this.useLoginUrl("open"); return { consume: true }; }
        if (this.loginUrl && matchesKey(data, "ctrl+y")) { void this.useLoginUrl("copy"); return { consume: true }; }
        if (matchesKey(data, "ctrl+o") && !this.cancelLogin && !this.cancelOverlay) { this.showCells(); return { consume: true }; }
        if (matchesKey(data, "ctrl+g") && !this.cancelLogin && !this.cancelOverlay) { void this.goTo(); return { consume: true }; }
        if (this.cancelLogin && matchesKey(data, "escape")) { this.cancelLogin(); return { consume: true }; }
        if (matchesKey(data, "ctrl+d") && !this.cancelOverlay && !this.workspace!.current.editor?.getText()) {
          if (this.options.onDetach) this.options.onDetach(); else this.endInput();
          return { consume: true };
        }
        if (this.loginEditor && !(this.view("main").card && (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")))) { this.loginEditor.handleInput(data); this.render(); return { consume: true }; }
        return undefined;
      });
    }
  }
  /** Une fenêtre ou une connexion attend la personne. */
  get occupied(): boolean { return !!(this.cancelOverlay ?? this.cancelLogin); }
  handleInterrupt(): boolean {
    if (!this.tui || !this.started) return false;
    if (this.cancelLogin) { this.cancelLogin(); return true; }
    if (this.cancelOverlay) { (this.interruptOverlay ?? this.cancelOverlay)(); return true; }
    // Sans liaison, rien n'arrive au moteur : Ctrl+C ne sert plus qu'à partir.
    if (this.running && !this.offline) this.interruptTurn?.();
    else if (this.offline || !this.options.interruptPendingTurn?.()) {
      const now = performance.now();
      if (now - this.lastIdleInterrupt < 2000) this.options.onInterrupt(130);
      else { this.lastIdleInterrupt = now; this.note("Press Ctrl+C again to quit"); }
    }
    return true;
  }
  private view(id: string): AgentView {
    const key = `${this.generation}/${id}`;
    let view = this.agents.get(key);
    if (!view) {
      view = { key, id, session: this.generation, name: id === "main" ? "Main" : id, model: "", status: "Initializing", active: false,
        since: Date.now(), archived: false, entries: [], channel: 0, panelScroll: 0, chatScroll: 0, variableFilter: "" };
      this.agents.set(key, view);
      if (this.tui) {
        const editor = view.editor = this.newEditor();
        editor.setAutocompleteProvider(new CombinedAutocompleteProvider((this.options.commands ?? CHAT_COMMANDS).map(command => ({ ...command,
          getArgumentCompletions: (prefix: string) => {
            const models = () => (this.options.models?.() ?? []).map(m => ({ value: `${m.provider}/${m.id}`, label: `${m.provider}/${m.id}`, description: m.name }));
            const choices = command.name === "model" ? models()
              : command.name === "advisor" ? [{ value: "off", label: "off", description: "No advisor" }, ...models()]
              : command.name === "effort" ? EFFORT_LEVELS.map(value => ({ value, label: value }))
              : command.name === "login" ? (this.options.logins ?? LOGIN_PROVIDERS).map(value => ({ value, label: value })) : [];
            return choices.filter(choice => choice.value.toLowerCase().includes(prefix.toLowerCase()));
          } })), process.cwd(), null));
        editor.onChange = () => this.lockEditors();
        editor.onSubmit = text => this.submit(text, view!);
      }
      // Retain settled workers for navigation, but don't accumulate unbounded process references.
      if (this.agents.size > 128) {
        const oldest = [...this.agents.values()].find(a => (a.id !== "main" || a.archived) && !a.active && a.key !== this.workspace?.current.key);
        if (oldest) { oldest.unsubscribe?.(); this.agents.delete(oldest.key); }
      }
    }
    return view;
  }
  private newEditor(): Editor { return new Editor(this.tui!, { borderColor: s => s, selectList: this.theme.list }, { paddingX: 1, autocompleteMaxVisible: 8 }); }
  private status(view: AgentView, status: string, active: boolean): void {
    // Un worker compte son temps depuis son départ, pas depuis sa dernière étape.
    if (view.active !== active) view.since = Date.now();
    view.status = status; view.active = active;
    this.animate();
  }
  setReadyStatus(status: string): void {
    this.readyStatus = status; this.status(this.view("main"), status, false); this.render();
  }
  private lockEditors(): void {
    for (const a of this.agents.values()) if (a.editor && a.editor !== this.loginEditor) a.editor.disableSubmit = (this.inspecting || !!this.cancelLogin) && !a.editor.getText().trimStart().startsWith("/");
  }
  /** `typed` : la commande vient du clavier, elle entre dans l'historique de saisie. */
  private submit(text: string, view: AgentView, typed = true): void {
    if (this.cancelLogin) {
      if (text.trim() === "/cancel") this.cancelLogin();
      else if (["/exit", "/quit"].includes(text.trim())) this.options.onInterrupt(130);
      return;
    }
    const command = text.trim();
    if (/^\/answer(?:\s|$)/.test(command)) {
      try { const { question, text: value } = parseAnswer(command); this.answerQuestion(question, value, () => view.editor?.setText(text)); }
      catch (error) { view.editor?.setText(text); this.note(error instanceof Error ? error.message : "Answer rejected."); }
      return;
    }
    const asked = this.questions.values().next().value;
    if (asked && command && !command.startsWith("/") && view.id === "main" && !view.archived && !this.workspace?.drafting) { this.answerQuestion(asked.id, command, () => view.editor?.setText(text)); return; }
    // Une clé écrite à la suite de /login est refusée, et ne doit pas revenir avec ↑ : seuls les noms connus y entrent.
    if (typed && !(command.startsWith("/login ") && !SIGN_INS.has(command.slice(7).trim()))) view.editor?.addToHistory(text);
    if (/^\/steer(?:\s|$)/.test(command)) { this.steer(command.slice(6).trim(), () => view.editor?.setText(text)); return; }
    if (command.startsWith("/") && this.options.onCommand?.(command)) return;
    if (this.local(command)) return;
    if (this.running || this.inspecting) {
      if (["/exit", "/quit"].includes(command)) this.options.onInterrupt(130);
      else if (this.running && command && !command.startsWith("/")) this.steer(command, () => view.editor?.setText(text));
      else if (command) { view.editor?.setText(text); this.note("Wait for the response before using this command. /cells, /agents and /context still work."); }
      return;
    }
    if (command && !command.startsWith("/")) {
      this.workspace?.reveal(this.view("main").key);
      this.workspace?.follow();
    }
    if (this.pendingInput) { const resolve = this.pendingInput; this.pendingInput = undefined; resolve(text); }
    else this.queue.push(text);
  }
  /** Oriente le tour en cours : l'agent lit la consigne à sa prochaine décision. Un refus rend le brouillon. */
  private steer(text: string, restore: () => void): void {
    try {
      if (!this.options.onCommand) {
        if (!this.session) throw new Error("Session unavailable.");
        this.session.steer(text);
      } else if (!text) throw new Error("Usage: /steer instruction");
      const main = this.view("main"), entry = { kind: "user" as const, text: clean(text), waiting: true };
      if (this.tui) { main.entries.push(entry); this.steered.push(entry); } else this.showUserMessage(text);
      if (this.options.onCommand) {
        const undo = () => { main.entries = main.entries.filter(item => item !== entry); this.steered = this.steered.filter(item => item !== entry); };
        try { if (!this.options.onCommand(`/steer ${text}`)) throw new Error("Steering rejected."); } catch (error) { undo(); throw error; }
      }
      this.workspace?.reveal(main.key); this.workspace?.follow();
      if (!this.tui) this.note("Steering queued for the next decision.");
      this.render();
    } catch (error) { restore(); this.note(error instanceof Error ? error.message : "Steering rejected."); }
  }
  /** Consignes déjà montrées, que le journal d'un moteur rattaché va répéter. */
  private steered: Extract<ChatEntry, { kind: "user" }>[] = [];
  /** Le moteur rattaché a refusé la dernière consigne : elle quitte le fil et revient dans la saisie. */
  steerRefused(text: string, reason: string, uncertain = false): void {
    const main = this.view("main"), refused = this.steered.find(entry => entry.text === clean(text));
    main.entries = main.entries.filter(entry => entry !== refused); this.steered = this.steered.filter(entry => entry !== refused);
    if (uncertain && this.draft()) this.note(`${reason}\nNot confirmed: ${text}`, "failed");
    else this.refused(text, reason);
  }
  /** Un message refusé revient dans la saisie. Si un autre y est commencé, il la garde et le refusé reste lisible dans l'avis. */
  refused(text: string, reason: string, answer = false): boolean {
    if (!this.workspace) { this.note(reason); return false; }
    const { editor } = this.view("main");
    if (editor && !editor.getText()) { editor.setText(text); this.workspace.drafting = !answer; this.note(reason, "failed"); return true; }
    this.note(`${reason}\nNot sent: ${text}`, "failed");
    return false;
  }
  /** Le moteur rattaché a refusé une réponse. Question encore ouverte, le texte revient dans la saisie ; sinon il ne passe pas pour la réponse retenue. */
  answerRefused(id: string, text: string, reason: string): void {
    const main = this.view("main"), shown = this.answered.get(id);
    this.answers.delete(id); this.answered.delete(id);
    // La saisie répond à la première question ouverte : la réponse à une autre garde son adresse.
    if (this.questions.has(id)) { this.refused(id === this.questions.keys().next().value ? text : `/answer ${id} ${text}`, reason, true); return; }
    if (shown) main.entries = main.entries.map(entry => entry === shown ? ANSWERED_ELSEWHERE : entry);
    this.note(`${reason}\nNot sent: ${text}`, "failed");
  }
  /** Après une coupure, le moteur ne redonne que les questions encore ouvertes : les autres se sont fermées entre-temps. */
  closeMissedQuestions(open: ReadonlySet<string>): void {
    for (const [id, question] of this.questions) {
      if (open.has(id)) continue;
      const answer = this.answers.get(id);
      this.questions.delete(id); this.answers.delete(id);
      this.view("main").entries.push({ kind: "note", text: clean(question.text) },
        { kind: "note", text: `Question closed while disconnected.${answer === undefined ? "" : ` Unconfirmed answer: ${clean(answer)}`}`, tone: "closed" });
    }
    this.render();
  }
  private answerQuestion(id: string, text: string, restore?: () => void): void {
    const question = this.questions.get(id), option = /^[1-9]\d*$/.test(text) ? question?.options[Number(text) - 1] : undefined;
    this.answers.set(id, option ?? text);
    try {
      if (this.options.onCommand) { if (!this.options.onCommand(`/answer ${id} ${text}`)) throw new Error("Answer rejected."); }
      else if (this.session) this.session.user.answer(id, text);
      else throw new Error("Session unavailable.");
    } catch (error) { this.answers.delete(id); restore?.(); this.note(error instanceof Error ? error.message : "Answer rejected."); }
  }
  /** Avis, question ou réponse du canal utilisateur. Le texte arrive déjà masqué. */
  userEvent(event: UserEvent): void {
    if (!this.tui) { this.note(renderUserEvent(event)); return; }
    const main = this.view("main");
    if (event.type === "notification") main.entries.push({ kind: "note", text: clean(event.text), tone: "running" });
    else if (event.type === "question") {
      const text = questionText(event);
      this.questions.set(event.id, { ...event, text });
      // Une longue question est coupée dans la saisie : le fil la garde entière.
      if (text.length > 240 || text.split("\n").length > 3) main.entries.push({ kind: "note", text: clean(text), tone: "needs" });
      this.workspace?.announce(main.key);
    } else {
      const question = this.questions.get(event.id), answer = this.answers.get(event.id);
      this.questions.delete(event.id); this.answers.delete(event.id);
      if (question) main.entries.push({ kind: "note", text: clean(question.text) });
      if (event.type === "expired") main.entries.push({ kind: "note", text: "Question closed without an answer.", tone: "closed" });
      else if (answer !== undefined) { const entry = { kind: "user" as const, text: clean(answer) }; main.entries.push(entry); this.answered.set(event.id, entry); }
      else main.entries.push(ANSWERED_ELSEWHERE);
    }
    this.render();
  }
  private async openPanel(kind: TabKind, focus = true): Promise<void> {
    const workspace = this.workspace, source = this.source;
    const show = (panel: Panel, focus = false) => { if (workspace) workspace.showPanel(panel, focus); else this.note([panel.note ?? "", ...(panel.rows?.(100) ?? []).map(row => row.text)].filter(Boolean).join("\n")); };
    if (!source) { show({ kind, note: "Available once the session is ready." }, true); return; }
    if (workspace) show(workspace.current.panel?.kind === kind ? workspace.current.panel : { kind, note: "Reading…" }, focus);
    try {
      const panel = await this.readPanel(kind, source);
      if (!workspace || workspace.current.panel?.kind === kind) show(panel);
    } catch (error) { if (!workspace || workspace.current.panel?.kind === kind) show({ kind, note: error instanceof Error ? error.message : "Could not read this view." }); }
  }
  private async readPanel(kind: TabKind, source: ChatSource): Promise<Panel> {
    if (kind === "lots") { const read = await source.lots(); return { kind, rows: width => lotRows(read, id => this.nameOf(id), width, this.theme) }; }
    if (kind === "branches") return { kind, branches: await source.branches(), selected: 0 };
    const read = await source.context();
    return { kind, rows: width => contextRows(read, this.spent, width, this.theme) };
  }
  private nameOf(id: string): string { return clean(this.agents.get(`${this.generation}/${id}`)?.name ?? id); }
  private async branch(action: "diff" | "settle", branch: Branch): Promise<void> {
    const source = this.source, panel = this.workspace?.current.panel;
    if (!source || panel?.kind !== "branches") return;
    const name = clean(branch.name);
    try {
      if (action === "diff") {
        panel.wanted = branch.id; panel.note = `Reading the changes of ${name}…`; this.render();
        const diff = await source.diff(branch.id);
        if (panel.wanted !== branch.id) return;
        panel.diff = { ...diff, id: branch.id, name: branch.name }; panel.wanted = panel.note = undefined;
        if (this.workspace!.current.panel === panel) this.workspace!.current.panelScroll = 0;
        this.render(); return;
      }
      if (branch.running) { this.note(`${name} is still working. Its changes can be merged once it finishes.`); return; }
      // Le curseur attend sur « plus tard » : des Entrée répétés ne modifient jamais le projet.
      const choice = await this.choose({ title: `Changes of ${name}`, selected: "later", items: [{ value: "merge", label: "Merge", description: "Add them to the project" },
        { value: "later", label: "Decide later", description: "Leave them where they are" }, { value: "discard", label: "Discard", description: "Delete them for good" }] });
      if (choice !== "merge" && choice !== "discard") return;
      if (choice === "discard" && await this.choose({ title: `Discard the changes of ${name}? They cannot be recovered.`,
        items: [{ value: "keep", label: "Keep them" }, { value: "discard", label: "Discard" }] }) !== "discard") return;
      await source.settle(branch.id, choice);
      this.note(`Changes of ${name} ${choice === "merge" ? "merged" : "discarded"}`, choice === "merge" ? "done" : "closed");
      // La liste se met à jour sans rouvrir un panneau fermé ni reprendre les touches à qui écrit entre-temps.
      if (this.workspace!.current.panel?.kind === "branches") await this.openPanel("branches", false);
    } catch (error) {
      if (action === "diff" && panel.wanted !== branch.id) return;
      panel.note = error instanceof Error ? error.message : "Could not update this branch."; this.render();
    }
  }
  /** Aller à tout ce qui a un nom : commandes, agents, cellules récentes. */
  private async goTo(): Promise<void> {
    const agents = [...this.agents.values()].filter(view => !view.archived);
    const items = [...agents.length > 1 ? agents.map(view => ({ value: `/agent ${view.id}`, label: view.name, description: view.id === "main" ? "Main thread" : `Agent, ${view.status.toLowerCase()}` })) : [],
      ...(this.options.commands ?? CHAT_COMMANDS).map(({ name, description }) => ({ value: `/${name}`, label: `/${name}`, description })),
      ...this.cells.numbered().filter(cell => cell.label).slice(-20).reverse().map(cell => ({ value: `/cells ${cell.number}`, label: `Cell ${cell.number}`, description: cell.label }))];
    const command = await this.choose({ title: "Go to", filter: true, items });
    if (!command) return;
    const view = this.agents.get(this.workspace!.current.key)!;
    if (["/answer", "/steer", "/agent"].includes(command)) { view.editor?.setText(`${command} `); this.render(); }
    else this.submit(command, view, false);
  }
  private local(command: string): boolean {
    if (!this.workspace) return false;
    if (/^\/cells(?:\s|$)/.test(command)) {
      const arg = command.slice(6).trim();
      if (arg && (!/^[1-9]\d*$/.test(arg) || !Number.isSafeInteger(Number(arg)))) this.showView("Cells", "Usage: /cells or /cells N.");
      else this.showCells(arg ? Number(arg) : undefined);
    } else if (command === "/session") this.showView("Session", [this.journal ?? "Log unavailable.", `Model ${this.view("main").model}`, ...(this.saved ? [this.saved.note] : [])].join("\n"));
    else if (["/context", "/lots", "/branches"].includes(command)) void this.openPanel(command.slice(1) as TabKind);
    else if (command === "/chat") this.workspace.closePanel();
    else if (command === "/agents") this.workspace.showAgents();
    else if (/^\/agent(?:\s|$)/.test(command)) {
      const name = command.slice(6).trim().toLowerCase();
      const view = [...this.agents.values()].findLast(a => a.session === this.generation
        && ([a.id, a.name, a.key].some(n => n.toLowerCase() === name) || (a.id === "main" && name === "principal")));
      if (view) this.workspace.select(view.key); else this.showView("Agents", "Agent not found. Use /agents to choose one.");
    } else if (command === "/help") this.showView("Octave help", CHAT_HELP);
    else if (/^\/settings(?:\s|$)/.test(command)) this.settings(command.split(/\s+/).slice(1).filter(Boolean));
    else if (command === "/copy") {
      try {
        this.copy(this.workspace.copyText());
        this.note("Copied. If your terminal blocks the clipboard, select the text with the mouse.");
      } catch (error) { this.showView("Copy", error instanceof Error ? error.message : "Copy failed."); }
    } else if (/^\/vars(?:\s|$)/.test(command) && (this.agents.get(this.workspace.current.key)?.closed || this.agents.get(this.workspace.current.key)?.runtime?.usable === false)) {
      const a = this.workspace.current;
      a.panel = { kind: "vars" }; a.variableFilter = command.slice(5).trim(); a.selectedVariable = a.variableFilter || undefined;
      a.variableDetail = undefined; a.panelScroll = 0;
      a.variableNote = a.variables ? "Snapshot saved · kernel closed." : "Kernel closed. No snapshot available.";
      this.workspace.takeKeys();
    } else if (/^\/vars(?:\s|$)/.test(command) && (this.running || this.inspecting)) {
      const a = this.workspace.current;
      a.panel = { kind: "vars" }; a.variableNote = "Agent busy. Use /vars to refresh after the response.";
      this.workspace.takeKeys();
    } else return false;
    return true;
  }
  start(model: string): void {
    this.view("main").model = model; this.status(this.view("main"), this.readyStatus, false);
    if (!this.tui) this.note(`OCTAVE · ${model}\nObserved messages and actions · /cells · /vars · /help`);
    this.started = true; this.tui?.start();
    if (this.tui && !this.theme.scheme && this.theme.asksBackground) {
      const apply = ({ background }: { background?: { r: number; g: number; b: number } }) => {
        if (!background || !this.started || this.theme.scheme) return;
        this.theme.setBackground(background); this.repaint();
      };
      // Sans réponse, les teintes moyennes restent. Une réponse tardive, par une liaison lente, s'applique quand même.
      void this.tui.queryTerminalColors({ timeoutMs: 1000, onLateReply: apply }).then(apply);
    }
    this.animate();
  }
  private animate(restart = false): void {
    if (!this.started || !this.tui) return;
    const busy = this.running || [...this.agents.values()].some(a => a.active);
    if (this.timer && (!busy || restart)) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (busy && !this.timer) this.timer = setInterval(() => this.render(), this.theme.tick).unref();
  }
  /** Thème ou signes changés : les textes déjà colorés sont à refaire. */
  private repaint(): void {
    for (const view of this.agents.values()) for (const entry of view.entries) if (entry.kind === "answer" && entry.component instanceof Markdown) {
      const text = this.texts.get(entry.component);
      if (text === undefined) continue;
      const next = this.markdown(text);
      if (view.bubble === entry.component) view.bubble = next;
      entry.component = next;
    }
    this.workspace?.invalidate(); this.render();
  }
  private readonly texts = new WeakMap<Markdown, string>();
  private markdown(text: string): Markdown { const body = new Markdown(text, 0, 0, this.theme.markdown); this.texts.set(body, text); return body; }
  async *messages(): AsyncGenerator<ChatInput> {
    while (true) {
      const text = this.queue.length ? this.queue.shift()! : this.inputEnded ? undefined : await new Promise<ChatInput | undefined>(resolve => { this.pendingInput = resolve; });
      if (text === undefined) return; yield text;
    }
  }
  endInput(): void { this.inputEnded = true; this.cancelLogin?.(); this.cancelOverlay?.(); this.pendingInput?.(undefined); this.pendingInput = undefined; }
  /** Liste au-dessus du fil. `filter` ajoute une recherche ; `current` est repérée et présélectionnée, sauf si `selected` en désigne une autre. */
  /** `tab` : une seconde action sur la ligne choisie, sous la touche Tab. La liste se ferme alors sans choix.
   * `about` : un texte à lire avant de choisir, entier ; s'il dépasse l'écran, Page haut et Page bas le font défiler. */
  choose({ title, items, about, current, selected, filter = false, enter = "confirm", tab, signal }: { title: string; items: readonly Choice[]; about?: string; current?: string; selected?: string; filter?: boolean;
    enter?: string; tab?: { label: string; pick(value: string): void }; /** Ferme la liste sans choix. */ signal?: AbortSignal }): Promise<string | undefined> {
    const tui = this.tui, terminal = this.terminal;
    if (!tui || !terminal || this.inputEnded || signal?.aborted) return Promise.resolve(undefined);
    const rowsOf = items.map(({ value, label, description }) => ({ value, label: clean(label ?? value), description: [...(value === current ? ["Current"] : []), ...(description ? [clean(description)] : [])].join(" · ") }));
    const search = new Input({ prompt: "Filter: " });
    return new Promise(resolve => {
      let overlay: OverlayHandle;
      const finish = (value?: string) => {
        this.cancelOverlay = undefined;
        signal?.removeEventListener("abort", cancel);
        overlay.hide();
        resolve(value);
      };
      const cancel = () => finish();
      this.cancelOverlay = cancel;
      signal?.addEventListener("abort", cancel, { once: true });
      let list: SelectList;
      let rows = 0;
      const theme = this.theme, { symbols } = theme;
      const refresh = (value?: string) => {
        rows = terminal.rows;
        const query = search.getValue().trim().toLowerCase();
        const matches = rowsOf.filter(item => `${item.value} ${item.label} ${item.description}`.toLowerCase().includes(query));
        list = new SelectList(matches, Math.max(1, Math.min(12, rows - (filter ? 8 : 7))), theme.list, { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 44 });
        if (value) list.setSelectedIndex(Math.max(0, matches.findIndex(item => item.value === value)));
        list.onSelect = item => finish(item.value);
        list.onCancel = () => finish();
      };
      refresh(selected ?? current);
      // Étroit, les flèches se devinent : les autres touches restent entières.
      const keys = (width: number) => {
        const all = [`${symbols.up}${symbols.down} choose`, ...(hidden ? ["PgUp PgDn read"] : []), `Enter ${enter}`, ...(tab ? [`Tab ${tab.label}`] : []), "Esc close"], line = all.join(` ${symbols.dot} `);
        return visibleWidth(line) > width ? all.slice(1).join(` ${symbols.dot} `) : line;
      };
      const frame = (width: number, label: string, body: readonly string[]) => this.dialog(width, label, body, keys(width - 4));
      let top = 0, hidden = 0, room = 0, head = 1;
      const read = (inner: number): string[] => {
        // Un titre long prend plusieurs lignes : les choix descendent d'autant, et un clic doit tomber sur le bon.
        const titled = new Text(clean(title), 0, 0).render(Math.max(1, inner - 2)).length;
        head = titled + (filter ? 1 : 0);
        if (!about) return [];
        const lines = new Text(clean(about), 0, 0).render(inner);
        room = Math.max(3, terminal.rows - rowsOf.length - titled - 9);
        hidden = Math.max(0, lines.length - room);
        top = Math.min(top, hidden);
        const shown = [...lines.slice(top, top + room), ...(hidden ? [theme.muted(`Lines ${top + 1} to ${Math.min(lines.length, top + room)} of ${lines.length}`)] : []), ""];
        head += shown.length;
        return shown;
      };
      const picker: Component & Focusable = {
        capturesViewportInput: true,
        get focused() { return search.focused; },
        set focused(value: boolean) { search.focused = value; },
        invalidate() { search.invalidate(); list.invalidate(); },
        render(width: number) {
          if (terminal.rows !== rows) refresh(list.getSelectedItem()?.value);
          const inner = Math.max(1, width - 4);
          return frame(width, title, [...read(inner), ...(filter ? search.render(inner) : []), ...list.render(inner).map(line => line.includes("→ ") ? theme.raise(line.replace("→ ", `${symbols.mark} `), inner) : line)]);
        },
        handleInput: data => {
          if (hidden && (matchesKey(data, "pageUp") || matchesKey(data, "pageDown"))) top = Math.max(0, top + (matchesKey(data, "pageDown") ? 1 : -1) * Math.max(1, room - 1));
          else if ((["up", "down", "pageUp", "pageDown", "enter", "escape"] as const).some(key => matchesKey(data, key))) {
            list.handleInput(data);
          } else if (tab && matchesKey(data, "tab")) {
            const item = list.getSelectedItem();
            if (item) { tab.pick(item.value); finish(); }
          } else if (filter) {
            const query = search.getValue();
            search.handleInput(data);
            if (query !== search.getValue()) refresh();
          }
          this.render();
        },
        handleMouse: (event: TuiMouseEvent) => {
          // Devant un texte à lire, la molette le fait défiler : elle ne choisit pas de réponse.
          if (event.type === "wheel" && about) { top = Math.max(0, top + ((event.wheelDelta ?? 1) < 0 ? -1 : 1) * 3); this.render(); return { handled: true }; }
          if (event.type === "wheel") return list.handleMouse(event);
          if (event.y >= head) return list.handleMouse({ ...event, y: event.y - head });
          return { handled: true };
        },
      };
      overlay = tui.showOverlay(picker, { width: 78, margin: 1 });
    });
  }
  /** Fenêtre posée sur le fil : un titre, un contenu et les touches utiles, dans le même cadre que la saisie. */
  private dialog(width: number, title: string, body: readonly string[], keys: string): string[] {
    const { theme } = this, inner = Math.max(1, width - 4), [first, ...rest] = new Text(clean(title), 0, 0).render(Math.max(1, width - 6)) as string[];
    return [theme.edge("top", width, theme.bold((first ?? "").trimEnd())), ...[...rest.map(line => theme.bold(line)), ...body, theme.muted(keys)].map(line => theme.framed(` ${truncateToWidth(line, inner, "", true)} `, width)), theme.edge("bottom", width)].map(line => theme.plain(line));
  }
  /** `off` : description du choix « off », proposé en tête quand le modèle est facultatif. */
  chooseModel(models: readonly ModelChoice[], current: string, off?: string, selected?: string): Promise<string | undefined> {
    return this.choose({ title: "Choose a model", filter: true, current, selected,
      items: [...(off ? [{ value: "off", description: off }] : []), ...models.map(model => ({ value: `${model.provider}/${model.id}`, description: model.name }))] });
  }
  /** Saisie d'un secret : l'écran n'en montre que la longueur. Rien n'entre dans le fil, l'historique de saisie ni le journal. */
  promptSecret({ title, about, url, label = "Key", signal }: { title: string; about?: string; url?: string; label?: string; signal?: AbortSignal }): Promise<string | undefined> {
    const input = new Input();
    return this.promptLine(title, input, inner => {
      const typed = input.getValue().trim().length, { muted, symbols } = this.theme;
      return [...new Text([about, url && `Create one at ${url}`].filter(Boolean).join("\n"), 0, 0).render(inner), "",
        `${label}: ${symbols.secret.repeat(Math.min(typed, Math.max(0, inner - 21 - label.length)))}${typed ? ` ${typed} characters` : muted("hidden while you type")}`, ""];
    }, { signal });
  }
  /** Saisie d'une ligne, avec sa valeur du moment à corriger. `empty` : une ligne vide est une réponse. */
  promptText({ title, value, about, empty }: { title: string; value: string; about?: string; empty?: boolean }): Promise<string | undefined> {
    const input = new Input({ prompt: "" });
    input.setValue(clean(value));
    return this.promptLine(title, input, inner => [...(about ? [...new Text(clean(about), 0, 0).render(inner), ""] : []), ...input.render(inner), ""], { empty });
  }
  private promptLine(title: string, input: Input, body: (inner: number) => readonly string[], { empty, signal }: { empty?: boolean; signal?: AbortSignal } = {}): Promise<string | undefined> {
    return this.prompt(title, input, body, () => ["Enter save", "Ctrl+U clear", "Esc cancel"], (data, finish) => {
      if (matchesKey(data, "escape")) finish();
      else if (matchesKey(data, "enter")) { const value = input.getValue().trim(); if (value || empty) finish(value); }
      else input.handleInput(data);
    }, signal).finally(() => input.setValue(""));
  }
  /** Saisie de plusieurs lignes. Entrée va à la ligne, et un texte qui n'est plus `saved` ne se perd pas sur un seul Échap. */
  promptLong({ title, value, saved = value, about }: { title: string; value: string; saved?: string; about?: string }): Promise<string | undefined> {
    if (!this.tui) return Promise.resolve(undefined);
    const editor = this.newEditor();
    let leaving = false;
    editor.setText(clean(saved));
    const before = editor.getText();
    editor.setText(clean(value));
    return this.prompt(title, editor, inner => {
      // L'éditeur rend son texte entre deux bordures, qui disent aussi combien de lignes dépassent.
      const lines = editor.render(inner), hidden = [lines[0], lines.at(-1)].flatMap(line => /[↑↓] \d+ more/.exec(stripTerminalSequences(line ?? ""))?.[0] ?? []);
      return [...(about ? [...new Text(clean(about), 0, 0).render(inner), ""] : []), ...lines.slice(1, -1), this.theme.muted(hidden.join("  "))];
    }, () => leaving ? ["Esc again to lose your changes", "Ctrl+S save"] : ["Ctrl+S save", "Enter new line", "Esc cancel"], (data, finish) => {
      if (matchesKey(data, "escape")) { if (leaving || editor.getText() === before) finish(); else leaving = true; return; }
      leaving = false;
      if (matchesKey(data, "ctrl+s")) finish(editor.getExpandedText().trim());
      else if (matchesKey(data, "enter")) editor.insertTextAtCursor("\n");
      else editor.handleInput(data);
    });
  }
  /** Fenêtre de saisie autour d'un champ. `type` reçoit chaque touche et décide de la fin. */
  private prompt(title: string, input: Component & Focusable, body: (inner: number) => readonly string[], keys: () => string[],
    type: (data: string, finish: (value?: string) => void) => void, signal?: AbortSignal): Promise<string | undefined> {
    const tui = this.tui;
    if (!tui || this.inputEnded || signal?.aborted) return Promise.resolve(undefined);
    return new Promise(resolve => {
      let overlay: OverlayHandle;
      const finish = (value?: string) => {
        this.cancelOverlay = this.interruptOverlay = undefined;
        signal?.removeEventListener("abort", cancel);
        overlay.hide();
        resolve(value);
      };
      const cancel = () => finish();
      this.cancelOverlay = cancel;
      this.interruptOverlay = () => field.handleInput!("\x1b");
      signal?.addEventListener("abort", cancel, { once: true });
      const field: Component & Focusable = {
        capturesViewportInput: true,
        get focused() { return input.focused; },
        set focused(value: boolean) { input.focused = value; },
        invalidate() { input.invalidate(); },
        render: (width: number) => this.dialog(width, title, body(Math.max(1, width - 4)), keys().join(` ${this.theme.symbols.dot} `)),
        handleInput: data => { type(data, finish); this.render(); },
      };
      overlay = tui.showOverlay(field, { width: 78, margin: 1 });
    });
  }
  beginLogin(cancel: () => void, name = "ChatGPT"): void {
    this.cancelLogin = cancel;
    this.view("main").inputLabel = `Sign in to ${name}`;
    this.workspace?.select(this.view("main").key); this.workspace?.closePanel();
    this.beforeLogin = this.view("main").status;
    this.status(this.view("main"), `Signing in to ${name}`, true);
    this.lockEditors(); this.render();
  }
  /** Étape du tour en cours quand la connexion s'est ouverte : elle revient à l'écran après. */
  private beforeLogin = "";
  endLogin(): void {
    this.cancelLoginPrompt?.(); this.cancelLogin = undefined;
    this.loginUrl = undefined;
    this.view("main").inputLabel = undefined;
    this.view("main").inputActions = undefined;
    this.view("main").placeholder = undefined;
    this.view("main").card = undefined;
    const main = this.view("main");
    if (this.running) this.status(main, main.status.startsWith("Signing in") ? this.beforeLogin : main.status, true);
    else this.status(main, this.readyStatus, false);
    this.lockEditors(); this.render();
  }
  /**
   * La page à ouvrir, en toutes lettres : sur un serveur, le navigateur est ailleurs et le presse-papiers du terminal n'est pas garanti.
   * Elle reste à l'écran le temps de la connexion, hors du fil et du journal.
   */
  showLoginUrl(url: string, code?: string): void {
    const parsed = new URL(url);
    if (!this.cancelLogin || parsed.protocol !== "https:" || /[\x00-\x20\x7f]/.test(url)) return;
    const main = this.view("main"), remote = !this.hasBrowser();
    this.loginUrl = url;
    const { bold, muted } = this.theme, para = (text: string, width: number) => new Text(text, 1, 0).render(width) as string[];
    main.card = { from: main.entries.length, rows: width => [
      ...para(bold(code ? "1  Open this page in a browser, on any device" : remote ? "1  Open this address in a browser, on any device" : "1  Open this address in your browser"), width), "",
      // Sans marge ni cadre : une sélection à la souris reprend l'adresse seule. Chaque ligne pointe vers l'adresse entière.
      ...Array.from({ length: Math.ceil(url.length / width) }, (_, i) => hyperlink(url.slice(i * width, (i + 1) * width), url)), "",
      ...(code ? [...para(bold("2  Enter this code"), width), "", `    ${bold(clean(code))}`, "", ...para(muted("This screen moves on by itself once you confirm."), width)]
        : [...para(bold("2  Sign in there"), width), ...(remote ? [...para(muted("The last page will not load, since it points to this server. That is expected."), width),
          "", ...para(bold("3  Copy the address of that last page and paste it below"), width)] : ["", ...para(muted("This screen moves on by itself. If it does not, paste the address of the last page below."), width)])]),
    ] };
    main.inputActions = [
      ...(remote ? [] : [{ label: "Open (Ctrl+O)", run: () => void this.useLoginUrl("open") }]),
      { label: "Copy (Ctrl+Y)", run: () => void this.useLoginUrl("copy") },
    ];
    this.render();
  }
  /** Ouvrir un navigateur n'a de sens que sur la machine de la personne. */
  private hasBrowser(): boolean {
    if (this.options.openLoginUrl) return true;
    const { SSH_CONNECTION, SSH_TTY, DISPLAY, WAYLAND_DISPLAY } = process.env;
    return !SSH_CONNECTION && !SSH_TTY && (process.platform !== "linux" || !!(DISPLAY || WAYLAND_DISPLAY));
  }
  private async useLoginUrl(action: "open" | "copy"): Promise<void> {
    const url = this.loginUrl;
    if (!url) return;
    if (action === "open" && !this.hasBrowser()) { this.note("No browser on this machine. Open the address on your own device."); return; }
    try {
      const override = action === "open" ? this.options.openLoginUrl : this.options.copyLoginUrl;
      if (override) await override(url);
      else if (action === "open") {
        const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32.exe" : "xdg-open";
        const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
        await execute(command, args, { timeout: 5000 });
      } else this.copy(url);
      if (this.loginUrl === url) this.note(action === "open" ? "Link sent to browser." : "Link sent to clipboard. If it does not arrive, select the address on screen.");
    } catch {
      if (this.loginUrl === url) this.note(action === "open" ? "Browser unavailable. Press Ctrl+Y to copy the link." : "Copy failed. Press Ctrl+O to open the link.");
    }
  }
  /** Par SSH, `pbcopy` écrirait dans le presse-papiers du serveur : le terminal, lui, connaît celui de la personne. */
  private copy(text: string): void {
    if (process.platform !== "darwin" || this.theme.remote) { this.terminal?.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`); return; }
    if (spawnSync("pbcopy", [], { input: text, timeout: 1000 }).status !== 0) throw new Error("Clipboard unavailable.");
  }
  /** Dedicated transient editor: pasted callback URLs never enter chat/history or logs. */
  promptLogin(prompt: AuthPrompt, signal: AbortSignal): Promise<string> {
    if (!this.tui || !this.workspace || prompt.type === "secret") return Promise.reject(new Error("Login input unavailable."));
    signal.throwIfAborted(); prompt.signal?.throwIfAborted();
    const main = this.view("main"), previous = main.editor;
    const editor = this.loginEditor = this.newEditor();
    main.editor = editor; this.workspace.select(main.key); this.workspace.closePanel();
    main.placeholder = prompt.type === "select" ? "Type a number, then Enter" : "Paste the address here";
    // La page affichée dit déjà quoi faire : la question du fournisseur ne la répète pas.
    if (prompt.type === "select" || !main.card) this.note([prompt.message, ...(prompt.type === "select" ? prompt.options.map((o, i) => `${i + 1}. ${o.label}`) : [])].join("\n"));
    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", cancel); prompt.signal?.removeEventListener("abort", cancel);
        this.cancelLoginPrompt = undefined; this.loginEditor = undefined; main.editor = previous; this.lockEditors(); this.render();
      };
      const cancel = () => { cleanup(); reject(new Error("Login cancelled.")); };
      this.cancelLoginPrompt = cancel;
      editor.onSubmit = text => {
        if (text.trim() === "/cancel") { this.cancelLogin?.(); return; }
        if (["/exit", "/quit"].includes(text.trim())) { this.options.onInterrupt(130); return; }
        let value = text.trim();
        if (prompt.type === "select") {
          value = prompt.options[value ? Number(value) - 1 : 0]?.id ?? value;
          if (!prompt.options.some(o => o.id === value)) { editor.setText(""); return; }
        }
        cleanup(); resolve(value);
      };
      signal.addEventListener("abort", cancel, { once: true }); prompt.signal?.addEventListener("abort", cancel, { once: true });
      this.render();
    });
  }
  private render(): void { if (this.started) this.tui?.requestRender(); }
  /** Last public screen, for local diagnostics/PTY verification; never a model context. */
  screenLines(): readonly string[] { return this.tui?.getScreenLines() ?? []; }
  private noteFor(view: AgentView, text: string): void {
    if (this.tui) view.entries.push({ kind: "note", text: clean(text) });
    else this.options.output.write(`${clean(text)}\n`);
    this.render();
  }
  /** Avis de l'hôte dans le fil. `tone` ajoute le signe d'un état : à garder pour ce que la personne doit voir. */
  note(text: string, tone?: Tone): void {
    if (this.tui && tone) { this.view("main").entries.push({ kind: "note", text: clean(text), tone }); this.render(); }
    else this.noteFor(this.view("main"), text);
  }
  showJournal(id: string, directory: string, debug = false): void {
    this.journal = `[log] session=${id} directory=${directory}`;
    if (!this.tui || debug) this.note(this.journal);
  }
  showResume(data: Record<string, unknown>): void {
    const user = data.lastUser as { text: string; truncated: boolean };
    const assistant = data.lastAssistant as { text: string; truncated: boolean };
    const failed = Array.isArray(data.failed) ? data.failed.join(", ") : "";
    const main = this.view("main"), cut = ({ text, truncated }: { text: string; truncated: boolean }) => clean(text) + (truncated ? "…" : "");
    // Le dernier échange reprend sa forme dans le fil : on voit où l'on en était sans lire un compte rendu.
    if (this.tui) {
      if (user.text) { this.title ??= short(user.text, 60); main.entries.push({ kind: "user", text: cut(user) }); }
      if (assistant.text) main.entries.push({ kind: "answer", component: this.markdown(cut(assistant)) });
    }
    // Après une réponse multilignes, le bilan de restauration reste près de la saisie.
    this.note([
      ...(!this.tui && user.text ? [`Last message · ${cut(user)}`] : []),
      ...(!this.tui && assistant.text ? [`Last response · ${cut(assistant)}`] : []),
      ...(typeof data.warning === "string" ? [data.warning] : []),
      ...(typeof data.compactionArchive === "string" ? [data.compactionArchive] : []),
      ...(data.python === null ? [PYTHON_RESUME_MISSING] : failed || !this.tui ? [`Variables not restored · ${failed || "none"}`] : []),
      `Session resumed · turns ${data.turns} · variables restored ${data.restored}`,
    ].join("\n"));
  }
  /** Réponse d'un agent. `title` ne sert qu'à une remise ; ailleurs, la mise en page dit déjà qui parle. */
  private answer(label: string, text: string, view = this.view("main"), title?: string): Markdown | undefined {
    if (!this.tui) { this.options.output.write(`\n${clean(label)}\n${clean(text)}\n`); return; }
    const component = this.markdown(clean(text));
    if (title) view.entries.push({ kind: "title", text: title });
    view.entries.push({ kind: "answer", component });
    this.render(); return component;
  }
  showView(title: string, text: string): void {
    if (this.workspace) this.workspace.showPanel({ kind: "text", title: clean(title), text: clean(text) });
    else this.note(`${title}\n${text}`);
  }
  showCells(number?: number): void {
    if (this.workspace) this.workspace.showCells(number);
    else { const cell = number === undefined ? undefined : this.cells.get(number); this.note(cell ? this.cells.detail(cell) : this.cells.index()); }
  }
  settings(args: readonly string[]): void {
    const [name, value] = args, { theme } = this;
    if (!args.length && this.tui) { void this.pickSettings(); return; }
    if (args.length === 2 && name === "theme" && (value === "auto" || value === "dark" || value === "light")) theme.choice = value;
    else if (args.length === 2 && name === "symbols" && ["dots", "plain"].includes(value!)) theme.ascii = value === "plain";
    else if (args.length === 2 && name === "motion" && ["on", "off"].includes(value!)) { theme.motion = value === "on"; this.animate(true); }
    else if (args.length === 2 && name === "tools" && ["on", "off"].includes(value!)) this.toolStatus = value === "on";
    else if (args.length === 2 && name === "cells" && ["expanded", "compact"].includes(value!)) {
      if (value === "expanded") this.showCells();
      else this.workspace?.closePanel();
    } else if (args.length) { this.note("Usage: /settings theme auto|dark|light, symbols dots|plain, motion on|off, tools on|off, cells compact|expanded"); return; }
    this.repaint();
    this.note(`Display · theme ${theme.choice} · symbols ${theme.ascii ? "plain" : "dots"} · motion ${theme.motion ? "on" : "off"} · tool status ${this.toolStatus ? "on" : "off"}. For this run only.`);
  }
  /** Chaque choix s'applique à l'écran derrière la liste, qui reste ouverte jusqu'à Échap. */
  private async pickSettings(): Promise<void> {
    const { theme } = this;
    let selected: string | undefined;
    while (true) {
      const picked = selected = await this.choose({ title: "Display, for this run", selected, items: [
        { value: "theme", label: `Theme: ${theme.choice}`, description: "Match the terminal, or force dark or light" },
        { value: "symbols", label: `Symbols: ${theme.ascii ? "plain" : "dots"}`, description: "Plain uses ASCII only" },
        { value: "motion", label: `Motion: ${theme.motion ? "on" : "off"}`, description: "Off keeps the running mark still" },
        { value: "tools", label: `Cell durations: ${this.toolStatus ? "on" : "off"}`, description: "Time taken by each Python cell" },
      ] });
      if (picked === "theme") theme.choice = theme.choice === "auto" ? "dark" : theme.choice === "dark" ? "light" : "auto";
      else if (picked === "symbols") theme.ascii = !theme.ascii;
      else if (picked === "motion") { theme.motion = !theme.motion; this.animate(true); }
      else if (picked === "tools") this.toolStatus = !this.toolStatus;
      else return;
      this.repaint();
    }
  }
  setSession(session: AgentSession): void {
    this.session = session;
    const mask = this.options.maskCellText ?? ((text: string) => text);
    session.user.connect(event => this.userEvent(event.type === "question" ? { ...event, text: mask(event.text), options: event.options.map(mask) }
      : event.type === "notification" ? { ...event, text: mask(event.text) } : event), this.options.terminal);
    if (!this.options.source) this.source = sessionSource(session, this.closing.signal, mask, this.options.providerUsage);
    const main = this.view("main"); main.agent = session.agent; main.runtime = session.runtime;
    main.model = `${session.agent.state.model.provider}/${session.agent.state.model.id}`;
    main.effort = session.thinking.effectiveThinkingLevel;
    main.contextPercent = session.compaction?.occupation().percent;
    this.render();
  }
  variableTarget(): VariableTarget | undefined {
    const view = this.workspace ? this.agents.get(this.workspace.current.key) : this.view("main");
    return view?.agent && view.runtime ? { key: view.key, agent: view.agent, runtime: view.runtime } : undefined;
  }
  private requestVariable(key: string, request: PythonValueRequest): void {
    const view = this.agents.get(key);
    if (!view) return;
    if (this.options.inspectVariable) { this.options.inspectVariable(view.id, key, request); return; }
    if (this.running || this.inspecting) { view.variableNote = "Inspection unavailable while busy. Try again after the response."; this.render(); return; }
    if (!view.agent || !view.runtime?.usable) { view.variableNote = "Kernel closed. Only saved previews are available."; this.render(); return; }
    const action: ChatInput = { type: "inspect_variable", target: { key, agent: view.agent, runtime: view.runtime }, request };
    if (this.pendingInput) { const resolve = this.pendingInput; this.pendingInput = undefined; resolve(action); }
    else this.queue.push(action);
  }
  beginInspection(key: string): void { this.inspecting = true; const a = this.agents.get(key); if (a) this.status(a, "Local Python inspection", true); this.lockEditors(); this.render(); }
  endInspection(key: string): void { this.inspecting = false; const a = this.agents.get(key); if (a) this.status(a, a.runtime?.usable ? a.id === "main" ? this.readyStatus : "Ready" : "Kernel closed", false); this.lockEditors(); this.render(); }
  /** Agent affiché : la cible des commandes qui en visent un. */
  /** Nom choisi par la personne : il l'emporte sur le premier message. */
  setTitle(title: string): void { this.title = short(title, 60); this.render(); }
  heading(): string | undefined { return this.title; }
  /** Message commencé et pas encore envoyé, texte collé compris : la saisie n'en montre qu'un repère quand il est long. */
  draft(): string { return this.loginEditor ? "" : this.view("main").editor?.getExpandedText() ?? ""; }
  /** Rend un message commencé. Comme avant de partir, une question ouverte ne le prend pas pour sa réponse. */
  setDraft(text: string, agent = "main"): void {
    this.view(agent).editor?.setText(text);
    if (agent === "main" && this.workspace) this.workspace.drafting = !!text;
    this.render();
  }
  /** Les vues des workers écrivent aussi au principal, chacune avec sa propre saisie. */
  takeWorkerDrafts(): Map<string, string> {
    const drafts = new Map<string, string>();
    for (const { id, editor } of this.agents.values()) {
      if (id === "main" || !editor?.getText().trim()) continue;
      drafts.set(id, editor.getExpandedText());
      editor.setText("");
    }
    return drafts;
  }
  viewed(): { id: string; key: string } { const { id, key } = this.workspace!.current; return { id, key }; }
  /** Modèle et effort du principal, tels que le moteur les annonce. */
  setModel(model: string, effort: string): void { const main = this.view("main"); main.model = model; main.effort = effort; this.render(); }
  showVariables(snapshot: PythonVariables | undefined, key: string, note?: string, filter = ""): void {
    const a = this.agents.get(key);
    if (!a) return;
    if (snapshot) { a.variables = { data: snapshot, at: Date.now() }; a.variableDetail = undefined; a.selectedVariable = filter || undefined; }
    a.variableNote = note; a.variableFilter = filter; a.panel = { kind: "vars" }; a.panelScroll = 0;
    if (!this.tui && snapshot) this.showView("Python variables · local snapshot", snapshot.variables.map(v => `${v.name} · ${v.type} · ${v.preview}`).join("\n"));
    this.workspace?.takeKeys();
  }
  showVariableValue(value: PythonValue, key: string): void {
    const a = this.agents.get(key); if (!a) return;
    a.variableDetail = { data: value, at: Date.now() }; a.selectedChild = 0; a.variableNote = undefined; a.panel = { kind: "vars" }; a.panelScroll = 0;
    if (!this.tui) this.note(`${value.name} · ${value.type}\n${value.text ?? value.preview}\n${value.children.map(c => `${c.label} · ${c.preview}`).join("\n")}`);
    this.workspace?.takeKeys();
  }
  async captureWorkerVariables(agent: Agent, id: string, runtime: PythonRuntime, signal: AbortSignal): Promise<void> {
    const view = this.view(id);
    this.status(view, "Saving variables", true); this.render();
    try { view.variables = { data: await inspectPython({ agent, runtime }, signal), at: Date.now() }; }
    catch { view.variableNote = "Pre-shutdown snapshot unavailable."; }
    this.render();
  }
  /** Le fil et l'instantané suffisent à la vue. L'agent garderait tout son transcript, et son Python le retient aussi. */
  private release(view: AgentView): void {
    view.unsubscribe?.(); view.unsubscribe = undefined;
    view.agent = undefined; view.runtime = undefined; view.closed = true;
  }
  resetSession(): void {
    for (const a of this.agents.values()) { this.release(a); a.archived = true; this.status(a, "Session closed", false); }
    this.usage.reset(); this.questions.clear(); this.answers.clear(); this.answered.clear(); this.steered = []; this.title = undefined; this.spent = undefined; this.saved = undefined;
    this.cells.resetSession(); this.generation++; this.mainFinalText = undefined; this.readyStatus = "Ready"; this.resumeSaveFailed = false;
    this.workspace?.select(this.view("main").key);
  }
  showUserMessage(prompt: string): void {
    const text = clean(prompt), head = text.replace(/\n\[Log excerpt\]$/, "");
    this.title ??= short(prompt, 60);
    if (!this.tui) { this.options.output.write(`\nYou\n${text}\n`); return; }
    // Une consigne envoyée d'ici est déjà dans le fil : le journal confirme seulement que l'agent l'a lue.
    const known = this.steered.findIndex(entry => entry.text === text || (head !== text && entry.text.startsWith(head)));
    if (known >= 0) this.steered.splice(known, 1)[0]!.waiting = false;
    else this.view("main").entries.push({ kind: "user", text });
    this.render();
  }
  /** `startedAt` : début réel du tour, quand l'écran le rejoint en route. */
  beginTurn(prompt: string | undefined, interrupt?: () => void, startedAt = Date.now()): void {
    this.interruptTurn = interrupt; this.lastIdleInterrupt = -Infinity;
    this.turn = { startedAt, lastSignal: Date.now() }; this.cells.beginTurn(); this.steered = [];
    if (!this.options.journalUsage) this.usage.begin();
    this.mainFinalText = undefined; if (prompt !== undefined) this.showUserMessage(prompt);
    if (!this.tui) this.note("Main · request in progress");
    this.status(this.view("main"), prompt === undefined ? "Turn in progress" : "Preparing request", true); this.lockEditors(); this.render();
  }
  finishTurn(answer: string, result?: TaskResult): void {
    if (this.turn && result && artifactText(result) === this.mainFinalText) this.note([`${this.tui ? "Result" : "Main"} · ${result.status}`,
      ...(result.checks.length ? [`Checks: ${result.checks.join(", ")}`] : []), ...(result.remaining.length ? [`Remaining: ${result.remaining.join(", ")}`] : [])].join("\n"));
    else if (!this.turn || result || this.mainFinalText !== answer) this.answer(result ? "Main · handoff" : "Main", answer);
    this.readyStatus = "Ready";
    this.endTurn();
  }
  failTurn(message: string): void {
    this.note(message, /interrupted|cancelled/i.test(message) ? "closed" : "failed");
    this.endTurn();
  }
  private endTurn(): void {
    const summary = this.usage.finish(this.turn && Date.now() - this.turn.startedAt);
    if (summary && this.tui) {
      // Une ligne par tour ; le détail et le cumul restent à portée dans /context.
      const [turn, , session, input] = summary.split("\n"), took = this.turn ? Date.now() - this.turn.startedAt : 0;
      const text = turn!.replace(/ · including [\d,]+ for subagents/, "");
      this.view("main").entries.push({ kind: "summary", text: took >= 60_000 ? text.replace(/[\d.,]+ s$/, formatElapsed(took)) : text });
      this.spent = `${session}\n${input}`;
    } else if (summary) this.note(summary);
    for (const entry of this.steered) entry.waiting = false;
    this.interruptTurn = undefined;
    this.turn = undefined; this.status(this.view("main"), this.readyStatus + (this.saved?.failed ? " · Save failed" : ""), false); this.lockEditors(); this.render();
  }
  /** Coupure ou retour de la liaison avec le moteur. */
  setOffline(offline: boolean): void { this.offline = offline; this.render(); }
  resetAgentStreams(): void {
    for (const view of this.agents.values()) view.bubble = undefined;
  }
  attach(agent: Agent | ChatAgent, id: string, runtime?: PythonRuntime): void {
    const view = this.view(id); view.unsubscribe?.(); view.agent = "prompt" in agent ? agent : undefined; view.runtime = runtime;
    const { provider, id: modelId } = agent.state.model;
    view.model = provider ? `${provider}/${modelId}` : modelId;
    view.unsubscribe = agent.subscribe((event: AgentEvent | ChatAgentEvent) => this.event(id, view, event));
  }
  private event(id: string, view: AgentView, event: AgentEvent | ChatAgentEvent): void {
    if (this.turn) this.turn.lastSignal = Date.now();
    const label = id === "main" ? "Main" : `Worker ${view.name}`;
    if (!this.tui && event.type === "agent_start" && id !== "main") this.noteFor(view, `${label} · active · ${view.model}`);
    if (event.type === "message_start" && event.message.role === "assistant") view.bubble = undefined;
    if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
      const text = event.message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
      if (text && (this.tui || event.type === "message_end")) {
        if (view.bubble) { view.bubble.setText(clean(text)); this.texts.set(view.bubble, clean(text)); } else view.bubble = this.answer(label, text, view);
        this.status(view, "Responding", true);
      }
      if (event.type === "message_end") {
        if (!this.options.journalUsage) this.usage.add(event.message.usage, id, event.message.stopReason);
        if (text) { view.lastText = text; if (id === "main") this.mainFinalText = text; }
        // Le principal a répondu, et son tour reste ouvert tant que ses workers travaillent.
        if (id === "main" && event.message.stopReason === "stop" && [...this.agents.values()].some(other => other !== view && other.active && !other.archived))
          this.status(view, "Waiting for workers", true);
      }
    }
    // Les traces de cellule alimentent le fil interactif. Conserver les avis en mode ligne.
    if (event.type === "tool_execution_start") {
      view.toolCell = undefined;
      this.status(view, "Running Python", true);
      if (!this.tui && this.toolStatus) this.noteFor(view, `${label} · Python: cell running`);
    }
    if (event.type === "tool_execution_end" && this.toolStatus && (!this.tui || (event.isError && this.cells.get(view.toolCell ?? -1)?.status !== "error"))) {
      const background = this.cells.get(view.toolCell ?? -1)?.phase === "background";
      this.noteFor(view, `${label} · Python: ${background ? "cell in background" : event.isError ? "cell error (sent to agent)" : "cell finished"}`);
    }
    this.render();
  }
  readonly trace: ReplObserver = event => {
    if (event.type === "resume_saved" || event.type === "resume_checkpoint") {
      const turns = Number(event.turns) || 0;
      this.saved = { turns, failed: false, note: `Saved ${event.state === "complete" ? "" : "in part "}at turn ${turns}` };
      if (event.python !== null) this.resumeSaveFailed = false;
    }
    if (event.type === "resume_save_failed" && !event.transcriptSaved) {
      const turns = Number(event.turns) || 0;
      this.saved = { turns, failed: true, note: `Save failed. Last saved turn: ${turns}` };
    }
    if (event.type === "resume_save_failed" && !this.resumeSaveFailed) {
      this.resumeSaveFailed = true;
      this.note(event.transcriptSaved ? "Chat saved. Python variable snapshot unavailable." : "Resume snapshot unavailable.", "needs");
    }
    if (this.turn) this.turn.lastSignal = Date.now();
    this.cells.observe(event);
    const id = String(event.agentId ?? "main"), view = this.view(id);
    // À la relecture d'un journal, l'événement porte son heure ; en direct, c'est maintenant.
    const at = typeof event.at === "number" ? event.at : Date.now();
    if (id === "main" && event.type === "context_gauge" && typeof event.percent === "number") view.contextPercent = event.percent;
    if ((event.type === "compaction_finished" || event.type === "compaction_refused") && typeof event.durationMs === "number") {
      this.usage.add(event.usage, id, event.usagePartial ? "error" : event.reason);
    }
    if (id === "main" && event.type === "compaction_refused") {
      const why = event.reason === "summary_timeout" ? "timed out" : event.reason === "no_compactable_groups" ? "history too short" : "summary not published";
      this.note(`Compaction · ${why} · previous context retained`);
    }
    if (id === "main" && event.type === "compaction_finished") {
      const { before, after } = event as { before?: { percent: number }; after?: { percent: number } };
      const trigger = event.trigger === "agent" ? "agent" : event.trigger === "user" ? "user" : event.trigger === "overflow" ? "overflow" : "safety net";
      if (before && after) {
        view.contextPercent = after.percent;
        this.note(`Compaction · ${trigger} · ${before.percent}% → ${after.percent}%`);
      }
    }
    if (event.type === "agent_created" || event.type === "agent_configured") {
      view.model = String(event.model); view.effort = String(event.effectiveThinkingLevel);
    }
    if (event.type === "model_input") {
      this.status(view, "Thinking", true);
      if (id === "main") for (const entry of this.steered) entry.waiting = false;
    }
    if (event.type === "model_retry") {
      this.status(view, `Retry ${Number(event.attempt)}/${Number(event.maxRetries)} in ${Math.ceil(Number(event.delayMs) / 1000)} s · ${failureLabel({ category: event.category as FailureCategory, status: typeof event.status === "number" ? event.status : undefined })}`, true);
    }
    if (event.type === "cell_start") {
      const c = this.cells.list().findLast(c => c.runtime === view.key && c.cellId === event.cellId);
      if (c) view.toolCell = c.number;
      if (c?.number && this.tui) view.entries.push({ kind: "cell", cell: c.number });
      this.status(view, "Running Python", true);
    }
    if (event.type === "runtime_event") {
      const e = event.event as { event?: string; data?: { type?: string } } | undefined;
      if (e?.event === "host_request" && /^(task\.(run|wait|collect)|rlm\.(collect|wait))$/.test(e.data?.type ?? "")) this.status(view, "Waiting for workers", true);
    }
    if (event.type === "child_admitted") {
      view.name = String(event.name); view.model = String(event.model); view.objective = String(event.objective); this.status(view, "Starting", true); view.since = at;
      if (this.tui) {
        this.view("main").entries.push({ kind: "worker", name: view.name, text: "Delegated to", right: shortModel(view.model), key: view.key });
        view.entries.push({ kind: "title", text: "Task" }, { kind: "user", text: clean(view.objective) });
      } else {
        this.note(`Delegating → ${event.name} · ${event.model}\n${short(view.objective)}`);
        this.noteFor(view, `Task received\n${view.objective}`);
      }
    }
    if (event.type === "task_finished") view.result = event.result as TaskResult | undefined;
    if (event.type === "worker_inspection_error") view.variableNote = "Pre-shutdown snapshot unavailable.";
    if (event.type === "agent_settled" && id !== "main") {
      const result = view.result, body = result && artifactText(result), done = event.status === "done", cancelled = event.status === "cancelled";
      if (this.tui) {
        const word = done ? result && result.status !== "done" ? `finished ${this.theme.symbols.dot} ${result.status}` : "finished" : cancelled ? "was cancelled" : "failed";
        this.view("main").entries.push({ kind: "worker", name: view.name, text: word, tone: done ? "done" : cancelled ? "closed" : "failed", right: at - view.since >= 1000 ? formatElapsed(at - view.since) : "", key: view.key,
          ...(body ? { detail: short(body, 240) } : {}) });
      } else this.noteFor(view, `Worker ${view.name} · ${done ? `result received${result ? ` · ${result.status}` : ""}` : cancelled ? "cancelled" : "failed"}`);
      if (result) {
        if (body !== view.lastText) this.answer(`Handoff from ${view.name}`, body!, view, "Handoff to Main");
        if (result.remaining.length) this.noteFor(view, `Remaining (${view.name}): ${result.remaining.join(", ")}`);
      }
      this.status(view, event.status === "done" ? "Finished" : event.status === "cancelled" ? "Cancelled" : "Error", false);
      this.release(view);
    }
    if (event.type === "turn_settled" || (event.type === "agent_settled" && id === "main")) this.status(view, this.readyStatus, false);
    this.render();
  };
  close(): void {
    this.endInput(); this.closing.abort(); clearInterval(this.timer); this.timer = undefined; this.cells.close(); this.interruptTurn = undefined; this.turn = undefined;
    for (const view of this.agents.values()) { view.unsubscribe?.(); view.unsubscribe = undefined; view.active = false; }
    if (this.started) this.tui?.stop(); this.started = false;
  }
}
function artifactText(result: TaskResult): string {
  const a = result.artifact;
  const body = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>).answer ?? (a as Record<string, unknown>).source ?? a : a;
  return typeof body === "string" ? body : JSON.stringify(body, null, 2);
}
