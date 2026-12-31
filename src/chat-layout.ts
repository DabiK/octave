import { CURSOR_MARKER, decodePrintableKey, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Component, Editor, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { terminalText } from "./chat-cells.ts";
import type { ChatCells, ObservedCell } from "./chat-cells.ts";
import type { PythonVariables, PythonValue, PythonValueRequest } from "./chat-python.ts";
import type { Branch } from "./chat-source.ts";
import { formatDuration, formatElapsed } from "./chat-theme.ts";
import type { ChatTheme, Tone } from "./chat-theme.ts";
import { branchRows, diffRows, hintLine, wrap, wrapTable } from "./chat-views.ts";
import type { Row } from "./chat-views.ts";

/** À partir de cette largeur le panneau se pose à droite du fil ; en dessous il prend sa place, la saisie reste. */
const SPLIT_COLUMNS = 100;
/** Type que l'inspection donne à ce qu'elle ne lit pas : objets, modules et fonctions. */
const OPAQUE = "custom object/module/function";
/** Temps d'affichage d'une question avant qu'Entrée seule choisisse une option. */
const SETTLE_MS = 400;
const CHANNELS = ["Code", "Output", "Result", "Error", "Sent to agent"];
const TABS = { cells: "Cells", agents: "Agents", vars: "Vars", context: "Context", lots: "Lots", branches: "Branches" } as const;
export type TabKind = keyof typeof TABS;

export type ChatEntry =
  /** `waiting` : consigne envoyée pendant un tour, que l'agent n'a pas encore lue. */
  | { kind: "user"; text: string; waiting?: boolean }
  | { kind: "answer"; component: Component }
  | { kind: "title" | "summary"; text: string }
  | { kind: "note"; text: string; tone?: Tone }
  | { kind: "cell"; cell: number }
  /** Délégation puis fin d'un worker : une ligne chacune, qui ouvre son fil. */
  | { kind: "worker"; name: string; text: string; right: string; tone?: Tone; detail?: string; key: string };

export interface Panel {
  kind: TabKind | "text"; title?: string; text?: string; note?: string;
  /** Contenu déjà lu, mis en page à la largeur du moment. */
  rows?: (width: number) => Row[];
  branches?: readonly Branch[]; selected?: number;
  diff?: { id: string; name: string; patch: string; truncated: boolean };
  /** Branche dont le diff est demandé. Un résultat qui n'est plus attendu est ignoré. */
  wanted?: string;
}
export interface WorkspaceAgent {
  key: string; id: string; session: number; name: string; model: string;
  effort?: string; contextPercent?: number; objective?: string;
  inputLabel?: string; placeholder?: string;
  /** Contenu qui prend la place du fil, comme la page d'une connexion en cours. Les avis arrivés depuis `from` restent visibles dessous. */
  card?: { rows: (width: number) => string[]; from: number; scroll?: number };
  inputActions?: readonly { label: string; run: () => void }[];
  status: string; active: boolean; since: number; endedAt?: number; archived: boolean;
  editor?: Editor; entries: ChatEntry[];
  panel?: Panel;
  selectedCell?: number; channel: number; panelScroll: number; chatScroll: number;
  chatAnchor?: { key: string; scroll: number };
  variables?: { at: number; data: PythonVariables }; variableNote?: string; variableFilter: string;
  variableDetail?: { at: number; data: PythonValue }; selectedVariable?: string; selectedChild?: number;
}
export interface PendingQuestion { id: string; text: string; options: readonly string[]; count: number }
interface Options {
  theme: ChatTheme; agents: () => WorkspaceAgent[]; rows: () => number; redraw: () => void; showTools: () => boolean;
  turn: () => { startedAt: number; lastSignal: number } | undefined; cells: ChatCells;
  /** Titre de la conversation et, si elle est utile, la machine : la première chose à savoir quand plusieurs terminaux sont ouverts. */
  title: () => string | undefined; place: string; welcome: string; offline: () => boolean;
  question: () => PendingQuestion | undefined; answer: (text: string) => void;
  inspect: (key: string, request: PythonValueRequest) => void;
  open: (kind: TabKind) => void; copy: () => void;
  branch: (action: "diff" | "settle", branch: Branch) => void;
  leave: string;
}

const defaultChannel = (cell?: ObservedCell) => {
  if (!cell) return 0;
  if (cell.status === "error") return 3;
  if (cell.outputs.result) return 2;
  if (cell.outputs.stdout) return 1;
  return cell.outputs.stderr ? 3 : 0;
};
const cellTone = (cell: ObservedCell): Tone => cell.status === "running" ? "running" : cell.status === "error" ? "failed" : cell.status === "ok" ? "done" : "closed";
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
export const shortModel = (model: string) => model.slice(model.indexOf("/") + 1);

/** État d'un agent en une forme et un mot. */
export function agentState(view: WorkspaceAgent, asked: boolean): { tone: Tone; word: string } {
  const { status } = view;
  if (view.archived) return { tone: "closed", word: "closed" };
  if (view.inputLabel) return { tone: "running", word: "signing in" };
  if (asked && view.id === "main") return { tone: "needs", word: "needs your answer" };
  if (view.active) return { tone: "running", word: "running" };
  if (status === "Error") return { tone: "failed", word: "failed" };
  if (/^Access|Save failed/.test(status)) return { tone: "needs", word: lower(status) };
  if (/^(Session closed|Cancelled|Kernel closed|Connecting|Initializing)/.test(status)) return { tone: "closed", word: lower(status) };
  return { tone: "done", word: lower(status) };
}

const ART = `                     ⣀⣠⣤⣤⣄⡀
             ⣀     ⣴⣾⣿⣿⠿⠛⠻⣿⡄
             ⠈⣷⡀ ⢀⣾⣿⣿⡿⠁ ⢀ ⢸⡇
     ⢀⣠⣤⣤⣤⡀   ⣿⡇ ⣼⣿⣿⣿⠁  ⠈⠙⠉
     ⠁  ⠹⣿⣿ ⢀⡾⠟ ⢠⣿⣿⣿⠃
        ⢠⣿⡟⠠⢋⣠⣤⣶⣿⡿⠟⠁ ⢀⣀⣀⣀⣀
  ⣀⣤⣤⣤⣄⡀⠘⣿⣇⣰⣿⠋⠉⠙⣷⣶⣶⣶⣾⣿⣿⣿⣿⣿⣿⣦⣀⡠
⢠⣾⠿⠟⠻⢿⣿⣿⣦⣈⣻⣿⡇   ⢸⣿⡟⠿⠿⠿⠛⠉   ⠈⠉
⣿⠃ ⢀  ⠈⠛⠿⣿⣿⣿⣷⣄ ⣀⣾⣿⢿⣶⣤⣀⣀⣀⣀
⠙⢧⣤⠼⠁  ⢀⣀⣀⣀⣠⣬⣽⣿⠟⣽⣿ ⠙⠿⠿⠟⠛⠛⠛⢦
    ⢀⣴⣾⣿⣿⣿⠿⠿⠛⠋⣡⣾⣿⠃         ⠁
   ⢀⡾⠛⠉     ⣠⣾⣿⡟⠁
   ⠊        ⣿⣿⣿ ⠠⠖⢶⣄
            ⠻⣿⣿⣆⡀ ⣸⡟
             ⠈⠛⠻⠿⠛⠋`.split("\n");
const ART_WIDTH = 30;

/** Fixed application-owned viewport. Pi still owns editing, key decoding and mouse selection. */
export class ChatLayout implements Component {
  readonly capturesViewportInput = true;
  private hasFocus = false;
  private selectedKey?: string;
  private zone: "editor" | "panel" = "editor";
  private readonly expanded = new Set<number>();
  private hits: { x: number; y: number; width: number; action: () => void }[] = [];
  private regions: { x: number; y: number; width: number; zone: "thread" | "panel" }[] = [];
  /** Ligne de l'écran → ligne rendue par l'éditeur, qui interprète lui-même les clics. */
  private editorMap = new Map<number, number>();
  private editorWidth = 1;
  private editorLines: readonly string[] = [];
  private editorDrag = false;
  private anchors: number[] = [];
  private panelPage = 1;
  private cardPage = 1;
  private agentCursor?: string;
  private choice = { id: "", index: 0, since: 0 };
  /** Le texte de la saisie du principal est plus ancien que la question ouverte : il part comme un message, jamais comme une réponse. */
  drafting = false;
  /** Lots et branches ne servent qu'à certaines sessions : leur onglet apparaît une fois ouvert. */
  private readonly opened = new Set<TabKind>();
  private readonly options: Options;

  constructor(options: Options) { this.options = options; }
  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) { this.hasFocus = value; this.syncFocus(); }
  private get main(): WorkspaceAgent { return this.options.agents().findLast(a => a.id === "main")!; }
  get current(): WorkspaceAgent { return this.options.agents().find(a => a.key === this.selectedKey) ?? this.main; }
  /** Vrai sur la conversation en cours, faux sur le fil d'un worker ou d'une session close. */
  private get home(): boolean { return this.current === this.main; }
  private syncFocus(): void {
    for (const a of this.options.agents()) if (a.editor) a.editor.focused = this.hasFocus && a === this.current && this.zone === "editor";
  }
  private focus(zone: "editor" | "panel"): void { this.zone = zone; this.syncFocus(); this.options.redraw(); }
  select(key: string): void {
    if (!this.options.agents().some(a => a.key === key)) return;
    this.selectedKey = key; this.focus("editor");
  }
  /** Une question arrive. Qui écrit ou se sert d'un panneau garde sa place : l'en-tête et la ligne d'activité la signalent. */
  announce(key: string): void {
    this.weigh();
    if (this.zone === "editor" && !this.current.editor?.getText()) this.reveal(key); else this.options.redraw();
  }
  /** Retour au fil : la vue choisie garde son panneau seulement s'il ne cache pas la conversation. */
  reveal(key: string): void { this.select(key); if (!this.wide) this.closePanel(); }
  private get wide(): boolean { return this.width >= SPLIT_COLUMNS; }
  private width = 0;
  invalidate(): void { for (const a of this.options.agents()) { a.editor?.invalidate(); for (const e of a.entries) if (e.kind === "answer") e.component.invalidate(); } }
  private ownCells(): readonly ObservedCell[] { return this.options.cells.numbered().filter(c => c.runtime === this.current.key); }
  private cell(): ObservedCell | undefined { const c = this.options.cells.get(this.current.selectedCell ?? -1); return c?.runtime === this.current.key ? c : undefined; }
  private asked(): PendingQuestion | undefined { return this.current.id === "main" && !this.current.archived && !this.current.inputLabel ? this.options.question() : undefined; }

  /** À qui va le texte de la saisie. Vidée, elle répond à la question ; commencée avant elle, elle reste un message. */
  private weigh(): PendingQuestion | undefined {
    // Toujours la saisie du principal, même quand un autre fil est à l'écran : c'est son brouillon qu'il faut protéger.
    const question = this.options.question(), { editor, inputLabel } = this.main, text = editor?.getText();
    if (inputLabel) return;
    if (question && question.id !== this.choice.id) { this.choice = { id: question.id, index: 0, since: Infinity }; this.drafting = !!text; }
    if (!text) this.drafting = false;
    return this.asked();
  }
  private toggle(number?: number): void {
    const n = number ?? this.current.entries.findLast(entry => entry.kind === "cell")?.cell;
    if (n !== undefined) {
      if (this.expanded.has(n)) this.expanded.delete(n);
      else {
        this.expanded.add(n);
        const index = this.current.entries.findIndex(e => e.kind === "cell" && e.cell === n);
        if (index >= 0) {
          this.current.chatScroll = Math.max(1, this.current.chatScroll);
          this.current.chatAnchor = { key: `${index}/0`, scroll: this.current.chatScroll };
        }
      }
    }
    this.options.redraw();
  }
  showCells(number?: number, channel?: number): void {
    const cell = number === undefined ? undefined : this.options.cells.get(number);
    if (cell && !this.options.agents().some(a => a.key === cell.runtime)) {
      this.showPanel({ kind: "text", title: `Cell ${cell.number}`, text: this.options.cells.detail(cell) }); return;
    }
    if (cell && cell.runtime !== this.current.key) this.select(cell.runtime);
    const a = this.current, own = this.ownCells();
    a.panel = { kind: "cells" }; a.selectedCell = number ?? own.at(-1)?.number;
    a.channel = channel ?? defaultChannel(this.cell());
    a.panelScroll = 0;
    this.focus("panel");
  }
  showAgents(): void { this.agentCursor = this.current.key; this.current.panel = { kind: "agents" }; this.current.panelScroll = 0; this.focus("panel"); }
  showPanel(panel: Panel, focus = true): void {
    this.current.panel = panel; this.current.panelScroll = 0;
    if (panel.kind === "lots" || panel.kind === "branches") this.opened.add(panel.kind);
    if (focus) this.focus("panel"); else this.options.redraw();
  }
  /** Donne les touches au panneau, sauf si la personne s'est mise à écrire entre-temps. */
  takeKeys(): void { if (this.current.panel && !this.current.editor?.getText()) this.focus("panel"); else this.options.redraw(); }
  follow(): void { this.current.chatAnchor = undefined; this.current.chatScroll = 0; this.options.redraw(); }
  closePanel(): void { this.current.panel = undefined; this.focus("editor"); }
  copyText(): string {
    const cell = this.cell();
    if (!cell) throw new Error("No cell selected. Use /cells to choose one.");
    return this.channelText(cell);
  }
  private channelText(cell: ObservedCell, channel = this.current.channel): string {
    if (channel === 0) return cell.code;
    if (channel === 1) return cell.outputs.stdout ?? "";
    if (channel === 2) return cell.outputs.result ?? "";
    if (channel === 4) return cell.modelPreview ?? "";
    return [cell.outputs.erreur, cell.outputs.message, cell.outputs.traceback, cell.outputs.stderr].filter(Boolean).join("\n");
  }
  /** Seuls les canaux qui portent quelque chose se parcourent : le code et ce que la cellule a rendu. */
  private channels(cell: ObservedCell): number[] { return CHANNELS.map((_, i) => i).filter(i => i === 0 || i === this.current.channel || this.channelText(cell, i)); }
  private tabs(): TabKind[] { return (Object.keys(TABS) as TabKind[]).filter(kind => (kind !== "lots" && kind !== "branches") || this.opened.has(kind)); }
  private openTab(kind: TabKind): void {
    if (kind === "cells") this.showCells();
    else if (kind === "agents") this.showAgents();
    else { this.options.open(kind); this.focus("panel"); }
  }

  handleInput(data: string): void {
    const a = this.current, editor = a.editor, menu = this.zone === "editor" && editor?.isShowingAutocomplete() === true;
    // Dans un terminal étroit, le panneau couvre le fil : aller au dernier message le ferme.
    if (matchesKey(data, "ctrl+l") || matchesKey(data, "ctrl+end")) { if (a.panel && !this.wide) this.closePanel(); this.follow(); return; }
    if (matchesKey(data, "ctrl+t")) { this.toggle(); return; }
    if (matchesKey(data, "escape")) {
      if (menu) editor!.handleInput(data);
      else if (a.panel?.diff) { a.panel.diff = undefined; a.panelScroll = 0; }
      else if (a.panel) this.closePanel();
      // Depuis le fil d'un worker ou d'une session close, Échap ramène toujours à la conversation en cours.
      else if (!this.home) this.select(this.main.key);
      this.options.redraw(); return;
    }
    if ((matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) && !menu) {
      const direction = matchesKey(data, "pageUp") ? -1 : 1;
      if (a.card) a.card.scroll = Math.max(0, (a.card.scroll ?? 0) + direction * Math.max(1, this.cardPage - 1));
      else if (a.panel && (this.zone === "panel" || !this.wide || a.panel.kind === "text")) a.panelScroll = Math.max(0, a.panelScroll + direction * Math.max(1, this.panelPage - 1));
      else a.chatScroll = Math.max(0, a.chatScroll - direction * 10);
      this.options.redraw(); return;
    }
    if (this.zone === "panel" && !a.panel) this.focus("editor");
    if (this.zone === "panel") {
      // Aucune lettre ni chiffre n'agit dans un panneau : taper du texte veut toujours dire écrire, même quand il a la main.
      if (matchesKey(data, "tab")) this.focus("editor");
      else if (!this.panelInput(a, data) && (data.startsWith("\x1b[200~") || /^[^\x00-\x1f\x7f]+$/.test(data) || decodePrintableKey(data) !== undefined)) {
        this.focus("editor"); editor?.handleInput(data);
      }
      this.options.redraw(); return;
    }
    if (!editor) return;
    const question = this.weigh();
    if (question?.options.length && !editor.getText() && !menu) {
      const direction = matchesKey(data, "up") ? -1 : matchesKey(data, "down") ? 1 : 0;
      if (direction) { this.choice.index = Math.max(0, Math.min(question.options.length - 1, this.choice.index + direction)); this.options.redraw(); return; }
      // Une réponse est définitive : la seconde frappe d'un double Entrée ne répond pas à la question qui vient de paraître.
      if (matchesKey(data, "enter")) { if (performance.now() - this.choice.since >= SETTLE_MS) this.options.answer(String(this.choice.index + 1)); return; }
    }
    if ((matchesKey(data, "tab") || matchesKey(data, "shift+tab")) && !menu && !editor.getText().trimStart().startsWith("/")) {
      if (a.panel) this.focus("panel"); else this.openTab(this.ownCells().length ? "cells" : "agents");
      return;
    }
    // Le menu est recalculé de façon asynchrone. Une frappe puis Entrée dans le même lot ne doit pas
    // valider la suggestion précédente (/effort au lieu de /exit), ni remplacer /new et son chemin par « new ».
    // Fermer la liste périmée ; l'éditeur en redemande une avec le nouveau préfixe. Garder les touches de sélection.
    if (menu && editor.getText().trimStart().startsWith("/") && (/^[^\x00-\x1f\x7f]+$/.test(data) || decodePrintableKey(data) !== undefined)) editor.handleInput("\x1b");
    editor.handleInput(data);
    this.options.redraw();
  }
  /** Touches du panneau ; faux quand la touche ne lui appartient pas. */
  private panelInput(a: WorkspaceAgent, data: string): boolean {
    const panel = a.panel!, tabs = this.tabs(), direction = matchesKey(data, "up") ? -1 : matchesKey(data, "down") ? 1 : 0;
    const enter = matchesKey(data, "enter"), left = matchesKey(data, "left"), right = matchesKey(data, "right");
    if (panel.kind !== "text" && matchesKey(data, "shift+tab")) { this.openTab(tabs[(tabs.indexOf(panel.kind) + 1) % tabs.length]!); return true; }
    const step = (count: number, index: number) => Math.max(0, Math.min(count - 1, index + direction));
    if (panel.kind === "cells") {
      const cells = this.ownCells(), cell = this.cell();
      if (direction && cells.length) {
        a.selectedCell = cells[step(cells.length, cells.findIndex(c => c.number === a.selectedCell))]!.number;
        a.panelScroll = 0; a.channel = defaultChannel(this.cell()); return true;
      }
      if (cell && (left || right)) {
        const channels = this.channels(cell), index = channels.indexOf(a.channel);
        a.channel = channels[(index + (left ? channels.length - 1 : 1)) % channels.length]!; a.panelScroll = 0; return true;
      }
      if (cell && matchesKey(data, "ctrl+y")) { this.options.copy(); return true; }
    } else if (panel.kind === "agents") {
      const agents = this.options.agents(), index = agents.findIndex(v => v.key === this.agentCursor);
      if (direction) { this.agentCursor = agents[step(agents.length, index)]!.key; return true; }
      if (enter) { this.closePanel(); if (agents[index]) this.select(agents[index]!.key); return true; }
    } else if (panel.kind === "vars" && (direction || enter || left || right) && this.variableInput(a, direction, enter, left, right)) return true;
    else if (panel.kind === "branches" && panel.branches?.length) {
      // Le diff affiché désigne la branche, pas le curseur de la liste, qui a pu bouger pendant la lecture.
      const { diff } = panel, branch = diff ? panel.branches.find(({ id }) => id === diff.id) : panel.branches[Math.min(panel.selected ?? 0, panel.branches.length - 1)];
      if (direction && !diff) { panel.wanted = panel.note = undefined; panel.selected = step(panel.branches.length, panel.selected ?? 0); return true; }
      if (enter) { if (branch) this.options.branch(diff ? "settle" : "diff", branch); return true; }
    }
    if (enter && (panel.kind === "context" || panel.kind === "lots" || panel.kind === "branches")) { this.options.open(panel.kind); return true; }
    if (panel.kind !== "text" && (left || right)) { this.openTab(tabs[(tabs.indexOf(panel.kind) + (left ? tabs.length - 1 : 1)) % tabs.length]!); return true; }
    if (direction) { a.panelScroll = Math.max(0, a.panelScroll + direction); return true; }
    return enter;
  }
  private variableInput(a: WorkspaceAgent, direction: number, enter: boolean, left: boolean, right: boolean): boolean {
    const detail = a.variableDetail?.data;
    if (detail) {
      if (left) {
        if (detail.path.length) this.options.inspect(a.key, { name: detail.name, path: detail.path.slice(0, -1), offset: 0 });
        else { a.variableDetail = undefined; a.panelScroll = 0; }
      } else if (right) { if (detail.next !== null) this.options.inspect(a.key, { name: detail.name, path: detail.path, offset: detail.next }); }
      else if (direction) {
        a.selectedChild = Math.max(0, Math.min(detail.children.length - 1, (a.selectedChild ?? 0) + direction));
        a.panelScroll = this.anchors[a.selectedChild] ?? 0;
      } else {
        const child = detail.children[a.selectedChild ?? 0];
        if (child?.expandable) this.options.inspect(a.key, { name: detail.name, path: [...detail.path, child.index], offset: 0 });
      }
      return true;
    }
    if (left || right) return false;
    const vars = this.variables(a), index = Math.max(0, vars.findIndex(v => v.name === a.selectedVariable));
    if (direction) { const next = Math.max(0, Math.min(vars.length - 1, index + direction)); a.selectedVariable = vars[next]?.name; a.panelScroll = this.anchors[next] ?? 0; }
    else if (enter && vars.length) this.options.inspect(a.key, { name: vars[index]!.name, path: [], offset: 0 });
    return true;
  }
  /** Les données de l'agent. `opaque` : les modules, fonctions et objets, que l'inspection nomme sans les lire. */
  private variables(a: WorkspaceAgent, opaque = false) {
    return a.variables?.data.variables.filter(v => (v.type === OPAQUE) === opaque && (!a.variableFilter || v.name.includes(a.variableFilter))) ?? [];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const editor = this.current.editor, line = this.editorMap.get(event.y);
    const inside = line !== undefined && event.x < this.editorWidth + 2;
    const forward = () => editor?.handleMouse({ ...event, x: event.x - 1, y: line ?? 0, width: this.editorWidth, height: this.editorLines.length });
    if (event.type === "wheel") {
      if (inside && editor?.isShowingAutocomplete() && forward()?.handled) return { handled: true, render: true };
      const region = this.regions.find(r => r.y === event.y && event.x >= r.x && event.x < r.x + r.width), delta = event.wheelDelta ?? 0;
      if (this.current.card) this.current.card.scroll = Math.max(0, (this.current.card.scroll ?? 0) + delta);
      else if (region?.zone === "panel") this.current.panelScroll = Math.max(0, this.current.panelScroll + delta);
      else this.current.chatScroll = Math.max(0, this.current.chatScroll - delta);
      this.options.redraw(); return { handled: true, render: true };
    }
    const hit = this.hits.find(h => h.y === event.y && event.x >= h.x && event.x < h.x + h.width);
    if (hit && event.button === "left") {
      if (event.type === "click") { hit.action(); this.options.redraw(); }
      return { handled: true, render: event.type === "click" };
    }
    if (this.editorDrag || inside) {
      this.focus("editor");
      const result = forward();
      this.editorDrag = event.type !== "release" && (this.editorDrag || result?.capture === true);
      return { handled: true, capture: this.editorDrag, render: true };
    }
    return undefined; // Keep Pi's native text selection and copy on ordinary message text.
  }

  // ---------- Fil ----------

  /** Trois lignes partagées, en réservant une ligne à chaque canal non vide. Le canal n'est nommé que s'il y a un doute. */
  private preview(cell: ObservedCell, width: number): Row[] {
    const { theme } = this.options, { stdout, stderr, result, erreur, message, traceback } = cell.outputs;
    const error = [erreur, message].filter(Boolean).join(": ") || traceback?.trimEnd().split("\n").at(-1);
    const sections = [
      { label: "Output", value: stdout, channel: 1 }, { label: "stderr", value: stderr, channel: 3 },
      { label: "Result", value: result, channel: 2 }, { label: "Error", value: error, channel: 3, tone: "failed" as const },
    ].filter(section => section.value?.trim());
    const named = sections.length > 1 || sections.some(({ channel }) => channel === 3), prefix = `  ${theme.line(theme.symbols.bar)} `, rows: Row[] = [];
    let more: number | undefined;
    for (const [index, section] of sections.entries()) {
      const budget = Math.max(1, 3 - rows.length - (sections.length - index - 1));
      const label = named ? section.label.padEnd(width < 28 ? 0 : 6) + " " : "", room = Math.max(1, width - 4 - label.length);
      const parts = terminalText(section.value!).replace(/^(?:[ \t]*\n)+/, "").replaceAll("\t", "    ").trimEnd().split("\n", budget + 1);
      for (const [i, part] of parts.slice(0, budget).entries()) {
        const line = truncateToWidth(part, room, theme.symbols.more);
        if (part !== line || parts.length > budget) more ??= section.channel;
        rows.push({ text: prefix + (i ? " ".repeat(label.length) : section.tone ? theme.tone(section.tone, label) : theme.muted(label)) + line });
      }
    }
    if (traceback) more = 3;
    if (more !== undefined || cell.captureTruncated) {
      const action = () => { this.showCells(cell.number, more ?? defaultChannel(cell)); }, last = rows.at(-1);
      const hint = theme.muted(`${cell.captureTruncated ? "cut, more" : "more"} in /cells ${cell.number}`);
      // Le renvoi partage la dernière ligne quand elle peut le porter : une ligne de moins par cellule.
      if (last && width >= 60) { last.text = theme.split(last.text, hint, width); last.action = action; }
      else rows.push({ text: prefix + hint, action });
    }
    return rows;
  }
  private cellRow(cell: ObservedCell, width: number, mark: string, name: string): string {
    const { theme } = this.options, background = cell.phase === "background" && cell.status === "running";
    const time = cell.status === "running" ? formatElapsed(Date.now() - cell.started) : !cell.durationMs || cell.durationMs < 1000 || !this.options.showTools() ? "" : formatDuration(cell.durationMs);
    const word = { running: background ? "in background" : "running", error: "failed", wait_interrupted: "wait interrupted", interrupted: "interrupted", ok: "" }[cell.status];
    return theme.split(`${mark} ${name}`, [word && theme.tone(cellTone(cell), word), theme.muted(time)].filter(Boolean).join(" "), width);
  }
  private entryRows(entry: ChatEntry, width: number): Row[] {
    const { theme } = this.options, { symbols, muted } = theme, inner = Math.max(1, width - 2), inset = (row: Row): Row => ({ ...row, text: ` ${row.text}` });
    switch (entry.kind) {
      case "user": return wrap(entry.text, inner - 2).map((line, i) => ({ text: theme.raise(i || !entry.waiting ? ` ${i ? " " : muted(symbols.mark)} ${line}`
        : ` ${theme.split(`${muted(symbols.mark)} ${line}`, muted("read at the next step"), inner)}`, width) }));
      case "answer": return entry.component.render(inner).map(text => inset({ text }));
      case "title": return wrap(entry.text, inner).map(text => inset({ text: theme.bold(text) }));
      case "summary": return wrap(entry.text, inner).map(text => inset({ text: muted(text) }));
      case "note": {
        const { tone } = entry;
        return wrap(entry.text, tone ? inner - 2 : inner).map((text, i) => inset({ text: tone ? `${i ? " " : theme.mark(tone)} ${text}` : muted(text) }));
      }
      case "worker": return [{ text: theme.split(`${entry.tone ? theme.mark(entry.tone) : muted(symbols.mark)} ${entry.tone ? `${terminalText(entry.name)} ${muted(entry.text)}` : muted(`${entry.text} ${terminalText(entry.name)}`)}`, muted(entry.right), inner), action: () => this.reveal(entry.key) },
        ...(entry.detail ? [{ text: `  ${theme.line(symbols.bar)} ${truncateToWidth(entry.detail, Math.max(1, inner - 4), symbols.more)}` }] : [])].map(inset);
      case "cell": {
        const cell = this.options.cells.get(entry.cell);
        if (!cell) return [inset({ text: muted(`Cell ${entry.cell} · no longer kept`) })];
        const open = this.expanded.has(cell.number), tone = cellTone(cell);
        const mark = tone === "running" || tone === "failed" ? theme.mark(tone) : muted(symbols.mark);
        const rows: Row[] = [{ text: this.cellRow(cell, inner, mark, muted(`Cell ${cell.number}${cell.label ? ` ${symbols.dot} ${cell.label}` : ""}`)), action: () => this.toggle(cell.number) }];
        if (open) for (const text of wrap(cell.code, inner - 4)) rows.push({ text: `  ${theme.line(symbols.bar)} ${text}` });
        const reading = this.current.panel?.kind === "cells" && this.current.selectedCell === cell.number && this.current.channel !== 0;
        if (!reading && cell.status !== "running" && cell.status !== "interrupted") rows.push(...this.preview(cell, inner));
        return rows.map(inset);
      }
    }
  }
  private thread(width: number, height: number): Row[] {
    const { entries, chatScroll } = this.current, groups: Row[][] = [];
    const family = (entry: ChatEntry) => entry.kind === "cell" || entry.kind === "worker" ? "work" : entry.kind === "note" || entry.kind === "summary" ? "note" : entry.kind;
    let count = 0;
    // Au direct, ne remettre en page que la fin visible du fil à chaque événement.
    // En lecture, conserver les ancres absolues malgré les nouvelles réponses.
    for (let index = entries.length - 1; index >= 0 && (chatScroll > 0 || count < height); --index) {
      const entry = entries[index]!, before = entries[index - 1], rows = this.entryRows(entry, width);
      const kind = family(entry), joined = before && (kind === "work" || kind === "note") && family(before) === kind || before?.kind === "title";
      if (before && !joined) rows.unshift({ text: "" });
      if (chatScroll > 0) rows.forEach((row, i) => { row.anchor = `${index}/${i}`; });
      count += rows.length;
      groups.push(rows);
    }
    return groups.reverse().flat();
  }
  private viewport(rows: Row[], room: number): Row[] {
    const a = this.current, scroll = a.chatScroll, end = Math.max(0, rows.length - room);
    let start = Math.max(0, end - scroll);
    if (scroll > 0 && a.chatAnchor) {
      let anchor = rows.findIndex(r => r.anchor === a.chatAnchor!.key);
      if (anchor < 0) anchor = rows.findIndex(r => r.anchor?.startsWith(a.chatAnchor!.key.split("/")[0] + "/"));
      if (anchor >= 0) start = Math.max(0, Math.min(end, anchor - (scroll - a.chatAnchor.scroll)));
    }
    if (scroll > 0 && start < end && rows[start]?.anchor) {
      a.chatScroll = end - start;
      a.chatAnchor = { key: rows[start]!.anchor!, scroll: a.chatScroll };
    } else if (start >= end) { a.chatScroll = 0; a.chatAnchor = undefined; }
    // Un fil court touche la saisie : le plus récent est toujours au même endroit.
    const blank = Math.max(0, room - rows.length);
    return Array.from({ length: Math.max(0, room) }, (_, i) => i < blank ? { text: "" } : rows[start + i - blank] ?? { text: "" });
  }
  private welcome(width: number, height: number): Row[] {
    const { theme } = this.options, a = this.current, blocked = a.status.startsWith("Access");
    const center = (text: string) => ({ text: " ".repeat(Math.max(0, Math.floor((width - visibleWidth(text)) / 2))) + text });
    const notes = a.entries.flatMap(entry => this.entryRows(entry, width)).slice(-Math.max(1, Math.floor(height / 2)));
    const phrase = blocked ? [center(theme.bold("Connect a provider to start")), center(theme.muted("Type /login. Use a subscription, an API key or Ollama."))]
      : [center(theme.bold("What would you like to do?")), center(theme.muted(this.options.welcome))];
    const art = !theme.ascii && width >= ART_WIDTH + 4 && height >= ART.length + phrase.length + notes.length + 4
      ? [...ART.map(line => ({ text: " ".repeat(Math.floor((width - ART_WIDTH) / 2)) + theme.muted(line) })), { text: "" }] : [];
    const rows = [...art, ...phrase], top = Math.max(0, Math.floor((height - notes.length - rows.length) / 2));
    const body = [...Array.from({ length: top }, () => ({ text: "" })), ...rows].slice(0, Math.max(0, height - notes.length));
    while (body.length < height - notes.length) body.push({ text: "" });
    return [...body, ...notes].slice(0, height);
  }

  // ---------- Panneau ----------

  private panelRows(width: number, height: number): Row[] {
    const a = this.current, panel = a.panel!, { theme } = this.options, { muted, bold, symbols } = theme;
    const head: Row[] = [];
    let body: Row[] = [];
    const note = (text: string) => wrap(text, width).map(line => ({ text: muted(line) }));
    if (panel.kind === "text") head.push({ text: bold(panel.title ?? "") }, { text: theme.rule(width) });
    else {
      const parts: NonNullable<TabbedRow["parts"]> = [];
      let text = "", x = 0;
      for (const kind of this.tabs()) {
        const label = kind === panel.kind ? `[${TABS[kind]}]` : ` ${TABS[kind]} `;
        parts.push({ x, width: label.length, action: () => this.openTab(kind) });
        text += kind === panel.kind ? bold(label) : muted(label); x += label.length;
      }
      head.push({ text, parts } as TabbedRow, { text: theme.rule(width) });
    }
    const pick = (text: string) => theme.raise(text, width);
    if (panel.kind === "cells") {
      const own = this.ownCells(), c = this.cell(), index = Math.max(0, own.indexOf(c!));
      const count = Math.min(own.length, height < 12 ? 1 : Math.max(2, Math.min(6, Math.floor(height / 4)))), top = Math.max(0, Math.min(own.length - count, index - Math.floor(count / 2)));
      for (const cell of own.slice(top, top + count)) {
        const chosen = cell === c, { label } = cell;
        const text = this.cellRow(cell, width, `${chosen ? symbols.mark : " "} ${theme.mark(cellTone(cell))}`, chosen ? bold(`${cell.number} ${label}`) : `${cell.number} ${muted(label)}`);
        head.push({ text: chosen ? pick(text) : text, action: () => this.showCells(cell.number) });
      }
      if (c) {
        if (height >= 12) head.push({ text: theme.rule(width) });
        const parts: NonNullable<TabbedRow["parts"]> = [];
        let text = "", x = 0;
        for (const i of this.channels(c)) {
          const label = i === a.channel ? `[${CHANNELS[i]}]` : ` ${CHANNELS[i]} `;
          parts.push({ x, width: label.length, action: () => { a.channel = i; a.panelScroll = 0; } });
          text += i === a.channel ? bold(label) : muted(label); x += label.length;
        }
        head.push({ text, parts } as TabbedRow);
        const content = this.channelText(c);
        body = content ? wrap(content.replaceAll("\t", "    "), width).map(line => ({ text: line })) : note(c.status === "running" ? "The output arrives when the cell finishes." : "Nothing here.");
        if (a.channel === 0 ? c.codeTruncated : c.captureTruncated) body.push(...note("The end is cut here. The agent has the full text."));
      } else body = note(a.selectedCell === undefined ? "No Python cell yet." : "This cell is no longer kept. Choose another one.");
    } else if (panel.kind === "agents") {
      const agents = this.options.agents(), index = Math.max(0, agents.findIndex(v => v.key === this.agentCursor)), chosen = agents[index]!;
      const count = Math.min(agents.length, Math.max(1, Math.floor(height / 2))), top = Math.max(0, Math.min(agents.length - count, index - Math.floor(count / 2)));
      for (const view of agents.slice(top, top + count)) {
        const { tone, word } = agentState(view, this.options.question() !== undefined), on = view === chosen;
        const time = view.active ? formatElapsed(Date.now() - (view.id === "main" ? this.options.turn()?.startedAt ?? view.since : view.since)) : "";
        const name = `${terminalText(view.name)}${view.archived ? " · archive" : ""}`;
        const text = theme.split(`${on ? symbols.mark : " "} ${view.id === "main" ? "" : "  "}${theme.mark(tone)} ${on ? bold(name) : name}`, muted([view.active && view.status !== "Finished" ? lower(view.status) : word, time].filter(Boolean).join(" ")), width);
        head.push({ text: on ? pick(text) : text, action: () => { this.closePanel(); this.select(view.key); } });
      }
      body = [{ text: theme.rule(width) }, { text: `${bold(terminalText(chosen.name))} ${muted([shortModel(chosen.model), chosen.effort].filter(Boolean).join(` ${symbols.dot} `))}` },
        ...(chosen.objective ? [{ text: "" }, { text: muted("Objective") }, ...wrap(chosen.objective, width).map(text => ({ text }))] : [])];
    } else if (panel.kind === "vars") body = this.variableRows(a, width, height, head, pick);
    else if (panel.kind === "branches" && panel.branches) {
      if (panel.diff) {
        head.push({ text: `${muted(symbols.left)} ${bold(terminalText(panel.diff.name))}`, action: () => { panel.diff = undefined; a.panelScroll = 0; } });
        body = diffRows(panel.diff.patch, panel.diff.truncated, width, theme);
      } else body = branchRows(panel.branches, Math.min(panel.selected ?? 0, panel.branches.length - 1), width, theme, i => { panel.selected = i; this.options.branch("diff", panel.branches![i]!); });
    } else if (panel.rows) body = panel.rows(width);
    else if (panel.text !== undefined) body = wrapTable(panel.text, width, bold).map(text => ({ text }));
    if (panel.note) body = [...note(panel.note), ...(body.length ? [{ text: "" }, ...body] : [])];
    const room = this.panelPage = Math.max(1, height - head.length);
    a.panelScroll = Math.min(a.panelScroll, Math.max(0, body.length - room));
    // La dernière ligne dit qu'il en reste : un panneau coupé net se lit comme une fin.
    const rest = body.length - a.panelScroll - room, shown = body.slice(a.panelScroll, a.panelScroll + room);
    if (rest > 0 && room > 3) shown[room - 1] = { text: muted(`${symbols.down} ${rest + 1} more lines ${symbols.dot} PgDn`) };
    return [...head, ...shown].slice(0, height);
  }
  private variableRows(a: WorkspaceAgent, width: number, height: number, head: Row[], pick: (text: string) => string): Row[] {
    const { theme } = this.options, { muted, bold, symbols } = theme, detail = a.variableDetail?.data, body: Row[] = [];
    this.anchors = [];
    const line = (text: string) => terminalText(text).replace(/\s+/g, " ");
    const item = (selected: boolean, name: string, type: string, preview: string, action?: () => void) => {
      this.anchors.push(body.length);
      // Un nom vient aussi du programme : une clé de dictionnaire peut porter des séquences de contrôle.
      const opaque = type === OPAQUE, text = truncateToWidth(`${selected ? symbols.mark : " "} ${line(name)} ${symbols.dot} ${opaque ? "object or function" : line(type)}`, width, symbols.more);
      body.push({ text: selected ? pick(bold(text)) : text, action });
      if (!opaque) body.push({ text: `    ${muted(truncateToWidth(line(preview), Math.max(1, width - 4), symbols.more))}`, action });
    };
    if (detail) {
      const back = detail.path.length ? () => this.options.inspect(a.key, { name: detail.name, path: detail.path.slice(0, -1), offset: 0 }) : () => { a.variableDetail = undefined; a.panelScroll = 0; };
      head.push({ text: `${muted(symbols.left)} ${bold(terminalText(detail.name))} ${muted(terminalText(detail.type))}`, action: back });
      if (height >= 10) head.push({ text: muted(`${detail.total.toLocaleString("en-US")} items or characters${detail.omitted ? `, ${detail.omitted.toLocaleString("en-US")} not shown` : ""}`) });
      if (detail.next !== null) head.push({ text: `${bold("Next page")} ${muted(symbols.right)}`, action: () => this.options.inspect(a.key, { name: detail.name, path: detail.path, offset: detail.next! }) });
      if (!detail.children.length || detail.text) body.push(...wrap(detail.text ?? detail.preview, width).map(text => ({ text })));
      detail.children.forEach((child, i) => item(i === (a.selectedChild ?? 0), child.label, child.type, child.preview,
        child.expandable ? () => this.options.inspect(a.key, { name: detail.name, path: [...detail.path, child.index], offset: 0 }) : undefined));
    } else if (a.variables) {
      const vars = this.variables(a), objects = this.variables(a, true);
      vars.forEach((v, i) => item(v.name === a.selectedVariable || !a.selectedVariable && i === 0, v.name, v.type, v.preview, () => this.options.inspect(a.key, { name: v.name, path: [], offset: 0 })));
      if (!vars.length) body.push({ text: muted(a.variableFilter && !objects.length ? `No variable contains ${theme.ascii ? `"${terminalText(a.variableFilter)}"` : `“${terminalText(a.variableFilter)}”`}.` : "No data yet.") });
      // L'espace Python contient une vingtaine d'outils de l'hôte : leurs noms suffisent, en une fois.
      if (objects.length) body.push({ text: "" }, { text: muted("Tools, functions and objects") }, ...wrap(objects.map(v => v.name).join(", "), width).map(text => ({ text: muted(text) })));
      if (a.variables.data.omitted) body.push({ text: muted(`${a.variables.data.omitted} more not listed.`) });
    } else if (!a.variableNote) body.push({ text: muted("Reading…") });
    if (a.variableNote) head.push(...wrap(a.variableNote, width).map(text => ({ text: muted(text) })));
    return body;
  }

  // ---------- Cadre de l'écran ----------

  private header(width: number): string {
    const { theme, place } = this.options, a = this.current;
    const { tone, word } = this.options.offline() ? { tone: "needs" as const, word: "reconnecting" } : agentState(a, this.options.question() !== undefined);
    const state = `${theme.mark(tone)} ${theme.tone(tone, word)}`, where = place && width >= 72 ? `   ${theme.muted(place)}` : "";
    const title = this.home ? this.options.title() : `Main ${theme.symbols.mark} ${a.id === "main" ? "Earlier session" : terminalText(a.name)}`;
    return " " + theme.split(`${theme.symbols.brand}${theme.bold("octave")}${title ? `  ${title}` : ""}`, state + where, Math.max(1, width - 2));
  }
  private activity(width: number): Row {
    const a = this.current, { theme } = this.options, { symbols, muted } = theme, turn = this.options.turn(), now = Date.now();
    const behind = a.chatScroll > 0 && !(a.panel && !this.wide) ? `${symbols.down} ${a.chatScroll} lines below ${symbols.dot} Ctrl+L latest` : "";
    const inner = Math.max(1, width - 2), action = behind ? () => this.follow() : undefined;
    if (!this.home && this.options.question()) return { text: ` ${theme.mark("needs")} ${theme.tone("needs", "Main asks a question")}${muted(` ${symbols.dot} Esc to answer`)}`, action: () => this.reveal(this.main.key) };
    if (!a.active || a.archived || this.asked()) return { text: behind ? ` ${muted(behind)}` : "", action };
    const working = this.options.agents().filter(v => v.id !== "main" && v.active && !v.archived).map(v => terminalText(v.name));
    const text = a.id === "main" && a.status === "Waiting for workers" && working.length
      ? `Waiting for ${working.length > 3 ? `${working.length} workers` : working.join(", ").replace(/, ([^,]*)$/, " and $1")}` : a.status;
    const silence = turn ? Math.floor((now - turn.lastSignal) / 1000) : 0;
    const elapsed = [silence >= 10 ? `last signal ${silence} s ago` : "", formatElapsed(now - (a.id === "main" && turn ? turn.startedAt : a.since))].filter(Boolean).join(` ${symbols.dot} `);
    return { text: ` ${theme.split(`${theme.mark("running")} ${theme.tone("running", text)}`, muted(behind || elapsed), inner)}`, action };
  }
  /** Saisie encadrée, seule boîte de l'écran. Une question de l'agent s'y pose : la réponse se donne là où l'on écrit. */
  private composer(width: number, max: number): { rows: Row[]; lines: Map<number, number> } {
    const a = this.current, { theme } = this.options, { symbols, muted, bold } = theme, { editor } = a, inner = this.editorWidth = Math.max(1, width - 2);
    const all = this.editorLines = editor?.render(inner) ?? [], focused = this.zone === "editor";
    // L'éditeur rend sa bordure haute, le texte (décalé d'une marge), sa bordure basse, puis la complétion.
    const found = all.findIndex((line, i) => i > 0 && !line.startsWith(" ")), bottom = found < 0 ? all.length : found;
    const overflow = [all[0], all[bottom]].flatMap(line => /[↑↓] \d+ more/.exec(stripTerminalSequences(line ?? ""))?.[0] ?? []).join("  ");
    const question = this.weigh(), { drafting } = this;
    if (question && this.choice.since === Infinity) this.choice.since = performance.now();
    const card: Row[] = [];
    let hidden = "";
    if (question) {
      const text = wrap(question.text, inner - 2), limit = Math.max(2, Math.floor(max / 3));
      card.push(...text.slice(0, limit).map((line, i) => ({ text: ` ${i === limit - 1 && text.length > limit ? truncateToWidth(line, Math.max(1, inner - 4), "") + symbols.more : line}` })));
      const typed = editor?.getText().trim() ?? "", picked = drafting ? -1 : typed ? /^[1-9]\d*$/.test(typed) ? Number(typed) - 1 : -1 : this.choice.index;
      const count = Math.min(question.options.length, Math.max(1, max - card.length - 4));
      if (count < question.options.length) hidden = `${question.options.length} choices`;
      const top = Math.max(0, Math.min(question.options.length - count, Math.max(0, picked) - Math.floor(count / 2)));
      if (question.options.length) card.push({ text: "" });
      question.options.slice(top, top + count).forEach((option, offset) => {
        const i = top + offset, on = i === picked, lines = on ? wrap(option, inner - 7) : [truncateToWidth(terminalText(option).replace(/\s+/g, " "), Math.max(1, inner - 7), symbols.more)];
        lines.slice(0, 3).forEach((line, n) => { const row = ` ${on && !n ? symbols.mark : " "} ${n ? "  " : bold(String(i + 1).padEnd(2))} ${on ? bold(line) : line}`; card.push({ text: on ? theme.raise(row, inner) : row, action: () => this.options.answer(String(i + 1)) }); });
      });
      card.push({ text: "" });
    }
    const color = question ? (text: string) => theme.tone("needs", text) : theme.line;
    const rows: Row[] = [], lines = new Map<number, number>();
    const room = Math.max(1, max - 2 - card.length), content = all.slice(1, bottom), cursor = Math.max(0, content.findIndex(line => line.includes(CURSOR_MARKER)));
    const from = content.length > room ? Math.max(0, Math.min(cursor - 1, content.length - room)) : 0;
    const visible = content.slice(from, from + room), menu = all.slice(bottom + 1);
    const menuRoom = Math.max(0, max - 2 - card.length - visible.length), chosen = Math.max(0, menu.findIndex(line => line.includes("→ ")));
    const menuTop = menu.length > menuRoom ? Math.max(0, Math.min(menu.length - menuRoom, chosen - Math.floor(menuRoom / 2))) : 0;
    menu.slice(menuTop, menuTop + menuRoom).forEach((line, i) => {
      lines.set(rows.length, bottom + 1 + menuTop + i);
      const on = line.includes("→ "), text = ` ${line.replace("→ ", `${symbols.mark} `)}`;
      rows.push({ text: on ? theme.raise(text, width) : text });
    });
    if (question && drafting) hidden = "Enter sends your message first";
    const label = question ? `${theme.mark("needs")} ${bold(question.count > 1 ? `Question 1 of ${question.count}` : "Question")}` : a.inputLabel ? bold(a.inputLabel) : this.home ? "" : muted("to Main");
    rows.push({ text: theme.edge("top", width, label, muted([hidden, overflow].filter(Boolean).join("  ")), color) });
    for (const row of card) rows.push({ ...row, text: theme.framed(row.text, width, color) });
    const placeholder = a.placeholder ?? (question ? question.options.length ? "Or write your own answer" : "Write your answer"
      : this.options.turn() ? "Steer this turn" : a.status.startsWith("Access") ? "Type /login to connect a provider" : this.home && a.status === "Session closed" ? "This session is closed" : "Write a message");
    visible.forEach((line, i) => {
      lines.set(rows.length, 1 + from + i);
      const own = focused ? line : ` ${stripTerminalSequences(line).trim()}`;
      rows.push({ text: theme.framed(editor?.getText() ? own : `${focused ? truncateToWidth(line, 2, "") : "  "}${muted(placeholder)}`, width, color) });
    });
    const info = a.id === "main" ? a : { ...a, contextPercent: undefined }, percent = info.contextPercent;
    const model = muted([shortModel(info.model), info.effort].filter(Boolean).join(` ${symbols.dot} `));
    const share = percent === undefined ? "" : percent >= 80 ? theme.tone("needs", `${percent}% context`) : muted(`${percent}%`);
    const facts = [[model, percent === undefined ? "" : `${theme.gauge(percent, 8)} ${share}`], [model, share], [model]].map(parts => parts.filter(part => part).join("  "));
    rows.push({ text: theme.edge("bottom", width, "", a.inputLabel ? "" : facts.find(text => visibleWidth(text) + 8 <= width) ?? "", color) });
    return { rows, lines };
  }
  private footer(width: number): TabbedRow {
    const a = this.current, { theme } = this.options, { symbols } = theme, join = theme.ascii ? "/" : "", arrows = `${symbols.up}${join}${symbols.down}`, sides = `${symbols.left}${join}${symbols.right}`;
    if (a.inputActions?.length) {
      const parts: NonNullable<TabbedRow["parts"]> = [];
      let text = " ", x = 1;
      for (const { label, run } of a.inputActions) { parts.push({ x, width: label.length, action: run }); text += `${theme.bold(label)}   `; x += label.length + 3; }
      return { text: `${text}${theme.muted("Esc cancel")}`, parts };
    }
    const help = ["F1", "help"] as const, turn = this.options.turn(), stop = ["Ctrl+C", "stop"] as const;
    const hints: (readonly [string, string])[] = a.inputLabel ? [["Enter", "confirm"], ["Esc", "cancel"]]
      : this.zone === "panel" && a.panel ? [
        ...(a.panel.kind === "cells" ? [[arrows, "cell"], [sides, "code, output"], ["PgDn", "scroll"], ["Ctrl+Y", "copy"]] as const
          : a.panel.kind === "agents" ? [[arrows, "agent"], ["Enter", "open"]] as const
          : a.panel.kind === "vars" ? a.variableDetail ? [[arrows, "item"], ["Enter", "open"], [symbols.left, "back"]] as const : [[arrows, "variable"], ["Enter", "open"]] as const
          : a.panel.kind === "branches" && a.panel.branches?.length ? a.panel.diff ? [["PgDn", "scroll"], ["Enter", "merge or discard"]] as const : [[arrows, "branch"], ["Enter", "see changes"]] as const
          : a.panel.kind === "text" ? [["PgDn", "scroll"]] as const : [["Enter", "refresh"]] as const),
        ...(a.panel.kind === "text" ? [] : [["Shift+Tab", "next tab"]] as const), ["Tab", this.asked() ? "answer" : "write"], ["Esc", a.panel.diff ? "back" : "close"]]
      : a.editor?.isShowingAutocomplete() ? [[arrows, "choose"], ["Tab", "complete"], ["Enter", "run"], ["Esc", "close"]]
      : this.asked() && !this.drafting ? [...(this.options.question()!.options.length ? [[arrows, "choose"]] as const : []), ["Enter", "answer"], stop, help]
      : !this.home ? [["Esc", "back to Main"], ["Tab", "panel"], ...(turn ? [stop] : []), help]
      : a.panel ? [["Enter", turn ? "steer" : "send"], ...(turn ? [stop] : []), ["Tab", "panel"], ["Esc", "close panel"], help]
      : turn ? [["Enter", "steer"], stop, ["Tab", "panel"], ["Ctrl+G", "go to"], ["Ctrl+D", this.options.leave], help]
      : [["Enter", "send"], ["Tab", "panel"], ["Ctrl+G", "go to"], ["Ctrl+D", this.options.leave], help];
    return { text: ` ${hintLine(hints, Math.max(1, width - 2), theme)}` };
  }
  render(width: number): readonly string[] {
    const w = this.width = Math.max(1, width), height = Math.max(1, this.options.rows()), a = this.current, { theme } = this.options;
    if (this.zone === "panel" && !a.panel) this.zone = "editor";
    this.syncFocus(); this.hits = []; this.regions = []; this.editorMap.clear();
    const output: string[] = [], roomy = height >= 16;
    const put = (parts: { row: TabbedRow; width: number }[]) => {
      const y = output.length;
      let x = 0, text = "";
      for (const { row, width: size } of parts) {
        for (const part of row.parts ?? []) if (part.x < size) this.hits.push({ x: x + part.x, y, width: Math.min(part.width, size - part.x), action: part.action });
        if (row.action) this.hits.push({ x, y, width: size, action: row.action });
        if (row.zone) this.regions.push({ x, y, width: size, zone: row.zone });
        text += truncateToWidth(theme.plain(row.text), size, "", true); x += size;
      }
      output.push(text);
    };
    put([{ row: { text: this.header(w) }, width: w }]);
    if (roomy) put([{ row: { text: theme.rule(w) }, width: w }]);
    const panel = a.card ? undefined : a.panel, beside = panel !== undefined && this.wide;
    const side = beside ? Math.floor((w - 3) * 0.48) : 0, left = beside ? w - 3 - side : w;
    const space = Math.max(0, height - output.length - 1);
    const { rows: composer, lines } = this.composer(left, Math.max(3, space - (roomy ? 4 : 2)));
    const activity = this.activity(left), line = roomy || activity.text ? 1 : 0, room = Math.max(0, space - composer.length - line);
    let body: Row[];
    if (a.card) {
      const notes = a.entries.slice(a.card.from).flatMap(entry => this.entryRows(entry, left));
      body = [...a.card.rows(left).map(text => ({ text })), ...(notes.length ? [{ text: "" }, ...notes] : [])];
      // Dans un petit terminal, les étapes se serrent, puis défilent : la dernière dit quoi coller, elle doit rester accessible.
      if (body.length > room) body = body.filter(row => row.text.trim());
      this.cardPage = room;
      const scroll = a.card.scroll = Math.max(0, Math.min(a.card.scroll ?? 0, body.length - room)), rest = body.length - scroll - room;
      body = body.slice(scroll, scroll + room);
      if (rest > 0 && room > 1) body[room - 1] = { text: theme.muted(` ${theme.symbols.down} ${rest + 1} more lines ${theme.symbols.dot} PgDn`) };
    } else if (panel && !beside) body = this.panelRows(Math.max(1, left - 2), room).map(row => ({ ...shift(row), zone: "panel" as const }));
    else body = (a.entries.some(entry => entry.kind !== "note") || a.id !== "main" ? this.viewport(this.thread(left, room), room) : this.welcome(left, room)).map(row => ({ ...row, zone: "thread" as const }));
    while (body.length < room) body.push({ text: "" });
    const column: TabbedRow[] = [...body.slice(0, room), ...(line ? [activity] : []), ...composer];
    const start = output.length + column.length - composer.length;
    for (const [row, index] of lines) this.editorMap.set(start + row, index);
    const pane = beside ? this.panelRows(side - 1, column.length) : [];
    column.forEach((row, i) => put(beside ? [{ row, width: left }, { row: { text: ` ${theme.line(theme.symbols.bar)} ` }, width: 3 }, { row: { ...(pane[i] ?? { text: "" }), zone: "panel" }, width: side }] : [{ row, width: w }]));
    put([{ row: this.footer(w), width: w }]);
    return output.slice(0, height);
  }
}
/** Ligne dont plusieurs morceaux se cliquent, comme une rangée d'onglets. */
interface TabbedRow extends Row { parts?: { x: number; width: number; action: () => void }[] }
const shift = (row: TabbedRow): TabbedRow => ({ ...row, text: ` ${row.text}`, ...(row.parts ? { parts: row.parts.map(part => ({ ...part, x: part.x + 1 })) } : {}) });
