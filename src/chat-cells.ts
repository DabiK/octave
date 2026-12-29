import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ReplObserver } from "./repl-tool.ts";

export const CELL_HISTORY_LIMIT = 128;
export const CELL_CODE_LIMIT = 262144;
export const CELL_CHANNEL_LIMIT = 32768;
export const terminalText = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
export const excerpt = (text: string, limit: number) => text.length > limit
  ? `${text.slice(0, limit)}\n[… ${text.length - limit} UTF-16 units omitted from this TUI snapshot]` : text;

export function fitCellLabel(text: string, width: number): string {
  if (width < 1) return "";
  if (visibleWidth(text) <= width) return text;
  const prefix = truncateToWidth(text, width - 1, "");
  const end = text[prefix.length] === " " ? prefix.length : Math.max(0, prefix.lastIndexOf(" "));
  return prefix.slice(0, end).trimEnd() + "…";
}

export interface ObservedCell {
  /** Rang affiché, ou 0 pour une cellule de l'hôte. */
  number: number;
  key: string;
  runtime: string;
  agent: string;
  cellId: string;
  turn: number;
  phase: string;
  label: string;
  started: number;
  durationMs?: number;
  status: "running" | "ok" | "error" | "wait_interrupted" | "interrupted";
  closed: boolean;
  code: string;
  codeTruncated: boolean;
  channels: string;
  outputs: Record<string, string>;
  modelPreview?: string;
  captureTruncated: boolean;
}

/** Host copies only. Never reads a runtime or assumes cell-N is globally unique. */
export class ChatCells {
  private generation = 1;
  private turn = 0;
  private sequence = 0;
  private readonly rows = new Map<string, ObservedCell>();
  private readonly labels = new Map<string, string>();
  omitted = 0;

  private readonly mask: (text: string) => string;
  /** Numéroter aussi les cellules de l'hôte. */
  private readonly hostNumbers: boolean;
  constructor(mask: (text: string) => string = text => text, hostNumbers = false) {
    this.hostNumbers = hostNumbers;
    this.mask = text => mask(stripTerminalSequences(text));
  }

  beginTurn(): void { ++this.turn; }
  resetSession(): void {
    this.close();
    ++this.generation;
    this.turn = 0;
    this.labels.clear();
  }
  close(agentId?: string): void {
    for (const cell of this.rows.values()) {
      if (agentId && cell.runtime !== `${this.generation}/${agentId}`) continue;
      cell.closed = true;
      if (cell.status === "running") {
        cell.status = "interrupted";
        cell.durationMs = Date.now() - cell.started;
      }
    }
  }
  list(): readonly ObservedCell[] { return [...this.rows.values()]; }
  /** Les cellules écrites par un agent, celles que la personne peut ouvrir. */
  numbered(): readonly ObservedCell[] { return this.list().filter(row => row.number > 0); }
  get(number: number): ObservedCell | undefined { return this.numbered().find(row => row.number === number); }

