import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import { Container, Editor, Markdown, ProcessTerminal, Text, TuiMainScreen, CombinedAutocompleteProvider, matchesKey } from "@earendil-works/pi-tui";
import type { MarkdownTheme, Terminal } from "@earendil-works/pi-tui";
import type { Writable } from "node:stream";
import type { ReplObserver } from "./repl-tool.ts";
import type { TaskResult } from "./task-result.ts";
import { ChatCells, terminalText } from "./chat-cells.ts";
import { ChatPanel } from "./chat-panel.ts";
import type { PanelContent } from "./chat-panel.ts";
import { CHAT_COMMANDS } from "./chat-commands.ts";

const clean = terminalText;
const short = (text: string, limit = 160) => {
  const line = clean(text).replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
};
const style = (code: number) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const accent = style(36), muted = style(90), bold = style(1);
const theme: MarkdownTheme = {
  heading: bold, link: accent, linkUrl: muted, code: accent, codeBlock: text => text, codeBlockBorder: muted,
  quote: muted, quoteBorder: muted, hr: muted, listBullet: accent, bold, italic: style(3), strikethrough: style(9), underline: style(4),
};

interface AgentView {
  name: string;
  model: string;
  unsubscribe?: () => void;
  bubble?: Markdown;
  lastText?: string;
  result?: TaskResult;
}
export interface ChatUIOptions {
  output: Writable;
  terminal: boolean;
  onInterrupt: () => void;
  /** Test seam uses the public Pi terminal interface, without a model transport. */
  terminalAdapter?: Terminal;
}

/** Projects public agent events and bounded host cell copies, never private reasoning/protocol. */
export class ChatUI {
  readonly cells = new ChatCells();
  private cellDisplay: "compact" | "expanded" = "compact";
  private toolStatus = true;
  private panel?: ChatPanel;
  private readonly options: ChatUIOptions;
  private readonly tui?: TuiMainScreen;
  private readonly transcript = new Container();
  private readonly footer = new Text("Prêt · Entrée envoyer · Alt+Entrée nouvelle ligne · ↑ historique · Ctrl-O cellules · /help · Ctrl-C quitter", 1, 0);
  private readonly editor?: Editor;
  private readonly agents = new Map<string, AgentView>();
  private readonly queue: string[] = [];
  private pendingInput?: (value: string | undefined) => void;
  private inputEnded = false;
  private started = false;
  private usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private startedAt = 0;
  private mainFinalText?: string;

