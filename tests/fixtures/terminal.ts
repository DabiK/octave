/** À importer pour lire l'écran de la TUI : ses signes et ses couleurs suivent l'environnement, qui change d'une machine à l'autre. */
for (const name of ["OCTAVE_ASCII", "OCTAVE_THEME", "NO_COLOR", "COLORFGBG"]) delete process.env[name];
process.env.LC_ALL = "C.UTF-8";
process.env.TERM = "xterm-256color";
