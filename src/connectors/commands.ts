// Commandes d'un bot, les mêmes sur toutes les messageries. Elles agissent sur Octave, sans passer par le modèle, et rendent un texte
// avec des réponses proposées : chaque connecteur les montre à sa façon, en boutons ou en lignes à taper.
import type { BotSession, BotState } from "../../gui/bot-contract.ts";
import { AgentRunError } from "../agent-run.ts";

export interface Reply { text: string; /** `command` : ce que ce choix fait, comme si la personne le tapait, sans le préfixe. */ choices?: { label: string; command: string }[] }
/** Ce qui attend une décision de la personne. `about` se lit en entier avant de répondre. */
export interface BotAsk { id: string; label: string; title: string; about: string; yes: string; no: string; /** Étape à laquelle la question se pose, si la même demande en pose plusieurs. */ stage?: string }
/** Ce qu'Octave offre à une commande. Le service le remplit ; un refus est une phrase lisible. */
export interface BotControls {
  name: string;
  status(): Promise<{ state: BotState; problem?: string; model: string; effort: string; /** Part du contexte utilisée. */ context?: number; next?: string }>;
  start(): Promise<void>;
  /** `running` : une réponse était en cours. `dropped` : messages pas encore lus, qui ne le seront plus. */ stop(): Promise<{ running: boolean; dropped: number }>;
  models(): Promise<{ current: string; models: { id: string; name: string }[] }>;
  efforts(): Promise<{ current: string; levels: readonly string[] }>;
  configure(change: { model?: string; effort?: string }): Promise<void>;
  compact(focus?: string): Promise<void>;
  /** Nouvelle conversation. La mémoire, les objectifs et les automatisations restent. */ renew(): Promise<void>;
  asks(): Promise<BotAsk[]>;
  /** Titres des objectifs qui attendent une consigne, à laquelle on ne répond pas par oui ou non. */ blocked(): string[];
  /** Sessions qu'il a lancées et qui travaillent encore. */ sessions(): Pick<BotSession, "title" | "status">[];
  /** Faux si la demande n'attend plus. */ answer(id: string, yes: boolean): Promise<boolean>;
}
export interface BotCommand { name: string; description: string; /** Répond aux boutons, sans figurer dans l'aide. */ hidden?: true; run(bot: BotControls, argument: string, prefix: string): Promise<Reply> }

const STATES: Record<BotState, string> = { stopped: "stopped", starting: "starting", idle: "ready", working: "working", error: "needs attention" };
const CHOICES = 8;
const refuse = (message: string): never => { throw new AgentRunError(message); };
/** Une demande, avec ses deux réponses. Ses liens montrent leur adresse, et ses boutons ne valent que pour cette étape. */
export const askReply = ({ id, title, about, yes, no, stage }: BotAsk): Reply => {
  const choice = (label: string, word: string) => ({ label, command: [word, id, stage].filter(Boolean).join(" ") });
  return { text: `**${title}**\n\n${about.replaceAll("](", "] (")}`, choices: [choice(yes, "yes"), choice(no, "no")] };
};
const blocked = (bot: BotControls) => { const titles = bot.blocked(); return titles.length ? [`${titles.length} goal${titles.length === 1 ? " is" : "s are"} blocked: ${titles.join(", ")}. Tell ${bot.name} what to do.`] : []; };

async function answer(bot: BotControls, argument: string, yes: boolean): Promise<Reply> {
  const [id, stage] = argument.split(/\s+/);
  if (!id) return refuse("Say which request.");
  const ask = (await bot.asks()).find(item => item.id === id && item.stage === stage);
  if (!ask || !await bot.answer(id, yes)) refuse("This request no longer waits for an answer.");
  return { text: `${yes ? ask!.yes : ask!.no}: done.` };
}