  readonly observe: ReplObserver = event => {
    const id = String(event.agentId ?? "main");
    if (event.type === "child_admitted") this.labels.set(id, String(event.name));
    if (event.type === "agent_settled") this.close(id);
    if (typeof event.cellId !== "string") return;
    const runtime = `${this.generation}/${id}`, key = `${runtime}/${event.cellId}`;
    if (event.type === "cell_start") {
      const code = this.mask(String(event.code ?? ""));
      const comment = code.match(/^[ \t]*#[ \t]*(\S[^\r\n]*)/m)?.[1];
      const instruction = code.split(/\r?\n/).find(line => line.trim() && !line.trimStart().startsWith("#"));
      const label = fitCellLabel(terminalText(comment ?? instruction ?? "").replace(/\s+/g, " ").trim(), 48);
      const phase = (code.startsWith("# Local TUI inspection /vars") || code.startsWith("# Inspection locale TUI /vars")) ? "inspection · TUI /vars" : String(event.phase ?? "observed");
      // Les cellules de l'hôte (démarrage de Python, lecture de /vars) ne prennent pas de numéro : un trou dans la suite se lirait comme une perte.
      const number = !this.hostNumbers && (phase === "bootstrap" || phase.startsWith("inspection")) ? 0 : ++this.sequence;
      this.rows.set(key, { number, key, runtime,
        agent: id === "main" ? "Main" : `${this.labels.get(id) ?? id} (${id})`, cellId: event.cellId,
        turn: this.turn, phase, label, started: Date.now(), status: "running", closed: false,
        code: excerpt(code, CELL_CODE_LIMIT), codeTruncated: code.length > CELL_CODE_LIMIT, channels: "", outputs: {}, captureTruncated: false });
      if (this.rows.size > CELL_HISTORY_LIMIT) { this.rows.delete(this.rows.keys().next().value!); ++this.omitted; }
    }
    const row = this.rows.get(key);
    if (!row) return; // No fabricated cells when observation started late.
    if (event.type === "cell_background") row.phase = "background";
    if (event.type === "cell_end" && event.result && typeof event.result === "object") {
      const result = event.result as Record<string, unknown>;
      row.status = result.status === "error" || result.status === "wait_interrupted" ? result.status : "ok";
      row.durationMs = Date.now() - row.started;
      row.captureTruncated = result.truncated === true || event.outputTruncated === true;
      const error = result.error && typeof result.error === "object" ? result.error as Record<string, unknown> : {};
      const sections = { stdout: result.stdout, stderr: result.stderr, result: result.result,
        erreur: result.errorType ?? error.ename, message: error.evalue,
        traceback: Array.isArray(error.traceback) ? error.traceback.join("") : undefined };
      row.outputs = Object.fromEntries(Object.entries(sections).filter(([, text]) => typeof text === "string" && text.length)
        .map(([name, text]) => [name, excerpt(this.mask(String(text)), CELL_CHANNEL_LIMIT)]));
      row.channels = Object.entries(row.outputs).map(([name, text]) => `[${name === "erreur" ? "error" : name}]\n${text}`).join("\n\n");
    }
    if (event.type === "cell_failure") {
      row.status = "error";
      row.durationMs = Date.now() - row.started;
      const error = event.error as { message?: unknown } | undefined;
      row.captureTruncated = event.outputTruncated === true;
      row.channels = excerpt(this.mask(String(error?.message ?? "Runtime failure")), CELL_CHANNEL_LIMIT);
      row.outputs = { erreur: row.channels };
    }
    if (event.type === "repl_end") {
      const output = event.output as { content?: { type: string; text?: string }[] } | undefined;
      row.modelPreview = excerpt(this.mask(output?.content?.filter(x => x.type === "text").map(x => x.text ?? "").join("\n") ?? ""), CELL_CHANNEL_LIMIT);
    }
  };

  summary(row: ObservedCell): string {
    return `#${row.number} · ${row.agent} · ${row.cellId} · turn ${row.turn} · ${row.status} · ${row.durationMs === undefined ? "running" : `${row.durationMs} ms`}${row.closed ? " · snapshot, runtime closed" : ""}${row.label ? ` · ${row.label}` : ""}`;
  }
  index(): string {
    return [`Observed cells · ${this.numbered().length}/${CELL_HISTORY_LIMIT} retained${this.omitted ? ` · ${this.omitted} older cells expired` : ""}`,
      "Host snapshot for this run. IDs are local to the runtime. Use /cells N for details.",
      ...this.numbered().map(row => this.summary(row)),
      ...(!this.rows.size ? ["No cells observed. Connect onTrace to the TUI at startup."] : [])].join("\n");
  }
  detail(row: ObservedCell): string {
    return [this.summary(row), `Runtime ${row.runtime} · phase ${row.phase}`,
      "Limited TUI snapshot. Upstream omissions are unknown. Viewing it runs no code.",
      row.captureTruncated ? "Host capture truncated (32,768 UTF-16 units per channel)." : "Host capture not flagged as truncated.",
      "\n[code]\n" + row.code, "\n" + (row.channels || (row.status === "running" ? "Output available when the cell finishes." : "No output captured."))].join("\n");
  }
}