  constructor(options: ChatUIOptions) {
    this.options = options;
    if (options.terminal) {
      this.tui = new TuiMainScreen(options.terminalAdapter ?? new ProcessTerminal());
      this.editor = new Editor(this.tui, { borderColor: accent, selectList: {
        selectedPrefix: accent, selectedText: bold, description: muted, scrollInfo: muted, noMatch: muted,
      } }, { paddingX: 1 });
      this.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(CHAT_COMMANDS, process.cwd(), null));
      this.editor.onSubmit = text => {
        this.editor!.addToHistory(text);
        if (this.pendingInput) { const resolve = this.pendingInput; this.pendingInput = undefined; resolve(text); }
        else this.queue.push(text);
      };
      this.tui.addChild(this.transcript);
      this.tui.addChild(this.editor);
      this.tui.addChild(this.footer);
      this.tui.setFocus(this.editor);
      this.tui.addInputListener(data => {
        if (matchesKey(data, "ctrl+o")) { this.showCells(); return { consume: true }; }
        if (matchesKey(data, "ctrl+c")) { options.onInterrupt(); return { consume: true }; }
        if (matchesKey(data, "ctrl+d") && !this.editor!.getText()) { this.endInput(); return { consume: true }; }
        return undefined;
      });
    }
  }

  start(model: string): void {
    this.note(`HARNESS  ·  ${model}\nMessages et actions observés · Ctrl-O cellules · /vars · /skills · /new · /help`);
    this.started = true;
    this.tui?.start();
  }

  async *messages(): AsyncGenerator<string> {
    while (true) {
      const line = this.queue.length ? this.queue.shift()! : this.inputEnded ? undefined
        : await new Promise<string | undefined>(resolve => { this.pendingInput = resolve; });
      if (line === undefined) return;
      yield line;
    }
  }

  endInput(): void {
    this.inputEnded = true;
    this.pendingInput?.(undefined);
    this.pendingInput = undefined;
  }

  private render(): void { if (this.started) this.tui?.requestRender(); }
  note(text: string): void {
    const value = clean(text);
    if (this.tui) this.transcript.addChild(new Text(muted(value), 1, 1));
    else this.options.output.write(`${value}\n`);
    this.render();
  }

  private answer(label: string, text: string): Markdown | undefined {
    const value = clean(text);
    if (!this.tui) { this.options.output.write(`\n${label}\n${value}\n`); return; }
    this.transcript.addChild(new Text(bold(clean(label)), 1, 1));
    const body = new Markdown(value, 1, 0, theme);
    this.transcript.addChild(body);
    this.render();
    return body;
  }

  resetSession(): void {
    this.dismissPanel();
    for (const view of this.agents.values()) view.unsubscribe?.();
    this.agents.clear();
    this.cells.resetSession();
    this.mainFinalText = undefined;
  }

  private dismissPanel(): void {
    if (!this.panel) return;
    this.tui?.hideOverlay();
    this.panel = undefined;
    this.render();
  }

  private showPanel(content: () => PanelContent): void {
    this.dismissPanel();
    if (!this.tui) { const view = content(); this.note(`${view.title}\n${view.text ?? view.entries?.map(e => e.label).join("\n") ?? ""}`); return; }
    this.panel = new ChatPanel(content, () => this.tui!.terminal.rows, () => this.render(), () => this.dismissPanel());
    this.tui.showOverlay(this.panel, { width: "96%", maxHeight: "85%", anchor: "center" });
    this.render();
  }

  showView(title: string, text: string): void { this.showPanel(() => ({ title, text })); }

  showCells(number?: number): void {
    if (number !== undefined) {
      const cell = this.cells.get(number);
      if (!cell) { this.note("Cellule inconnue ou expirée ; /cells donne les numéros retenus."); return; }
      this.showPanel(() => ({ title: `Cellule #${number} · copie hôte`, text: this.cells.detail(cell) }));
    } else if (!this.tui) this.note(this.cells.index());
    else this.showPanel(() => ({ title: `Cellules · ${this.cells.list().length}/128 · ${this.cells.omitted} expirées · copie hôte`,
      entries: this.cells.list().map(row => ({ key: row.key, label: this.cells.summary(row), detail: this.cells.detail(row) })) }));
  }

  settings(args: readonly string[]): void {
    if (args.length) {
      if (args.length === 2 && args[0] === "cells" && ["compact", "expanded"].includes(args[1]!)) this.cellDisplay = args[1] as "compact" | "expanded";
      else if (args.length === 2 && args[0] === "tools" && ["on", "off"].includes(args[1]!)) this.toolStatus = args[1] === "on";
      else { this.note("Réglage inconnu : /settings cells compact|expanded ou /settings tools on|off"); return; }
    }
    this.note(`Affichage du lancement · cells ${this.cellDisplay} · tools ${this.toolStatus ? "on" : "off"}\nPi TUI 1.8.0 · palette terminal cyan/gris · aucun changement de modèle, d'effort ou de budget.`);
  }

  beginTurn(prompt: string): void {
    this.cells.beginTurn();
    this.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    this.startedAt = Date.now();
    this.mainFinalText = undefined;
    this.answer("Vous", prompt);
    this.note("Principal · requête en cours");
    if (this.editor) this.editor.disableSubmit = true;
    this.footer.setText("En cours · brouillon modifiable · envoi après la réponse · Ctrl-C annuler et quitter");
    this.render();
  }

  finishTurn(answer: string, result?: TaskResult): void {
    // Classic final text has already been streamed; structured handoffs have not.
    if (result && artifactText(result) === this.mainFinalText) {
      this.note([`Principal · ${result.status}`,
        ...(result.checks.length ? [`Vérifications : ${result.checks.join(" ; ")}`] : []),
        ...(result.remaining.length ? [`À suivre : ${result.remaining.join(" ; ")}`] : [])].join("\n"));
    } else if (result || this.mainFinalText !== answer) this.answer(result ? "Principal · remise" : "Principal", answer);
    const u = this.usage;
    this.note(`Usage du message · entrée ${u.input} · sortie ${u.output} · cache lu ${u.cacheRead} / écrit ${u.cacheWrite} · ${((Date.now() - this.startedAt) / 1000).toFixed(1)} s`);
    if (this.editor) this.editor.disableSubmit = false;
    this.footer.setText("Prêt · Entrée envoyer · Alt+Entrée nouvelle ligne · ↑ historique · Ctrl-O cellules · /help · Ctrl-C quitter");
    this.render();
  }

  attach(agent: Agent, id: string): void {
    this.agents.get(id)?.unsubscribe?.();
    const view = this.agents.get(id) ?? { name: id === "main" ? "Principal" : id, model: `${agent.state.model.provider}/${agent.state.model.id}` };
    this.agents.set(id, view);
    view.unsubscribe = agent.subscribe(event => this.event(id, view, event));
  }

  private event(id: string, view: AgentView, event: AgentEvent): void {
    const label = id === "main" ? "Principal" : `Worker ${view.name}`;
    if (event.type === "agent_start" && id !== "main") this.note(`${label} · actif · ${view.model}`);
    if (event.type === "message_start" && event.message.role === "assistant") view.bubble = undefined;
    if ((event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") {
      // Only public assistant text blocks. Thinking, signatures and tool arguments are excluded.
      const text = event.message.content.filter(block => block.type === "text").map(block => block.text).join("");
      if (text && (this.tui || event.type === "message_end")) {
        if (view.bubble) view.bubble.setText(clean(text));
        else view.bubble = this.answer(label, text);
        this.render();
      }
      if (event.type === "message_end") {
        const usage = event.message.usage;
        this.usage.input += usage.input;
        this.usage.output += usage.output;
        this.usage.cacheRead += usage.cacheRead;
        this.usage.cacheWrite += usage.cacheWrite;
        if (text) {
          view.lastText = text;
          if (id === "main") this.mainFinalText = text;
        }
      }
    }
    if (this.toolStatus && event.type === "tool_execution_start") this.note(`${label} · Python : cellule en cours`);
    if (this.toolStatus && event.type === "tool_execution_end") this.note(`${label} · Python : ${event.isError ? "erreur de cellule (transmise à l’agent)" : "cellule terminée"}`);
  }

  readonly trace: ReplObserver = event => {
    this.cells.observe(event);
    if (event.type === "cell_end" || event.type === "cell_failure") {
      const row = this.cells.list().findLast(row => row.cellId === event.cellId && row.runtime.endsWith(`/${event.agentId}`));
      if (row && this.tui) {
        this.note(`${this.cells.summary(row)}\n${short(row.code, 100)}${this.cellDisplay === "expanded" ? `\n${short(row.channels, 400)}` : ""}`);
      }
    }
    this.render();
    const id = String(event.agentId);
    if (event.type === "child_admitted") {
      this.agents.set(id, { name: String(event.name), model: String(event.model) });
      this.note(`Délégation → ${event.name} · ${event.model}\n${short(String(event.objective))}`);
    }
    const view = this.agents.get(id);
    if (!view) return;
    if (event.type === "task_finished") view.result = event.result as TaskResult | undefined;
    if (event.type === "agent_settled" && id !== "main") {
      const result = view.result;
      this.note(`Worker ${view.name} · ${event.status === "done" ? `résultat reçu${result ? ` · ${result.status}` : ""}` : event.status === "cancelled" ? "annulé" : "échec"}`);
      if (result) {
        const body = artifactText(result);
        if (body !== view.lastText) this.answer(`Remise de ${view.name}`, short(body, 600));
        if (result.remaining.length) this.note(`À suivre (${view.name}) : ${short(result.remaining.join(" ; "), 300)}`);
      }
      view.unsubscribe?.();
      this.agents.delete(id);
    }
  };

  close(): void {
    this.endInput();
    this.dismissPanel();
    this.cells.close();
    for (const view of this.agents.values()) view.unsubscribe?.();
    this.agents.clear();
    if (this.started) this.tui?.stop();
    this.started = false;
  }
}

function artifactText(result: TaskResult): string {
  const artifact = result.artifact;
  const body = artifact && typeof artifact === "object" && !Array.isArray(artifact)
    ? (artifact as Record<string, unknown>).answer ?? (artifact as Record<string, unknown>).source ?? artifact : artifact;
  return typeof body === "string" ? body : JSON.stringify(body, null, 2);
}