export const BOT_COMMANDS: readonly BotCommand[] = [
  { name: "help", description: "What you can type here", run: async (bot, _argument, prefix) => ({ text: [`Write to ${bot.name} as you would in Octave. These commands act on Octave itself:`,
    BOT_COMMANDS.filter(command => !command.hidden).map(({ name, description }) => `${prefix}${name}: ${description}`).join("\n")].join("\n\n") }) },
  { name: "status", description: "What it is doing, its model and its context", run: async bot => {
    const { state, problem, model, effort, context, next } = await bot.status(), waiting = (await bot.asks()).length, sessions = bot.sessions();
    return { text: [`**${bot.name}** is ${STATES[state]}.${problem ? ` ${problem}` : ""}`, `Model: ${model}${effort ? ` · effort ${effort}` : ""}`, ...(context === undefined ? [] : [`Context: ${Math.round(context)}% used`]),
      ...(sessions.length ? [`${sessions.length} session${sessions.length === 1 ? "" : "s"} at work: ${sessions.map(({ title, status }) => `${title} (${status})`).join(", ")}`] : []),
      ...(next ? [`Next wake-up: ${next}`] : []), ...(waiting ? [`${waiting} waiting for you`] : []), ...blocked(bot)].join("\n"), ...(waiting ? { choices: [{ label: "Show what waits", command: "pending" }] } : state === "stopped" || state === "error" ? { choices: [{ label: "Start", command: "start" }] } : {}) };
  } },
  { name: "stop", description: "Stop the answer in progress and what waits behind it", run: async bot => {
    const { running, dropped } = await bot.stop();
    if (!running && !dropped) return { text: "Nothing is running." };
    return { text: `${running ? "Stopping." : "Stopped."} ${dropped ? `${dropped} message${dropped === 1 ? " that was" : "s that were"} waiting will not be read.` : "Send a message to continue."}` };
  } },
  { name: "model", description: "See or change the model", run: async (bot, argument) => {
    const { current, models } = await bot.models(), wanted = argument.toLowerCase();
    if (!wanted) return { text: `The model is ${current}. Choose another one, or type its name after the command.`, choices: models.filter(({ id }) => id !== current).slice(0, CHOICES).map(({ id, name }) => ({ label: name, command: `model ${id}` })) };
    const exact = models.filter(({ id }) => id.toLowerCase() === wanted), close = exact.length ? exact : models.filter(({ id, name }) => id.toLowerCase().includes(wanted) || name.toLowerCase().includes(wanted));
    if (!close.length) return refuse(`No connected model matches ${argument}.`);
    if (close.length > 1) return { text: `${close.length} models match ${argument}.`, choices: close.slice(0, CHOICES).map(({ id, name }) => ({ label: name, command: `model ${id}` })) };
    await bot.configure({ model: close[0]!.id });
    return { text: `${bot.name} now uses ${close[0]!.name}.` };
  } },
  { name: "effort", description: "See or change the reasoning effort", run: async (bot, argument) => {
    const { current, levels } = await bot.efforts(), wanted = argument.toLowerCase();
    if (!wanted) return { text: `The reasoning effort is ${current}.`, choices: levels.filter(level => level !== current).map(level => ({ label: level, command: `effort ${level}` })) };
    if (!levels.includes(wanted)) return refuse(`This model accepts: ${levels.join(", ")}.`);
    await bot.configure({ effort: wanted });
    return { text: `The reasoning effort is now ${wanted}.` };
  } },
  { name: "compact", description: "Summarize the conversation to free context", run: async (bot, argument) => { await bot.compact(argument || undefined); return { text: "The conversation will be summarized before the next answer." }; } },
  { name: "new", description: "Start a new conversation, memory kept", run: async (bot, argument) => {
    if (argument !== "yes") return { text: `Start a new conversation? ${bot.name} keeps its memory, goals and automations, but forgets this exchange.`, choices: [{ label: "Start a new one", command: "new yes" }] };
    await bot.renew();
    return { text: "New conversation. What do you need?" };
  } },
  { name: "pending", description: "Requests waiting for your answer", run: async bot => {
    const asks = await bot.asks();
    if (!asks.length) return { text: ["Nothing waits for a yes or no.", ...blocked(bot)].join(" ") };
    if (asks.length === 1) return askReply(asks[0]!);
    return { text: `${asks.length} requests wait for you.`, choices: asks.slice(0, CHOICES).map(({ id, label }) => ({ label, command: `show ${id}` })) };
  } },
  { name: "start", description: "Start the bot if it is stopped", run: async bot => {
    const { state } = await bot.status();
    if (state === "stopped" || state === "error") await bot.start();
    return { text: `${bot.name} is ready. Write to it here.` };
  } },
  { name: "show", description: "", hidden: true, run: async (bot, argument) => askReply((await bot.asks()).find(item => item.id === argument) ?? refuse("This request no longer waits for an answer.")) },
  // Après l'identifiant, l'étape : un vieux « Start it » ne doit pas confirmer un objectif fini.
  { name: "yes", description: "", hidden: true, run: (bot, argument) => answer(bot, argument, true) },
  { name: "no", description: "", hidden: true, run: (bot, argument) => answer(bot, argument, false) },
];

/** Une commande tapée : le préfixe, un mot, puis son argument. « /etc/hosts » ou « / 2 » n'en sont pas. */
export function readCommand(text: string, prefix: string): { name: string; argument: string } | undefined {
  const line = text.trim();
  const match = line.startsWith(prefix) ? /^([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i.exec(line.slice(prefix.length)) : undefined;
  return match ? { name: match[1]!.toLowerCase(), argument: match[2]?.trim() ?? "" } : undefined;
}

/** Rend toujours une réponse : un refus est dit à la personne, une panne aussi, sans son détail. */
export async function runBotCommand(bot: BotControls, { name, argument }: { name: string; argument: string }, prefix: string): Promise<Reply> {
  const command = BOT_COMMANDS.find(item => item.name === name);
  if (!command) return { text: `Unknown command. ${prefix}help lists them.` };
  try { return await command.run(bot, argument, prefix); }
  catch (error) { return { text: error instanceof AgentRunError ? error.message : "Octave could not do this. Try again in a moment." }; }
}
