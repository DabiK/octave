/** Les plus utiles d'abord : c'est l'ordre de la complétion, de Ctrl+G et de l'aide. */
export const CHAT_COMMANDS = [
  { name: "help", description: "Keys and commands" },
  { name: "model", description: "Choose the model" },
  { name: "effort", description: "Choose the reasoning effort" },
  { name: "cells", description: "Python cells, or one with /cells 3" },
  { name: "agents", description: "Main and its workers" },
  { name: "vars", description: "Python variables, or one with /vars name" },
  { name: "context", description: "Space left, usage and provider limits" },
  { name: "lots", description: "Shared lots, team messages and schedules" },
  { name: "branches", description: "Worker changes to merge or discard" },
  { name: "compact", description: "Summarize the context, or see it with /compact status" },
  { name: "login", description: "Connect a subscription or an API key" },
  { name: "logout", description: "Disconnect a provider" },
  { name: "advisor", description: "Model that agents consult, or /advisor off" },
  { name: "new", description: "Start over with a fresh Python" },
  { name: "session", description: "Session ID, log folder and last save" },
  { name: "skills", description: "Skills the agent can load" },
  { name: "settings", description: "Theme, symbols and motion" },
  { name: "copy", description: "Copy the selected cell" },
  { name: "steer", description: "Guide the current turn, like Enter during a turn" },
  { name: "answer", description: "Answer a question with /answer q1 text" },
  { name: "agent", description: "Open one agent with /agent name" },
  { name: "chat", description: "Close the panel" },
  { name: "exit", description: "Close agents and quit" },
  { name: "quit", description: "Same as /exit" },
];
/** Seulement quand l'écran partage ses sessions avec l'app. */
export const SESSION_COMMANDS = [
  { name: "sessions", description: "Open, rename, close or archive sessions" },
  { name: "new", description: "Start another session here, or in /new folder" },
  { name: "bots", description: "Talk to your bots, create them and answer what they ask" },
];
const KEYS = [
  ["Enter", "send, or steer the turn in progress"],
  ["Alt+Enter", "new line"],
  ["Tab", "go to the panel, and back"],
  ["Ctrl+G", "go to any command, agent or cell"],
  ["PgUp PgDn", "scroll"],
  ["Ctrl+L", "latest messages"],
  ["Ctrl+O", "last cell"],
  ["Ctrl+T", "show or hide its code"],
  ["Ctrl+C", "stop the turn, twice when idle to quit"],
  ["Ctrl+D", "leave with an empty input"],
  ["Esc", "close, or go back to Main"],
] as const;
const table = (rows: readonly (readonly [string, string])[]) => rows.map(([name, text]) => `${name.padEnd(11)}${text}`);

/** `leaving` : ce qui arrive en quittant, quand la session survit à l'écran. */
export function chatHelp(commands: readonly { name: string; description: string }[] = CHAT_COMMANDS, leaving = "Leaving closes the agents. The session can be resumed later."): string {
  return [...table(KEYS), "", ...table(commands.map(({ name, description }) => [`/${name}`, description])), "", leaving].join("\n");
}
export const CHAT_HELP = chatHelp();
/** Hors terminal, ni touches ni listes : seulement les commandes qui y répondent, avec leurs arguments. */
export const PIPED_HELP = [...table([
  ["/help", "Commands"],
  ["/model", "Connected models, or /model provider/model"],
  ["/effort", "Reasoning effort, or /effort off|minimal|low|medium|high|xhigh|max"],
  ["/advisor", "Model that agents consult, or /advisor provider/model|off"],
  ["/cells", "Observed Python cells, or /cells N for details"],
  ["/vars", "Python variables while idle, or /vars name"],
  ["/compact", "Summarize the context, with optional instructions, or /compact status"],
  ["/new", "Start over with a fresh Python"],
  ["/skills", "Skills the agent can load"],
  ["/logout", "Disconnect with /logout provider"],
  ["/exit", "Close agents and quit, like /quit"],
]), "", "With piped input, each line sends a message. Use /login in a terminal."].join("\n");
