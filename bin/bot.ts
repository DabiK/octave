// `octave bot` : voir, créer, démarrer, arrêter et supprimer les bots depuis un terminal, donc aussi par SSH sur un serveur.
// Ils vivent dans le service d'arrière-plan, comme pour l'app. bin/octave.ts lit les arguments et cède la place à ce fichier.
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { BotDetail, BotSummary } from "../gui/bot-contract.ts";
import { unitCommand, unitLauncher, userUnits } from "../gui/server/boot-unit.ts";
import type { Release } from "../gui/server/release.ts";
import { askBots, ensureService, readService, serviceDirectory, serviceStatus } from "../gui/server/service-client.ts";
import type { ServiceLauncher } from "../gui/server/service-client.ts";
import { BOT_STATES, botNews } from "../src/chat-bots.ts";
import { terminalText as clean } from "../src/chat-cells.ts";
import { runChat } from "./chat.ts";
import { shellQuote } from "./update.ts";
import { parseBotArgs } from "./octave.ts";

export interface BotRuntime {
  home: string; cwd: string; environment: NodeJS.ProcessEnv; say(line: string): void;
  /** `true` : oui. Sans terminal, personne ne répond : non. */ ask(question: string): Promise<boolean>;
  /** Dossier du service, dans les réglages de la personne. */ directory: string;
  /** L'entrée et la sortie sont un terminal. */ terminal: boolean;
  /** Lance le service par l'unité qui le démarre avec le serveur, s'il y en a une. */ launch?: ServiceLauncher;
  release?: Release; entry?: string; chat?: typeof runChat; /** Attente la plus longue du démarrage d'un nouveau bot. */ startMs?: number;
}
const START_MS = 60_000, POLL_MS = 200;
/** La commande affichée se recopie : un nom ne doit rien y ajouter. */
const quoted = (name: string) => /^[\w.-]+$/.test(name) ? name : shellQuote(name);
const row = (bot: BotSummary, wide: number) => [`${bot.name.padEnd(wide)}  ${BOT_STATES[bot.state].padEnd(15)}  ${[...(bot.unreadable ? [bot.id] : []), bot.model, ...botNews(bot),
  ...(bot.nextAt ? [`wakes up ${new Date(bot.nextAt).toLocaleString()}`] : [])].filter(Boolean).join(" · ")}`.trimEnd(), ...(bot.problem ? [`  ${bot.problem}`] : [])];

export async function runBotCommand(args: readonly string[], runtime: BotRuntime): Promise<number> {
  const command = parseBotArgs(args), { directory, environment, entry } = runtime, say = (line: string) => runtime.say(clean(line));
  if (command.action === "list") {
    // Regarder ne lance rien : démarrer le service réveillerait tous les bots.
    const info = readService(directory);
    if (!info || !await serviceStatus(info)) { say("Octave is not running in the background, so no bot is awake. Start it with octave service start."); return 0; }
    const { bots } = await askBots(info, { action: "list" }), wide = Math.max(8, ...bots.map(bot => bot.name.length));
    if (!bots.length) say("No bots yet. Create one with octave bot create NAME.");
    for (const bot of bots) for (const line of row(bot, wide)) say(line);
    if (bots.some(bot => bot.waiting || bot.unread)) say("Type /bots in octave to read and answer them.");
    return 0;
  }
  const { info } = await ensureService({ directory, environment, entry, launch: runtime.launch });
  /** L'état une fois le démarrage fini, ou celui du moment s'il dure. */
  const settled = async (bot: BotDetail): Promise<BotDetail> => {
    for (const end = Date.now() + (runtime.startMs ?? START_MS); bot.state === "starting" && Date.now() < end; await sleep(POLL_MS)) ({ bot } = await askBots(info, { action: "get", bot: bot.id }));
    return bot;
  };
  const report = async (bot: BotDetail, done: string): Promise<number> => {
    // Son moteur tourne : seul l'accès au modèle manque, souvent faute de compte sur un serveur neuf. Il se donne de là.
    if (bot.state === "error" && bot.sessionId && (await serviceStatus(info))?.sessions.some(session => session.id === bot.sessionId && !session.closing)) { say(`${bot.name} is running, but cannot answer yet. ${bot.problem ?? ""}`.trimEnd()); say(`To connect a provider from here, open it with octave bot open ${quoted(bot.name)}, then type /login.`); return 0; }
    if (bot.state === "error") { say(`${bot.name} did not start. ${bot.problem ?? ""}`.trimEnd()); return 1; }
    say(`${done} Talk to it with octave bot open ${quoted(bot.name)}.`);
    return 0;
  };
  if (command.action === "create") {
    const { name, folder, model, effort } = command;
    const { bot } = await askBots(info, { action: "create", settings: { name: name!, ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      ...(folder ? { folder: folder === "~" || folder.startsWith(`~${sep}`) ? `${homedir()}${folder.slice(1)}` : isAbsolute(folder) ? folder : resolve(runtime.cwd, folder) } : {}) } });
    const ready = await settled(bot);
    // Même en échec, il existe : le recréer serait refusé.
    if (ready.state === "error") say(`${ready.name} is created.`);
    return report(ready, `${ready.name} is created${ready.state === "starting" ? " and starting" : " and ready"}.`);
  }
  const { bots } = await askBots(info, { action: "list" });
  const found = bots.find(bot => bot.id === command.name) ?? bots.find(bot => !bot.unreadable && bot.name.localeCompare(command.name!, undefined, { sensitivity: "accent" }) === 0);
  if (!found) throw new Error(bots.length ? `No bot is named ${command.name}. Your bots: ${bots.map(bot => bot.unreadable ? bot.id : bot.name).join(", ")}.` : "No bots yet. Create one with octave bot create NAME.");
  const { id: bot, name } = found;
  if (command.action === "open") {
    if (!runtime.terminal) throw new Error("octave bot open needs a terminal.");
    const session = await askBots(info, { action: "open", bot });
    return (runtime.chat ?? runChat)({ home: runtime.home, cwd: session.folder, environment, flags: ["--resume", session.id], say: runtime.say, ask: runtime.ask, directory, entry, launch: runtime.launch, ...(runtime.release ? { release: runtime.release } : {}) });
  }
  if (command.action === "start") return report((await askBots(info, { action: "start", bot })).bot, `${name} is ready.`);
  if (command.action === "stop") {
    await askBots(info, { action: "stop", bot });
    say(`${name} is stopped. Its memory is kept. Start it again with octave bot start ${quoted(name)}.`);
    return 0;
  }
  if (!command.yes && !await runtime.ask(`Delete ${clean(name)}, with its conversation, memory, goals and automations? This cannot be undone.`)) { say("Nothing was deleted."); return 1; }
  await askBots(info, { action: "remove", bot });
  say(`${name} is deleted.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const terminal = !!(process.stdin.isTTY && process.stdout.isTTY), home = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
  try {
    const directory = serviceDirectory();
    process.exitCode = await runBotCommand(process.argv.slice(2), { home, cwd: process.cwd(), environment: process.env, directory, terminal, launch: unitLauncher(userUnits(), unitCommand({ home, node: process.execPath, environment: process.env, directory })),
      say: line => { process.stdout.write(`${line}\n`); },
      async ask(question) {
        if (!terminal) return false;
        const reader = createInterface({ input: process.stdin, output: process.stderr });
        try { return /^y(es)?$/i.test((await reader.question(`${question} [y/N] `)).trim()); } finally { reader.close(); }
      } });
  } catch (error) {
    process.stderr.write(`[error] ${clean(error instanceof Error ? error.message : "Command failed.")}\n`);
    process.exitCode = 1;
  }
}
