import { CURSOR_MARKER, Text, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Component, Editor, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { fitCellLabel, terminalText } from "./chat-cells.ts";
import type { ChatCells, ObservedCell } from "./chat-cells.ts";
import type { PythonVariables, PythonValue, PythonValueRequest } from "./chat-python.ts";

const muted = (s: string) => `\x1b[90m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const selected = (s: string) => `\x1b[1;4m${s}\x1b[0m`;
const fit = (s: string, width: number) => truncateToWidth(s, Math.max(0, width), "", true);
const lines = (s: string, width: number) => new Text(terminalText(s), 0, 0).render(Math.max(1, width));
const spinner = () => [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"][Math.floor(Date.now() / 120) % 10]!;
const channelNames = ["Code", "stdout", "Résultat", "Erreur", "Retour outil"];
const cellHeading = (heading: string, cell: ObservedCell, width: number): string => {
  const label = fitCellLabel(cell.label, width - visibleWidth(heading) - 3);
  return label ? `${heading} · ${label}` : heading;
};

const cellStatus = (cell: ObservedCell) => ({ ok: "ok", error: "erreur", running: "en cours", interrupted: "interrompue" })[cell.status];

const defaultChannel = (cell?: ObservedCell) => {
  if (!cell) return 0;
  if (cell.status === "error") return 3;
  if (cell.outputs.result) return 2;
  if (cell.outputs.stdout) return 1;
  return cell.outputs.stderr ? 3 : 0;
};

// Trois lignes partagées, en réservant une ligne à chaque canal non vide.
function cellPreview(cell: ObservedCell, width: number, inspect: (channel: number) => void): DisplayRow[] {
  const { stdout, stderr, result, erreur, message, traceback } = cell.outputs;
  const error = [erreur, message].filter(Boolean).join(": ") || traceback?.trimEnd().split("\n").at(-1);
  const sections = [
    { label: "Sortie", channel: 1, value: stdout, color: 90 },
    { label: "stderr", channel: 3, value: stderr, color: 33 },
    { label: "Résultat", channel: 2, value: result, color: 36 },
    { label: "Erreur", channel: 3, value: error, color: 31 },
  ].filter(section => section.value?.trim());
  const prefix = width < 28 ? "  " : "  │ ";
  const rows: DisplayRow[] = [];
  let more: number | undefined;
  for (const [index, section] of sections.entries()) {
    const budget = Math.max(1, 3 - rows.length - (sections.length - index - 1));
    const label = section.label.padEnd(width < 28 ? 0 : 8) + " ";
    const room = Math.max(1, width - prefix.length - label.length);
    const parts = terminalText(section.value!).replace(/^(?:[ \t]*\n)+/, "").replaceAll("\t", "    ").trimEnd().split("\n", budget + 1);
    for (const [i, part] of parts.slice(0, budget).entries()) {
      const caption = i ? " ".repeat(label.length) : `\x1b[${section.color}m${label}\x1b[0m`;
      const line = truncateToWidth(part, room, "…");
      if (part !== line || parts.length > budget) more ??= section.channel;
      rows.push({ text: muted(prefix) + caption + line });
    }
  }
  if (traceback) more = 3;
  if (more !== undefined || cell.captureTruncated) {
    const note = cell.captureTruncated ? "capture tronquée" : "voir le détail";
    rows.push({ text: muted(`  ↳ /cells ${cell.number} · ${note}`), action: () => inspect(more ?? defaultChannel(cell)) });
  }
  return rows;
}

export interface ChatEntry { component?: Component; cell?: number }
export interface WorkspaceAgent {
  key: string; id: string; session: number; name: string; model: string;
  effort?: string;
  contextPercent?: number;
  inputLabel?: string;
  inputActions?: readonly { label: string; run: () => void }[];
  status: string; active: boolean; since: number; archived: boolean;
  editor?: Editor; entries: ChatEntry[];
  panel?: { kind: "cells" | "vars" | "text"; title?: string; text?: string; collapsed?: boolean };
  selectedCell?: number; channel: number; inspectorScroll: number; chatScroll: number;
  chatAnchor?: { key: string; scroll: number };
  variables?: { at: number; data: PythonVariables }; variableNote?: string; variableFilter: string;
  variableDetail?: { at: number; data: PythonValue }; selectedVariable?: string; selectedChild?: number;
}
interface Options { agents: () => WorkspaceAgent[]; rows: () => number; redraw: () => void; busy: () => boolean;
  showTools: () => boolean; supportsVars: boolean;
  turn: () => { startedAt: number; lastSignal: number } | undefined; cells: ChatCells; inspect: (key: string, request: PythonValueRequest) => void }
interface DisplayRow { text: string; action?: () => void; zone?: "conversation" | "inspecteur"; anchor?: string }
interface Hit { x: number; y: number; width: number; action: () => void }

/** Fixed application-owned viewport. Pi still owns editing, key decoding and mouse selection. */
export class ChatLayout implements Component {
  readonly capturesViewportInput = true;
  private hasFocus = false;
  private selectedKey?: string;
  private zone: "editor" | "tabs" | "tree" | "conversation" | "inspecteur" = "editor";
  private readonly expanded = new Set<number>();
  private hits: Hit[] = [];
  private regions: { x: number; y: number; width: number; zone: "conversation" | "inspecteur" }[] = [];
  private editorRect = { x: 0, y: 0, width: 1, height: 0, offset: 0 };
  private editorDrag = false;
  private editorLines: readonly string[] = [];
  private variableAnchors: number[] = [];
  private inspectorPage = 1;
  private readonly options: Options;

  constructor(options: Options) { this.options = options; }
  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) { this.hasFocus = value; this.syncFocus(); }
  get current(): WorkspaceAgent { return this.options.agents().find(a => a.key === this.selectedKey) ?? this.options.agents().findLast(a => a.id === "main")!; }
  private syncFocus(): void {
    for (const a of this.options.agents()) if (a.editor) a.editor.focused = this.hasFocus && a === this.current && this.zone === "editor";
  }
  select(key: string, zone: typeof this.zone = "editor"): void {
    if (!this.options.agents().some(a => a.key === key)) return;
    this.selectedKey = key; this.zone = zone; this.syncFocus(); this.options.redraw();
  }
  private focus(zone: typeof this.zone): void { this.zone = zone; this.syncFocus(); this.options.redraw(); }
  invalidate(): void { for (const a of this.options.agents()) { a.editor?.invalidate(); for (const e of a.entries) e.component?.invalidate(); } }
  private ownCells(): readonly ObservedCell[] { return this.options.cells.list().filter(c => c.runtime === this.current.key); }
  private cell(): ObservedCell | undefined { const c = this.options.cells.get(this.current.selectedCell ?? -1); return c?.runtime === this.current.key ? c : undefined; }
  private toggle(number?: number): void {
    const panel = this.current.panel;
    if (panel?.kind === "cells") {
      if (number !== undefined && number !== this.current.selectedCell) this.showCells(number);
      else { panel.collapsed = !panel.collapsed; this.options.redraw(); }
      return;
    }
    const n = number ?? this.current.entries.findLast(entry => entry.cell !== undefined)?.cell;
    if (n !== undefined) {
      const opening = !this.expanded.has(n);
      if (opening) this.expanded.add(n); else this.expanded.delete(n);
      if (opening) {
        const index = this.current.entries.findIndex(e => e.cell === n);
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
      this.current.panel = { kind: "text", title: "Archive de cellule", text: this.options.cells.detail(cell) }; this.options.redraw(); return;
    }
    if (cell && this.options.agents().some(a => a.key === cell.runtime)) this.select(cell.runtime);
    const a = this.current;
    const own = this.ownCells();
    const latest = own.findLast(c => c.phase !== "bootstrap" && !c.phase.startsWith("inspection"));
    a.panel = { kind: "cells" }; a.selectedCell = number ?? latest?.number ?? own.at(-1)?.number;
    a.channel = channel ?? defaultChannel(this.cell());
    a.inspectorScroll = 0;
    this.options.redraw();
  }
  follow(): void {
    this.current.chatAnchor = undefined;
    this.current.chatScroll = 0;
    this.closePanel();
  }
  closePanel(): void { this.current.panel = undefined; this.focus("editor"); }
  showAgents(): void { this.focus("tree"); }
  copyText(): string {
    const cell = this.cell();
    if (!cell) throw new Error("Aucune cellule sélectionnée ; /cells ouvre l’inspecteur.");
    return this.channelText(cell);
  }
  private channelText(cell: ObservedCell): string {
    const a = this.current;
    if (a.channel === 0) return cell.code;
    if (a.channel === 1) return cell.outputs.stdout ?? "";
    if (a.channel === 2) return cell.outputs.result ?? "";
    if (a.channel === 4) return cell.modelPreview ?? "Retour d’outil non observé pour cette cellule locale.";
    return [cell.outputs.erreur, cell.outputs.message, cell.outputs.traceback, cell.outputs.stderr].filter(Boolean).join("\n");
  }
  handleInput(data: string): void {
    const a = this.current, editor = a.editor;
    if (matchesKey(data, "ctrl+l") || matchesKey(data, "ctrl+end")) { this.follow(); return; }
    if (matchesKey(data, "ctrl+t")) { this.toggle(); return; }
    if (matchesKey(data, "escape")) {
      if (this.zone === "editor" && editor?.isShowingAutocomplete()) editor.handleInput(data);
      else this.closePanel();
      return;
    }
    if ((matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) && !(this.zone === "editor" && editor?.isShowingAutocomplete())) {
      const direction = matchesKey(data, "pageUp") ? -1 : 1;
      if (this.zone === "inspecteur" || (this.zone === "editor" && a.panel)) {
        const step = Math.max(1, this.inspectorPage - 1);
        a.inspectorScroll = Math.max(0, a.inspectorScroll + direction * step);
      }
      else a.chatScroll = Math.max(0, a.chatScroll - direction * 10);
      this.options.redraw(); return;
    }
    if (this.zone === "editor" && editor) {
      if (matchesKey(data, "down")) this.editorLines = editor.render(this.editorRect.width);
      const cursorRow = this.editorLines.findIndex(s => s.includes(CURSOR_MARKER));
      const position = editor.getCursor(), logicalLines = editor.getLines();
      const lastLogical = position.line === logicalLines.length - 1;
      const cursorColumn = cursorRow < 0 ? 0 : visibleWidth(this.editorLines[cursorRow]!.split(CURSOR_MARKER)[0]!);
      const remaining = visibleWidth((logicalLines.at(-1) ?? "").slice(position.col));
      if (matchesKey(data, "down") && !editor.isShowingAutocomplete() && !editor.getText().trimStart().startsWith("/") && lastLogical && remaining <= Math.max(0, this.editorRect.width - editor.getPaddingX() - cursorColumn) && cursorRow >= this.editorLines.length - 2) {
        // L’éditeur restaure le brouillon en redescendant dans l’historique.
        const before = editor.getText();
        editor.handleInput(data);
        if (editor.getText() === before) this.focus("tabs");
        else this.options.redraw();
        return;
      }
      if (matchesKey(data, "tab") && !editor.isShowingAutocomplete() && !editor.getText().trimStart().startsWith("/")) { this.focus(a.panel ? "inspecteur" : "conversation"); return; }
      editor.handleInput(data);
    } else if (this.zone === "tabs" || this.zone === "tree") {
      const agents = this.options.agents(), index = agents.indexOf(a);
      if (this.zone === "tabs" && (matchesKey(data, "up") || matchesKey(data, "enter"))) this.focus("editor");
      else if (this.zone === "tree" && matchesKey(data, "enter")) this.focus("editor");
      else if (matchesKey(data, "left") || (this.zone === "tree" && matchesKey(data, "up"))) this.select(agents[(index + agents.length - 1) % agents.length]!.key, this.zone);
      else if (matchesKey(data, "right") || (this.zone === "tree" && matchesKey(data, "down"))) this.select(agents[(index + 1) % agents.length]!.key, this.zone);
    } else {
      const direction = matchesKey(data, "up") ? -1 : matchesKey(data, "down") ? 1 : 0;
      if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) this.focus("editor");
      else if (a.panel?.kind === "cells" && this.zone === "inspecteur" && direction) {
        const cells = this.ownCells(), index = cells.findIndex(c => c.number === a.selectedCell);
        a.selectedCell = cells[Math.max(0, Math.min(cells.length - 1, index + direction))]?.number;
        a.inspectorScroll = 0;
        a.panel.collapsed = false;
        a.channel = defaultChannel(this.cell());
      } else if (a.panel?.kind === "vars" && this.zone === "inspecteur" && (direction || matchesKey(data, "enter") || matchesKey(data, "left") || matchesKey(data, "right"))) {
        const detail = a.variableDetail?.data;
        if (detail) {
          if (matchesKey(data, "left")) {
            if (detail.path.length) this.options.inspect(a.key, { name: detail.name, path: detail.path.slice(0, -1), offset: 0 });
            else { a.variableDetail = undefined; a.inspectorScroll = 0; }
          } else if (matchesKey(data, "right") && detail.next !== null) this.options.inspect(a.key, { name: detail.name, path: detail.path, offset: detail.next });
          else if (direction) {
            a.selectedChild = Math.max(0, Math.min(detail.children.length - 1, (a.selectedChild ?? 0) + direction));
            a.inspectorScroll = this.variableAnchors[a.selectedChild] ?? 0;
          }
          else if (matchesKey(data, "enter")) {
            const child = detail.children[a.selectedChild ?? 0];
            if (child?.expandable) this.options.inspect(a.key, { name: detail.name, path: [...detail.path, child.index], offset: 0 });
          }
        } else {
          const vars = a.variables?.data.variables.filter(v => !a.variableFilter || v.name.includes(a.variableFilter)) ?? [];
          const index = Math.max(0, vars.findIndex(v => v.name === a.selectedVariable));
          if (direction) {
            const next = Math.max(0, Math.min(vars.length - 1, index + direction));
            a.selectedVariable = vars[next]?.name; a.inspectorScroll = this.variableAnchors[next] ?? 0;
          }
          else if (matchesKey(data, "enter") && vars.length) this.options.inspect(a.key, { name: vars[index]!.name, path: [], offset: 0 });
        }
      } else if (matchesKey(data, "left") || matchesKey(data, "right")) {
        a.channel = (a.channel + (matchesKey(data, "left") ? 4 : 1)) % 5;
        a.inspectorScroll = 0;
      } else if (matchesKey(data, "enter")) this.toggle();
      else {
        const delta = direction || (matchesKey(data, "pageUp") ? -10 : matchesKey(data, "pageDown") ? 10 : 0);
        if (this.zone === "inspecteur") a.inspectorScroll = Math.max(0, a.inspectorScroll + delta);
        else a.chatScroll = Math.max(0, a.chatScroll - delta);
      }
    }
    this.options.redraw();
  }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const rect = this.editorRect;
    if (event.type === "wheel") {
      if (this.current.editor?.isShowingAutocomplete() && event.x >= rect.x && event.x < rect.x + rect.width && event.y >= rect.y && event.y < rect.y + rect.height) {
        const result = this.current.editor.handleMouse({ ...event, x: event.x - rect.x, y: event.y - rect.y + rect.offset, width: rect.width, height: this.editorLines.length });
        if (result?.handled) return { handled: true, render: true };
      }
      const region = this.regions.find(r => r.y === event.y && event.x >= r.x && event.x < r.x + r.width);
      const delta = event.wheelDelta ?? 0;
      if (region?.zone === "inspecteur") this.current.inspectorScroll = Math.max(0, this.current.inspectorScroll + delta);
      else this.current.chatScroll = Math.max(0, this.current.chatScroll - delta);
      this.options.redraw(); return { handled: true, render: true };
    }
    if (this.editorDrag || (event.x >= rect.x && event.x < rect.x + rect.width && event.y >= rect.y && event.y < rect.y + rect.height)) {
      this.focus("editor");
      const result = this.current.editor?.handleMouse({ ...event, x: event.x - rect.x, y: event.y - rect.y + rect.offset, width: rect.width, height: this.editorLines.length });
      this.editorDrag = event.type !== "release" && (this.editorDrag || result?.capture === true);
      return { handled: true, capture: this.editorDrag, render: true };
    }
    const hit = this.hits.find(h => h.y === event.y && event.x >= h.x && event.x < h.x + h.width);
    if (hit && event.button === "left") {
      if (event.type === "click") hit.action();
      return { handled: true, render: event.type === "click" };
    }
    return undefined; // Keep Pi's native text selection and copy on ordinary message text.
  }
  private transcript(width: number, height: number): DisplayRow[] {
    const { entries, panel, chatScroll } = this.current;
    const groups: DisplayRow[][] = [];
    let count = 0;
    // Au direct, ne remettre en page que la fin visible du fil à chaque événement.
    // En lecture, conserver les ancres absolues malgré les nouvelles réponses.
    for (let index = entries.length - 1; index >= 0 && (chatScroll > 0 || count < height); --index) {
      const entry = entries[index]!, rows: DisplayRow[] = [];
      if (entry.cell !== undefined) {
        const c = this.options.cells.get(entry.cell);
        if (!c) rows.push({ text: muted(`#${entry.cell} · copie expirée`) });
        else {
          const open = this.expanded.has(c.number) && panel?.kind !== "cells";
          const duration = this.options.showTools() && c.durationMs !== undefined ? ` · ${c.durationMs} ms` : "";
          const heading = `${open ? "▾" : "▸"} Python #${c.number} · ${cellStatus(c)}${duration}${c.phase === "bootstrap" ? " · préparation" : c.phase.startsWith("inspection") ? " · inspection locale" : ""}${c.closed ? " · copie" : ""}`;
          const label = panel?.kind === "cells" ? heading : cellHeading(heading, c, width);
          rows.push({ text: c.status === "error" ? bold(label) : muted(label), action: () => this.toggle(c.number) });
          if (open) for (const text of lines(c.code, width)) rows.push({ text });
          const readingOutput = panel?.kind === "cells" && this.current.selectedCell === c.number && this.current.channel !== 0;
          if (!readingOutput && (c.status === "ok" || c.status === "error")) {
            rows.push(...cellPreview(c, width, channel => this.showCells(c.number, channel)));
          }
        }
      } else if (entry.component) {
        for (const text of entry.component.render(width)) rows.push({ text });
      }
      if (chatScroll > 0) rows.forEach((row, i) => { row.anchor = `${index}/${i}`; });
      count += rows.length;
      groups.push(rows);
    }
    return groups.reverse().flat();
  }
  private inspector(width: number, height: number): DisplayRow[] {
    const a = this.current, panel = a.panel!, rows: DisplayRow[] = [];
    let body: readonly (string | DisplayRow)[] = [];
    if (panel.kind === "cells") {
      const own = this.ownCells(), c = this.cell(), index = own.findIndex(x => x.number === a.selectedCell);
      rows.push({ text: bold(`CELLULES${c ? " #" + c.number : ""} · copie${c?.captureTruncated || c?.codeTruncated ? " tronquée" : ""}`), action: c ? () => this.toggle(c.number) : undefined });
      const count = height < 9 ? 0 : Math.max(1, Math.min(4, Math.floor(height / 4))), top = Math.max(0, index - count + 1);
      for (const cell of own.slice(top, top + count)) {
        const open = c === cell && !panel.collapsed, heading = `${c === cell ? "›" : " "} ${open ? "▾" : "▸"} #${cell.number} · ${cellStatus(cell)}`;
        rows.push({ text: (c === cell ? selected : muted)(c === cell && open && a.channel === 0 ? heading : cellHeading(heading, cell, width)),
          action: () => this.toggle(cell.number) });
      }
      if (height >= 12) rows.push({ text: muted(`${own.length} retenues · ${this.options.cells.omitted} expirées`) });
      if (c) {
        rows.push({ text: muted(truncateToWidth(height < 9 || width < 48 ? `[${channelNames[a.channel]}] · ←→ canal` : channelNames.map((name, i) => i === a.channel ? `[${name}]` : name).join("  "), width)) });
        const note = c.closed ? "Copie · kernel fermé" : c.status === "running" ? "Cellule en cours" : "Copie conservée";
        if (height >= 7) rows.push({ text: muted(truncateToWidth(`${note}${c.captureTruncated ? " · tronquée" : ""}`, width)) });
        body = lines(!panel.collapsed ? this.channelText(c) || "Aucune sortie sur ce canal." : "Cellule repliée · cliquer sur son en-tête.", width);
      } else body = lines(a.selectedCell === undefined ? "Aucune cellule observée." : "Cellule absente ou expirée ; choisir une autre cellule.", width);
    } else if (panel.kind === "vars") {
      this.variableAnchors = [];
      rows.push({ text: bold("VARIABLES") });
      const detail = a.variableDetail?.data;
      if (detail) {
        rows.push({ text: muted("← variables"), action: () => { a.variableDetail = undefined; a.inspectorScroll = 0; this.options.redraw(); } });
        rows.push({ text: bold(truncateToWidth(`${detail.name} · ${detail.type}`, width)) });
        if (height >= 10) rows.push({ text: muted(`Instantané ${new Date(a.variableDetail!.at).toLocaleTimeString("fr-FR")} · niveau ${detail.path.length}`) });
        if (height >= 8) rows.push({ text: muted("← parent · → suite · Entrée ouvrir") });
        if (detail.omitted) rows.push({ text: muted(`${detail.omitted} éléments/caractères hors limite`) });
        if (detail.next !== null) rows.push({ text: bold("→ Page suivante"), action: () => this.options.inspect(a.key, { name: detail.name, path: detail.path, offset: detail.next! }) });
        const detailRows: DisplayRow[] = lines(detail.text ?? detail.preview, width).map(text => ({ text }));
        detail.children.forEach((c, i) => {
          this.variableAnchors.push(detailRows.length);
          detailRows.push(...lines(`${i === (a.selectedChild ?? 0) ? "›" : " "} ${c.expandable ? "▸" : "·"} ${c.label} · ${c.type}\n    ${c.preview}`, width).map(text => ({ text: i === (a.selectedChild ?? 0) ? bold(text) : text,
            action: c.expandable ? () => this.options.inspect(a.key, { name: detail.name, path: [...detail.path, c.index], offset: 0 }) : undefined })));
        });
        if (detail.path.length) detailRows.push({ text: muted("← Parent"), action: () => this.options.inspect(a.key, { name: detail.name, path: detail.path.slice(0, -1), offset: 0 }) });
        detailRows.push({ text: muted(`${detail.total} éléments/caractères · ${detail.omitted} hors limite`) });
        body = detailRows;
      } else if (a.variables) {
        rows.push(...lines(`Instantané local · ${new Date(a.variables.at).toLocaleTimeString("fr-FR")}`, width).map(text => ({ text: muted(text) })));
        const vars = a.variables.data.variables.filter(v => !a.variableFilter || v.name.includes(a.variableFilter));
        const varRows: DisplayRow[] = [];
        vars.forEach((v, i) => {
          this.variableAnchors.push(varRows.length);
          varRows.push(...lines(`${v.name === a.selectedVariable || !a.selectedVariable && i === 0 ? "›" : " "} ▸ ${v.name} · ${v.type}\n    ${v.preview}\n`, width).map(text => ({ text, action: () => this.options.inspect(a.key, { name: v.name, path: [], offset: 0 }) })));
        });
        body = varRows;
        body = [...body, `${a.variables.data.omitted} noms omis.`];
      }
      body = [...lines(a.variableNote ?? "", width), ...body];
      if (!a.variables && !a.variableNote) body = lines("/vars actualise les variables de cet agent lorsqu’il est au repos.", width);
    } else { rows.push({ text: bold(panel.title ?? "Inspecteur") }); body = lines(panel.text ?? "", width); }
    const room = this.inspectorPage = Math.max(1, height - rows.length);
    a.inspectorScroll = Math.min(a.inspectorScroll, Math.max(0, body.length - room));
    rows.push(...body.slice(a.inspectorScroll, a.inspectorScroll + room).map(value => typeof value === "string" ? { text: value } : value));
    return rows;
  }
  render(width: number): readonly string[] {
    const w = Math.max(1, width), height = Math.max(1, this.options.rows()), a = this.current;
    this.syncFocus(); this.hits = []; this.regions = [];
    const agents = this.options.agents();
    const treeWidth = agents.length === 1 ? 0 : w >= 85 ? 23 : w >= 55 ? 16 : 0, left = treeWidth ? treeWidth + 2 : 0, right = Math.max(1, w - left);
    this.editorLines = a.editor?.render(right) ?? [];
    const maxEditor = Math.max(1, height - 8), cursor = this.editorLines.findIndex(s => s.includes(CURSOR_MARKER));
    const editorOffset = this.editorLines.length > maxEditor ? Math.max(0, Math.min(cursor - 1, this.editorLines.length - maxEditor)) : 0;
    const editorRows = this.editorLines.slice(editorOffset, editorOffset + maxEditor);
    const turn = this.options.turn(), now = Date.now();
    const since = a.id === "main" && !a.archived && turn ? turn.startedAt : a.active ? a.since : undefined;
    const status = `${a.active ? spinner() + " " : ""}${a.status}${a.contextPercent === undefined ? "" : ` · contexte ${a.contextPercent} %`}${a.effort ? ` · effort ${a.effort}` : ""}${since === undefined ? "" : ` · ${Math.floor((now - since) / 1000)} s`}${a.archived ? " · ancienne session" : ""}`;
    const silence = turn ? Math.floor((now - turn.lastSignal) / 1000) : 0;
    const signal = silence >= 10 ? `dernier signal il y a ${silence} s` : "";
    const header = signal ? `${status} · ${signal}` : status;
    const output = [fit(bold(`OCTAVE · ${a.model || "initialisation"}`), w)];
    if (visibleWidth(header) > w && signal) output.push(fit(status, w), fit(signal, w));
    else output.push(fit(header, w));
    const bodyHeight = Math.max(0, height - editorRows.length - output.length - 3);
    const treeRows: DisplayRow[] = [{ text: bold("AGENTS") }, { text: "" }];
    for (const view of agents) {
      treeRows.push({ text: (view === a ? selected : (s: string) => s)(`${view === a ? "›" : " "} ${view.id === "main" ? "" : "└─ "}${terminalText(view.name)}${view.archived ? " · archive" : ""}`), action: () => this.select(view.key) });
      treeRows.push({ text: muted(`  ${view.active ? spinner() + " " : ""}${view.status}`) });
    }
    const selectedTreeRow = Math.max(0, agents.indexOf(a) * 2 + 2), treeTop = selectedTreeRow >= bodyHeight ? selectedTreeRow - bodyHeight + 1 : 0;
    const append = (parts: { row: DisplayRow; width: number }[], sidebar?: DisplayRow) => {
      let x = 0; const y = output.length; let text = "";
      const add = (r: DisplayRow, room: number) => {
        if (r.action) this.hits.push({ x, y, width: room, action: r.action });
        if (r.zone) this.regions.push({ x, y, width: room, zone: r.zone });
        text += fit(r.text, room); x += room;
      };
      if (treeWidth) { add(sidebar ?? { text: "" }, treeWidth); add({ text: muted("│ ") }, 2); }
      for (const part of parts) add(part.row, part.width);
      output.push(fit(text, w));
    };
    const viewport = (rows: DisplayRow[], room: number, scroll: number) => {
      const end = Math.max(0, rows.length - room);
      let start = Math.max(0, end - scroll);
      if (scroll > 0 && a.chatAnchor) {
        let anchor = rows.findIndex(r => r.anchor === a.chatAnchor!.key);
        if (anchor < 0) anchor = rows.findIndex(r => r.anchor?.startsWith(a.chatAnchor!.key.split("/")[0] + "/"));
        if (anchor >= 0) start = Math.max(0, Math.min(end, anchor - (scroll - a.chatAnchor.scroll)));
      }
      if (scroll > 0 && start < end && rows[start]?.anchor) {
        a.chatScroll = end - start;
        a.chatAnchor = { key: rows[start]!.anchor!, scroll: a.chatScroll };
      }
      else if (start >= end) { a.chatScroll = 0; a.chatAnchor = undefined; }
      return Array.from({ length: Math.max(0, room) }, (_, i) => rows[start + i] ?? { text: "" });
    };
    let body: { row: DisplayRow; width: number }[][];
    if (!a.panel) body = viewport(this.transcript(right, bodyHeight), bodyHeight, a.chatScroll).map(r => [{ row: { ...r, zone: "conversation" }, width: right }]);
    else if (right >= 84) {
      const panelWidth = Math.floor(right * 0.56), chatWidth = right - panelWidth - 3;
      const chat = viewport(this.transcript(chatWidth, bodyHeight), bodyHeight, a.chatScroll), pane = this.inspector(panelWidth, bodyHeight);
      body = chat.map((r, i) => [{ row: { ...r, zone: "conversation" }, width: chatWidth }, { row: { text: muted(" │ ") }, width: 3 }, { row: { ...(pane[i] ?? { text: "" }), zone: "inspecteur" }, width: panelWidth }]);
    } else {
      const chatHeight = Math.max(0, Math.floor((bodyHeight - 1) * 0.4)), paneHeight = Math.max(0, bodyHeight - chatHeight - 1);
      body = [...viewport(this.transcript(right, chatHeight), chatHeight, a.chatScroll).map(r => ({ ...r, zone: "conversation" as const })), { text: muted("─".repeat(right)) }, ...this.inspector(right, paneHeight).map(r => ({ ...r, zone: "inspecteur" as const }))].slice(0, bodyHeight).map(row => [{ row, width: right }]);
      while (body.length < bodyHeight) body.push([{ row: { text: "" }, width: right }]);
    }
    body.forEach((parts, i) => append(parts, treeRows[treeTop + i]));
    const inputHint = `Message au Principal${a.id !== "main" ? ` · consultation de ${terminalText(a.name)}` : ""} · /cells${this.options.supportsVars ? " · /vars" : ""}`;
    const scrollHint = a.chatScroll > 0 ? `Ctrl+L direct · ${a.chatScroll} lignes plus bas · ` : "";
    append([{ row: { text: muted(a.inputLabel ?? (scrollHint + inputHint)) }, width: right }]);
    this.editorRect = { x: left, y: output.length, width: right, height: editorRows.length, offset: editorOffset };
    for (const text of editorRows) append([{ row: { text }, width: right }]);
    const tabs = agents.filter(v => v.session === a.session), tabRows: { row: DisplayRow; width: number }[] = [];
    const maxTabs = Math.max(1, Math.floor(right / 20)), index = tabs.indexOf(a), top = Math.max(0, index - maxTabs + 1);
    let remaining = right;
    for (const view of tabs.slice(top, top + maxTabs)) {
      const label = `${view === a ? "[ " : "  "}${terminalText(view.name)}${view.active ? " " + spinner() : ""}${view === a ? " ]" : "  "} `;
      const size = Math.min(remaining, visibleWidth(label)); remaining -= size;
      tabRows.push({ row: { text: (view === a ? this.zone === "tabs" ? selected : bold : muted)(label), action: () => this.select(view.key, "tabs") }, width: size });
    }
    const tabHint = this.zone === "tabs" ? " ←→ agent · ↑ saisir" : agents.length === 1 ? " F1 aide · PgUp/PgDn défiler" : " ↓ agents · F1 aide";
    if (remaining) tabRows.push({ row: { text: muted(tabHint) }, width: remaining });
    append(tabRows);
    if (a.inputActions?.length) {
      let available = right;
      append(a.inputActions.map(({ label, run }) => {
        const width = Math.min(available, visibleWidth(label) + 2);
        available -= width;
        return { row: { text: bold(label), action: run }, width };
      }).filter(part => part.width > 0));
    } else {
      const interrupt = turn ? "Ctrl+C arrêter le tour" : "Ctrl+C ×2 quitter";
      const hint = a.inputLabel ? "Entrée valider · Échap annuler"
        : this.zone === "tabs" ? "←→ changer d’agent · ↑ revenir à la saisie"
        : this.zone === "tree" ? "↑↓ changer d’agent · Entrée saisir"
        : this.zone === "conversation" ? "↑↓ défiler · Tab saisir · Ctrl+L direct"
        : a.panel?.kind === "cells" && this.zone === "inspecteur" ? "←→ canal · ↑↓ cellule · Tab saisir · Échap fermer"
        : a.panel ? "Échap fermer · Tab naviguer · PgUp/PgDn défiler"
        : this.options.busy() ? `${interrupt} · brouillon conservé · Ctrl+O cellules`
        : `Entrée envoyer · Alt+Entrée ligne · ${interrupt}`;
      append([{ row: { text: muted(hint) }, width: right }]);
    }
    return output.slice(0, height);
  }
}
