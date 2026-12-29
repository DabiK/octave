import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Terminal } from "@earendil-works/pi-tui";

/** À importer pour lire l'écran de la TUI : ses signes et ses couleurs suivent l'environnement, qui change d'une machine à l'autre. */
for (const name of ["OCTAVE_ASCII", "OCTAVE_THEME", "NO_COLOR", "COLORFGBG"]) delete process.env[name];
process.env.LC_ALL = "C.UTF-8";
process.env.TERM = "xterm-256color";

/** Un terminal simulé : `output` garde tout ce qui a été écrit, sans les séquences de contrôle. */
export class Screen implements Terminal {
  columns = 130; rows = 140; kittyProtocolActive = false;
  output = "";
  raw = "";
  input?: (data: string) => void;
  stopped = false;
  start(input: (data: string) => void) { this.input = input; this.stopped = false; }
  stop() { this.stopped = true; }
  async drainInput() {}
  write(data: string) { this.raw += data; this.output += stripTerminalSequences(data); }
  type(line: string) { this.input!(line); this.input!("\r"); }
  ctrlC() { this.input!("\x03"); }
  moveBy() {} hideCursor() {} showCursor() {} clearLine() {} clearFromCursor() {} clearScreen() {} setTitle() {} setProgress() {} setProgramStatus() {}
}
