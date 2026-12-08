import { Text, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";
import { terminalText } from "./chat-cells.ts";

export interface PanelEntry { key: string; label: string; detail: string }
export interface PanelContent { title: string; text?: string; entries?: readonly PanelEntry[] }

/** Small responsive overlay. All async output keeps going to the underlying transcript. */
export class ChatPanel implements Component {
  private selected = 0;
  private offset = 0;
  private detail = false;
  private selectedKey?: string;
  private readonly content: () => PanelContent;
  private readonly rows: () => number;
  private readonly changed: () => void;
  private readonly dismissed: () => void;
  constructor(content: () => PanelContent, rows: () => number, changed: () => void, dismissed: () => void) {
    this.content = content; this.rows = rows; this.changed = changed; this.dismissed = dismissed;
  }
  invalidate(): void {}
  handleInput(data: string): void {
    const entries = this.content().entries;
    if (matchesKey(data, "escape")) { this.dismissed(); return; }
    if ((matchesKey(data, "left") || matchesKey(data, "backspace")) && entries && this.detail) {
      this.detail = false; this.offset = 0;
    } else if (matchesKey(data, "enter") && entries?.length && !this.detail) { this.detail = true; this.selectedKey = entries[this.selected]?.key; this.offset = 0; }
    else {
      const page = Math.max(1, this.height() - 3);
      const delta = matchesKey(data, "up") ? -1 : matchesKey(data, "down") ? 1
        : matchesKey(data, "pageUp") ? -page : matchesKey(data, "pageDown") ? page : 0;
      if (entries && !this.detail) {
        this.selected = Math.max(0, Math.min(entries.length - 1, matchesKey(data, "home") ? 0
          : matchesKey(data, "end") ? entries.length - 1 : this.selected + delta));
      } else {
        this.offset = Math.max(0, matchesKey(data, "home") ? 0 : matchesKey(data, "end") ? Number.MAX_SAFE_INTEGER : this.offset + delta);
      }
    }
    this.changed();
  }
  private height(): number { return Math.max(3, Math.floor(this.rows() * 0.8)); }
  render(width: number): readonly string[] {
    const content = this.content(), room = Math.max(1, this.height() - 2);
    const header = truncateToWidth(terminalText(content.title), width);
    let body: readonly string[];
    if (content.entries && !this.detail) {
      this.selected = Math.max(0, Math.min(content.entries.length - 1, this.selected));
      const top = Math.max(0, this.selected - room + 1);
      body = content.entries.slice(top, top + room).map((entry, index) =>
        truncateToWidth(`${top + index === this.selected ? "›" : " "} ${terminalText(entry.label)}`, width));
      if (!body.length) body = ["Aucune cellule observée."];
    } else {
      const text = this.detail ? content.entries?.find(entry => entry.key === this.selectedKey)?.detail ?? "Cellule expirée de cette copie TUI." : content.text ?? "";
      const lines = new Text(terminalText(text), 0, 0).render(Math.max(1, width));
      this.offset = Math.min(this.offset, Math.max(0, lines.length - room));
      body = lines.slice(this.offset, this.offset + room);
    }
    const footer = content.entries && !this.detail ? "↑↓ sélectionner · Entrée détail · Échap fermer"
      : "↑↓ / PgUp PgDn défiler · ← liste · Échap fermer";
    return [header, ...body, ...Array(Math.max(0, room - body.length)).fill(""), truncateToWidth(footer, width)];
  }
}
