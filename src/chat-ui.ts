import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, AuthPrompt } from "@earendil-works/pi-ai";
import { Editor, Input, SelectList, Markdown, ProcessTerminal, Text, TuiAltScreen, CombinedAutocompleteProvider, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { Component, Focusable, MarkdownTheme, Terminal, OverlayHandle, TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Writable } from "node:stream";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import type { ReplObserver } from "./repl-tool.ts";
import type { TaskResult } from "./task-result.ts";
import type { AgentSession } from "./session.ts";
import type { PythonRuntime } from "./python-runtime.ts";
import type { PythonVariables, PythonValue, PythonValueRequest } from "./chat-python.ts";
import { inspectPython } from "./chat-python.ts";
import { parseAnswer, renderUserEvent } from "./user-channel.ts";
import { ChatCells, terminalText } from "./chat-cells.ts";
import { ChatUsage } from "./chat-usage.ts";
import { ChatLayout } from "./chat-layout.ts";
import type { WorkspaceAgent } from "./chat-layout.ts";
import { CHAT_COMMANDS, CHAT_HELP } from "./chat-commands.ts";
import { EFFORT_LEVELS, LOGIN_PROVIDERS } from "./models.ts";
import { failureLabel } from "./model-retry.ts";
import type { FailureCategory } from "./model-retry.ts";
import { PYTHON_RESUME_MISSING } from "./resume-notice.ts";

const clean = terminalText;
const short = (s: string, n = 160) => { const t = clean(s).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
const style = (n: number) => (s: string) => `\x1b[${n}m${s}\x1b[0m`;
const muted = style(90), bold = style(1);
const execute = promisify(execFile);
const selectionTheme = { selectedPrefix: bold, selectedText: bold, description: muted, scrollInfo: muted,
  noMatch: () => muted("No matching models") };
const theme: MarkdownTheme = { heading: bold, link: bold, linkUrl: muted, code: s => s, codeBlock: s => s, codeBlockBorder: muted,
  quote: muted, quoteBorder: muted, hr: muted, listBullet: muted, bold, italic: style(3), strikethrough: style(9), underline: style(4) };
interface AgentView extends WorkspaceAgent {
  toolCell?: number; closed?: boolean;
  unsubscribe?: () => void; agent?: Agent; runtime?: PythonRuntime; bubble?: Markdown; lastText?: string; result?: TaskResult;
}
type ModelChoice = { provider: string; id: string; name: string };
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
  models?: () => readonly ModelChoice[];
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
  private savedStatus = "";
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
  private cancelModelPicker?: () => void;
  private readonly terminal?: Terminal;

  constructor(options: ChatUIOptions) {
    this.options = options;
    this.cells = new ChatCells(options.maskCellText);
    this.usage = options.journalUsage ?? new ChatUsage();
    if (options.terminal) {
      const terminal = options.terminalAdapter ?? new ProcessTerminal();
      this.terminal = terminal;
      this.tui = new TuiAltScreen(terminal, true, undefined, { mouse: true });
      this.view("main");
      this.workspace = new ChatLayout({ agents: () => [...this.agents.values()], rows: () => terminal.rows,
        redraw: () => this.render(), busy: () => this.running || this.inspecting, turn: () => this.turn,
        cells: this.cells, showTools: () => this.toolStatus, supportsVars: (options.commands ?? CHAT_COMMANDS).some(c => c.name === "vars"),
        inspect: (key, request) => this.requestVariable(key, request) });
      this.tui.setLayoutRoot(this.workspace); this.tui.setFocus(this.workspace);
      this.tui.addInputListener(data => {
        if (!this.cancelLogin && !this.cancelModelPicker && matchesKey(data, "f1")) {
          if (!this.options.onCommand?.("/help")) this.local("/help");
          return { consume: true };
        }
        if (matchesKey(data, "ctrl+c")) { this.handleInterrupt(); return { consume: true }; }
        if (this.loginUrl && matchesKey(data, "ctrl+o")) { void this.useLoginUrl("open"); return { consume: true }; }
        if (this.loginUrl && matchesKey(data, "ctrl+y")) { void this.useLoginUrl("copy"); return { consume: true }; }
        if (matchesKey(data, "ctrl+o") && !this.cancelLogin && !this.cancelModelPicker) { this.showCells(); return { consume: true }; }
        if (this.cancelLogin && matchesKey(data, "escape")) { this.cancelLogin(); return { consume: true }; }
        if (matchesKey(data, "ctrl+d") && !this.cancelModelPicker && !this.workspace!.current.editor?.getText()) { this.endInput(); return { consume: true }; }
        if (this.loginEditor) { this.loginEditor.handleInput(data); this.render(); return { consume: true }; }
        return undefined;
      });
    }
  }
  handleInterrupt(): boolean {
    if (!this.tui || !this.started) return false;
    if (this.cancelLogin) { this.cancelLogin(); return true; }
    if (this.cancelModelPicker) { this.cancelModelPicker(); return true; }
    if (this.running) this.interruptTurn?.();
    else if (!this.options.interruptPendingTurn?.()) {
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
        since: Date.now(), archived: false, entries: [], channel: 0, inspectorScroll: 0, chatScroll: 0, variableFilter: "" };
      this.agents.set(key, view);
      if (this.tui) {
        const editor = view.editor = new Editor(this.tui, { borderColor: muted, selectList: {
          selectedPrefix: bold, selectedText: bold, description: muted, scrollInfo: muted, noMatch: muted } }, { paddingX: 1, autocompleteMaxVisible: 4 });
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
  private status(view: AgentView, status: string, active: boolean): void {
    if (view.status !== status || view.active !== active) view.since = Date.now();
    view.status = status; view.active = active;
  }
  setReadyStatus(status: string): void {
    this.readyStatus = status; this.status(this.view("main"), status, false); this.render();
  }
  private lockEditors(): void {
    for (const a of this.agents.values()) if (a.editor && a.editor !== this.loginEditor) a.editor.disableSubmit = (this.running || this.inspecting || !!this.cancelLogin) && !a.editor.getText().trimStart().startsWith("/");
  }
  private submit(text: string, view: AgentView): void {
    if (this.cancelLogin) {
      if (text.trim() === "/cancel") this.cancelLogin();
      else if (["/exit", "/quit"].includes(text.trim())) this.options.onInterrupt(130);
      return;
    }
    const command = text.trim();
    if (/^\/answer(?:\s|$)/.test(command)) {
      try {
        if (this.options.onCommand?.(command)) return;
        const { question, text: value } = parseAnswer(command);
        if (!this.session) throw new Error("Session unavailable.");
        this.session.user.answer(question, value);
      } catch (error) {
        view.editor?.setText(text);
        this.note(error instanceof Error ? error.message : "Answer rejected.");
      }
      return;
    }
    view.editor?.addToHistory(text);
    if (command.startsWith("/") && this.options.onCommand?.(command)) return;
    if (/^\/steer(?:\s|$)/.test(command)) {
      const correction = command.slice(6).trim();
      try {
        if (!this.session) throw new Error("Session unavailable.");
        this.session.steer(correction);
        this.showUserMessage(correction);
        this.note("Steering queued for the next decision.");
      } catch (error) {
        view.editor?.setText(text);
        this.note(error instanceof Error ? error.message : "Steering rejected.");
      }
      return;
    }
    if (this.local(command)) return;
    if (this.running || this.inspecting) {
      if (["/exit", "/quit"].includes(command)) this.options.onInterrupt(130);
      else { view.editor?.setText(text); this.note("Wait for the response before sending. You can still use /cells and /vars."); }
      return;
    }
    if (command && !command.startsWith("/")) {
      this.workspace?.select(this.view("main").key);
      this.workspace?.follow();
    }
    if (this.pendingInput) { const resolve = this.pendingInput; this.pendingInput = undefined; resolve(text); }
    else this.queue.push(text);
  }
  private local(command: string): boolean {
    if (!this.workspace) return false;
    if (/^\/cells(?:\s|$)/.test(command)) {
      const arg = command.slice(6).trim();
      if (arg && (!/^[1-9]\d*$/.test(arg) || !Number.isSafeInteger(Number(arg)))) this.showView("Cells", "Usage: /cells or /cells N.");
      else this.showCells(arg ? Number(arg) : undefined);
    } else if (command === "/session") this.showView("Local session", this.journal ?? "Log unavailable.");
    else if (command === "/chat") this.workspace.closePanel();
    else if (command === "/agents") this.workspace.showAgents();
    else if (/^\/agent(?:\s|$)/.test(command)) {
      const name = command.slice(6).trim().toLowerCase();
      const view = [...this.agents.values()].findLast(a => a.session === this.generation
        && ([a.id, a.name, a.key].some(n => n.toLowerCase() === name) || (a.id === "main" && name === "principal")));
      if (view) this.workspace.select(view.key); else this.showView("Agents", "Agent not found. Use /agents to open the tree.");
    } else if (command === "/help") this.showView("Octave help", CHAT_HELP);
    else if (/^\/settings(?:\s|$)/.test(command)) this.settings(command.split(/\s+/).slice(1));
    else if (command === "/copy") {
      try {
        const text = this.workspace.copyText();
        if (process.platform !== "darwin") throw new Error("Use the terminal selection to copy on this system.");
        const result = spawnSync("pbcopy", [], { input: text, timeout: 1000 });
        if (result.status !== 0) throw new Error("Clipboard unavailable.");
        this.note("Selected channel copied.");
      } catch (error) { this.showView("Copy", error instanceof Error ? error.message : "Copy failed."); }
    } else if (/^\/vars(?:\s|$)/.test(command) && (this.agents.get(this.workspace.current.key)?.closed || this.agents.get(this.workspace.current.key)?.runtime?.usable === false)) {
      const a = this.workspace.current;
      a.panel = { kind: "vars" }; a.variableFilter = command.slice(5).trim(); a.selectedVariable = a.variableFilter || undefined;
      a.variableDetail = undefined; a.inspectorScroll = 0;
      a.variableNote = a.variables ? "Snapshot saved · kernel closed." : "Kernel closed. No snapshot available.";
      this.render();
    } else if (/^\/vars(?:\s|$)/.test(command) && (this.running || this.inspecting)) {
      const a = this.workspace.current;
      a.panel = { kind: "vars" }; a.variableNote = "Agent busy. Use /vars to refresh after the response.";
      this.render();
    } else return false;
    return true;
  }
  start(model: string): void {
    this.view("main").model = model; this.status(this.view("main"), this.readyStatus, false);
    if (!this.tui) this.note(`OCTAVE · ${model}\nObserved messages and actions · /cells · /vars · /help`);
    this.started = true; this.tui?.start();
    this.timer = setInterval(() => { if (this.running || [...this.agents.values()].some(a => a.active)) this.render(); }, 120);
    this.timer.unref();
  }
  async *messages(): AsyncGenerator<ChatInput> {
    while (true) {
      const text = this.queue.length ? this.queue.shift()! : this.inputEnded ? undefined : await new Promise<ChatInput | undefined>(resolve => { this.pendingInput = resolve; });
      if (text === undefined) return; yield text;
    }
  }
  endInput(): void { this.inputEnded = true; this.cancelLogin?.(); this.cancelModelPicker?.(); this.pendingInput?.(undefined); this.pendingInput = undefined; }
  /** `off` : description du choix « off », proposé en tête quand le modèle est facultatif. */
  chooseModel(models: readonly ModelChoice[], current: string, off?: string): Promise<string | undefined> {
    const tui = this.tui, terminal = this.terminal;
    if (!tui || !terminal || this.inputEnded) return Promise.resolve(undefined);
    const items = [...(off ? [{ value: "off", name: off }] : []), ...models.map(model => ({ value: `${model.provider}/${model.id}`, name: model.name }))]
      .map(({ value, name }) => ({ value, label: value, description: value === current ? `Current · ${name}` : name }));
    const search = new Input({ prompt: "Filter: " });
    return new Promise(resolve => {
      let overlay: OverlayHandle;
      const finish = (value?: string) => {
        this.cancelModelPicker = undefined;
        overlay.hide();
        resolve(value);
      };
      this.cancelModelPicker = () => finish();
      let list: SelectList;
      let rows = 0;
      const refresh = (selected?: string) => {
        rows = terminal.rows;
        const query = search.getValue().trim().toLowerCase();
        const matches = items.filter(item => `${item.value} ${item.description}`.toLowerCase().includes(query));
        list = new SelectList(matches, Math.max(1, Math.min(10, rows - 6)), selectionTheme, { maxPrimaryColumnWidth: 56 });
        if (selected) list.setSelectedIndex(matches.findIndex(item => item.value === selected));
        list.onSelect = item => finish(item.value);
        list.onCancel = () => finish();
      };
      refresh(current);
      const picker: Component & Focusable = {
        capturesViewportInput: true,
        get focused() { return search.focused; },
        set focused(value: boolean) { search.focused = value; },
        invalidate() { search.invalidate(); list.invalidate(); },
        render(width: number) {
          if (terminal.rows !== rows) refresh(list.getSelectedItem()?.value);
          return [bold("Choose a model"), ...search.render(width), ...list.render(width), muted("↑↓ Select · Enter Confirm · Esc Close")]
            .map(line => truncateToWidth(line, width, "", true));
        },
        handleInput: data => {
          if ((["up", "down", "pageUp", "pageDown", "enter", "escape"] as const).some(key => matchesKey(data, key))) {
            list.handleInput(data);
          } else {
            const query = search.getValue();
            search.handleInput(data);
            if (query !== search.getValue()) refresh();
          }
          this.render();
        },
        handleMouse(event: TuiMouseEvent) {
          if (event.type === "wheel") return list.handleMouse(event);
          if (event.y >= 2) return list.handleMouse({ ...event, y: event.y - 2 });
          return { handled: true };
        },
      };
      overlay = tui.showOverlay(picker, { width: 76, margin: 1 });
    });
  }
  beginLogin(cancel: () => void, name = "ChatGPT"): void {
    this.cancelLogin = cancel;
    this.view("main").inputLabel = `${name} login · temporary input`;
    this.workspace?.select(this.view("main").key); this.workspace?.closePanel();
    this.status(this.view("main"), `${name} login · Esc to cancel`, true);
    this.lockEditors(); this.render();
  }
  endLogin(): void {
    this.cancelLoginPrompt?.(); this.cancelLogin = undefined;
    this.loginUrl = undefined;
    this.view("main").inputLabel = undefined;
    this.view("main").inputActions = undefined;
    this.status(this.view("main"), this.readyStatus, false); this.lockEditors(); this.render();
  }
  showLoginUrl(url: string): void {
    const parsed = new URL(url);
    if (!this.cancelLogin || parsed.protocol !== "https:" || /[\x00-\x20\x7f]/.test(url)) return;
    this.loginUrl = url;
    this.view("main").inputActions = [
      { label: "Open (Ctrl+O)", run: () => void this.useLoginUrl("open") },
      { label: "Copy (Ctrl+Y)", run: () => void this.useLoginUrl("copy") },
    ];
    this.render();
  }
  private async useLoginUrl(action: "open" | "copy"): Promise<void> {
    const url = this.loginUrl;
    if (!url) return;
    try {
      const override = action === "open" ? this.options.openLoginUrl : this.options.copyLoginUrl;
      if (override) await override(url);
      else if (action === "open") {
        const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32.exe" : "xdg-open";
        const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
        await execute(command, args, { timeout: 5000 });
      } else if (process.platform === "darwin" && !process.env.SSH_CONNECTION) {
        const result = spawnSync("pbcopy", [], { input: url, timeout: 1000 });
        if (result.status !== 0) throw new Error("Clipboard unavailable.");
      } else {
        this.terminal?.write(`\x1b]52;c;${Buffer.from(url).toString("base64")}\x07`);
      }
      if (this.loginUrl === url) this.note(action === "open" ? "Link sent to browser." : "Link sent to clipboard.");
    } catch {
      if (this.loginUrl === url) this.note(action === "open" ? "Browser unavailable. Press Ctrl+Y to copy the link." : "Copy failed. Press Ctrl+O to open the link.");
    }
  }
  /** Dedicated transient editor: pasted callback URLs never enter chat/history or logs. */
  promptLogin(prompt: AuthPrompt, signal: AbortSignal): Promise<string> {
    if (!this.tui || !this.workspace || prompt.type === "secret") return Promise.reject(new Error("Login input unavailable."));
    signal.throwIfAborted(); prompt.signal?.throwIfAborted();
    const main = this.view("main"), previous = main.editor;
    const editor = this.loginEditor = new Editor(this.tui, { borderColor: muted, selectList: {
      selectedPrefix: bold, selectedText: bold, description: muted, scrollInfo: muted, noMatch: muted } });
    main.editor = editor; this.workspace.select(main.key); this.workspace.closePanel();
    this.note([prompt.message, ...(prompt.type === "select" ? prompt.options.map((o, i) => `${i + 1}. ${o.label}`) : []),
      prompt.type === "select" ? "Type a number and press Enter (blank selects the first option). Press Esc to cancel." : "Press Ctrl+O to open the browser. Paste the callback URL here if needed. Press Esc to cancel."].join("\n"));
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
    if (this.tui) view.entries.push({ component: new Text(muted(clean(text)), 0, 0) });
    else this.options.output.write(`${clean(text)}\n`);
    this.render();
  }
  note(text: string): void { this.noteFor(this.view("main"), text); }
  showJournal(id: string, directory: string, debug = false): void {
    this.journal = `[log] session=${id} directory=${directory}`;
    this.note(this.tui && !debug ? `Session ${id.slice(0, 8)} · /session for the log` : this.journal);
  }
  showResume(data: Record<string, unknown>): void {
    const user = data.lastUser as { text: string; truncated: boolean };
    const assistant = data.lastAssistant as { text: string; truncated: boolean };
    const failed = Array.isArray(data.failed) ? data.failed.join(", ") : "";
    // Après une réponse multilignes, le bilan de restauration reste près de la saisie.
    this.note([
      ...(user.text ? [`Last message · ${user.text}${user.truncated ? "…" : ""}`] : []),
      ...(assistant.text ? [`Last response · ${assistant.text}${assistant.truncated ? "…" : ""}`] : []),
      ...(typeof data.warning === "string" ? [data.warning] : []),
      ...(typeof data.compactionArchive === "string" ? [data.compactionArchive] : []),
      data.python === null ? PYTHON_RESUME_MISSING : `Variables not restored · ${failed || "none"}`,
      `Session resumed · turns ${data.turns} · variables restored ${data.restored}`,
    ].join("\n"));
  }
  private answer(label: string, text: string, view = this.view("main")): Markdown | undefined {
    if (!this.tui) { this.options.output.write(`\n${clean(label)}\n${clean(text)}\n`); return; }
    const body = new Markdown(clean(text), 0, 0, theme);
    view.entries.push({ component: new Text("\n" + bold(clean(label)), 0, 0) }, { component: body });
    this.render(); return body;
  }
  showView(title: string, text: string): void {
    if (this.workspace) { this.workspace.current.panel = { kind: "text", title: clean(title), text: clean(text) }; this.workspace.current.inspectorScroll = 0; this.render(); }
    else this.note(`${title}\n${text}`);
  }
  showCells(number?: number): void {
    if (this.workspace) this.workspace.showCells(number);
    else { const cell = number === undefined ? undefined : this.cells.get(number); this.note(cell ? this.cells.detail(cell) : this.cells.index()); }
  }
  settings(args: readonly string[]): void {
    if (args[0] === "tools" && ["on", "off"].includes(args[1] ?? "") && args.length === 2) this.toolStatus = args[1] === "on";
    else if (args[0] === "cells" && ["expanded", "compact"].includes(args[1] ?? "") && args.length === 2) {
      if (args[1] === "expanded") this.showCells();
      else this.workspace?.closePanel();
    } else if (args.length) { this.note("Usage: /settings cells compact|expanded or /settings tools on|off"); return; }
    this.note(`Local display · tool status ${this.toolStatus ? "on" : "off"}. Model, effort and budget unchanged.`);
  }
  setSession(session: AgentSession): void {
    this.session = session;
    session.user.connect(event => {
      const message = renderUserEvent(event);
      this.note(this.options.maskCellText?.(message) ?? message);
    }, this.options.terminal);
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
    if (this.running || this.inspecting) { view.variableNote = "Inspection unavailable while busy. Try again after the response."; this.render(); return; }
    if (!view.agent || !view.runtime?.usable) { view.variableNote = "Kernel closed. Only saved previews are available."; this.render(); return; }
    const action: ChatInput = { type: "inspect_variable", target: { key, agent: view.agent, runtime: view.runtime }, request };
    if (this.pendingInput) { const resolve = this.pendingInput; this.pendingInput = undefined; resolve(action); }
    else this.queue.push(action);
  }
  beginInspection(key: string): void { this.inspecting = true; const a = this.agents.get(key); if (a) this.status(a, "Local Python inspection", true); this.lockEditors(); this.render(); }
  endInspection(key: string): void { this.inspecting = false; const a = this.agents.get(key); if (a) this.status(a, a.runtime?.usable ? a.id === "main" ? this.readyStatus : "Ready" : "Kernel closed", false); this.lockEditors(); this.render(); }
  showVariables(snapshot: PythonVariables | undefined, key: string, note?: string, filter = ""): void {
    const a = this.agents.get(key);
    if (!a) return;
    if (snapshot) { a.variables = { data: snapshot, at: Date.now() }; a.variableDetail = undefined; a.selectedVariable = filter || undefined; }
    a.variableNote = note; a.variableFilter = filter; a.panel = { kind: "vars" }; a.inspectorScroll = 0;
    if (!this.tui && snapshot) this.showView("Python variables · local snapshot", snapshot.variables.map(v => `${v.name} · ${v.type} · ${v.preview}`).join("\n"));
    this.render();
  }
  showVariableValue(value: PythonValue, key: string): void {
    const a = this.agents.get(key); if (!a) return;
    a.variableDetail = { data: value, at: Date.now() }; a.selectedChild = 0; a.variableNote = undefined; a.panel = { kind: "vars" }; a.inspectorScroll = 0;
    if (!this.tui) this.note(`${value.name} · ${value.type}\n${value.text ?? value.preview}\n${value.children.map(c => `${c.label} · ${c.preview}`).join("\n")}`);
    this.render();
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
    this.usage.reset();
    this.cells.resetSession(); this.generation++; this.mainFinalText = undefined; this.readyStatus = "Ready"; this.savedStatus = ""; this.resumeSaveFailed = false;
    this.workspace?.select(this.view("main").key);
  }
  showUserMessage(prompt: string): void { this.answer("You", prompt); }
  beginTurn(prompt: string | undefined, interrupt?: () => void): void {
    this.interruptTurn = interrupt; this.lastIdleInterrupt = -Infinity;
    const now = Date.now();
    this.turn = { startedAt: now, lastSignal: now }; this.cells.beginTurn();
    if (!this.options.journalUsage) this.usage.begin();
    this.mainFinalText = undefined; if (prompt !== undefined) this.showUserMessage(prompt);
    if (!this.tui || this.options.onCommand) this.note("Main · request in progress");
    this.status(this.view("main"), prompt === undefined ? "Turn in progress" : "Preparing request", true); this.lockEditors(); this.render();
  }
  finishTurn(answer: string, result?: TaskResult): void {
    if (this.turn && result && artifactText(result) === this.mainFinalText) this.note([`Main · ${result.status}`,
      ...(result.checks.length ? [`Checks: ${result.checks.join(", ")}`] : []), ...(result.remaining.length ? [`Remaining: ${result.remaining.join(", ")}`] : [])].join("\n"));
    else if (!this.turn || result || this.mainFinalText !== answer) this.answer(result ? "Main · handoff" : "Main", answer);
    this.readyStatus = "Ready";
    this.endTurn();
  }
  failTurn(message: string): void {
    this.note(message);
    this.endTurn();
  }
  private endTurn(): void {
    const summary = this.usage.finish(this.turn && Date.now() - this.turn.startedAt);
    if (summary) this.note(summary);
    this.interruptTurn = undefined;
    this.turn = undefined; this.status(this.view("main"), this.readyStatus + this.savedStatus, false); this.lockEditors(); this.render();
  }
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
    if (event.type === "agent_start" && id !== "main") this.noteFor(view, `${label} · active · ${view.model}`);
    if (event.type === "message_start" && event.message.role === "assistant") view.bubble = undefined;
    if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
      const text = event.message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
      if (text && (this.tui || event.type === "message_end")) {
        if (view.bubble) view.bubble.setText(clean(text)); else view.bubble = this.answer(label, text, view);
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
      this.savedStatus = ` · Save ${event.state === "complete" ? "complete" : "partial"} · turn ${Number(event.turns) || 0}`;
      if (event.python !== null) this.resumeSaveFailed = false;
    }
    if (event.type === "resume_save_failed" && !event.transcriptSaved) {
      this.savedStatus = ` · Save failed · last saved turn ${Number(event.turns) || 0}`;
    }
    if (event.type === "resume_save_failed" && !this.resumeSaveFailed) {
      this.resumeSaveFailed = true;
      this.note(event.transcriptSaved ? "Chat saved. Python variable snapshot unavailable." : "Resume snapshot unavailable.");
    }
    if (this.turn) this.turn.lastSignal = Date.now();
    this.cells.observe(event);
    const id = String(event.agentId ?? "main"), view = this.view(id);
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
    if (event.type === "model_input") this.status(view, "Thinking", true);
    if (event.type === "model_retry") {
      this.status(view, `Retry ${Number(event.attempt)}/${Number(event.maxRetries)} in ${Math.ceil(Number(event.delayMs) / 1000)} s · ${failureLabel({ category: event.category as FailureCategory, status: typeof event.status === "number" ? event.status : undefined })}`, true);
    }
    if (event.type === "cell_start") {
      const c = this.cells.list().findLast(c => c.runtime === view.key && c.cellId === event.cellId);
      if (c) view.toolCell = c.number;
      if (c && this.tui && c.phase !== "bootstrap" && !c.phase.startsWith("inspection")) {
        view.entries.push({ cell: c.number });
      }
      this.status(view, "Running Python", true);
    }
    if (event.type === "runtime_event") {
      const e = event.event as { event?: string; data?: { type?: string } } | undefined;
      if (e?.event === "host_request" && /^(task\.(run|wait|collect)|rlm\.(collect|wait))$/.test(e.data?.type ?? "")) this.status(view, "Waiting for workers", true);
    }
    if (event.type === "child_admitted") {
      view.name = String(event.name); view.model = String(event.model); this.status(view, "Starting", true);
      this.note(`Delegating → ${event.name} · ${event.model}\n${short(String(event.objective))}`);
      this.noteFor(view, `Task received\n${String(event.objective)}`);
    }
    if (event.type === "task_finished") view.result = event.result as TaskResult | undefined;
    if (event.type === "worker_inspection_error") view.variableNote = "Pre-shutdown snapshot unavailable.";
    if (event.type === "agent_settled" && id !== "main") {
      const result = view.result, status = event.status === "done" ? `result received${result ? ` · ${result.status}` : ""}` : event.status === "cancelled" ? "cancelled" : "failed";
      this.noteFor(view, `Worker ${view.name} · ${status}`);
      if (this.tui) this.note(`Worker ${view.name} · ${status} · /agent ${view.name}`);
      if (result) {
        const body = artifactText(result);
        if (body !== view.lastText) this.answer(`Handoff from ${view.name}`, body, view);
        if (result.remaining.length) this.noteFor(view, `Remaining (${view.name}): ${result.remaining.join(", ")}`);
      }
      this.status(view, event.status === "done" ? "Finished" : event.status === "cancelled" ? "Cancelled" : "Error", false);
      this.release(view);
    }
    if (event.type === "turn_settled" || (event.type === "agent_settled" && id === "main")) this.status(view, this.readyStatus, false);
    this.render();
  };
  close(): void {
    this.endInput(); clearInterval(this.timer); this.cells.close(); this.interruptTurn = undefined; this.turn = undefined;
    for (const view of this.agents.values()) { view.unsubscribe?.(); view.unsubscribe = undefined; view.active = false; }
    if (this.started) this.tui?.stop(); this.started = false;
  }
}
function artifactText(result: TaskResult): string {
  const a = result.artifact;
  const body = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>).answer ?? (a as Record<string, unknown>).source ?? a : a;
  return typeof body === "string" ? body : JSON.stringify(body, null, 2);
}
