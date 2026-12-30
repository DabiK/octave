import type { BotDetail, BotSettingsChange, NotificationKind } from "../gui/bot-contract.ts";
import type { BotHost } from "./chat-bots.ts";
import type { ChatUI } from "./chat-ui.ts";
import { AgentRunError } from "./agent-run.ts";
import { EFFORT_LEVELS } from "./models.ts";

export type ModelChoice = { provider: string; id: string; name: string };
type Save = (change: BotSettingsChange) => Promise<BotDetail>;

const NOTICES: Record<NotificationKind, string> = { message: "Messages", approval: "Approvals", goal: "Goals", memory: "Memory", automation: "Automations", error: "Problems" };
const NO_MODEL = "No provider connected. Use /login to connect one.";
const flag = (on: boolean, about: string) => `${on ? "on" : "off"} · ${about}`;
/** La fin d'un long chemin est ce qui le distingue. */
const tail = (path: string) => path.length > 44 ? `…${path.slice(-43)}` : path;
const said = (error: unknown) => error instanceof Error ? error.message : "Octave could not save this.";

/**
 * Les réglages d'un bot, les mêmes que dans l'app. Chaque choix s'enregistre aussitôt, seul ; la liste reste ouverte jusqu'à Échap.
 * `shown` : l'écran montre sa conversation.
 */
export async function botSettings(host: Pick<BotHost, "ui" | "bots" | "models">, id: string, shown: boolean): Promise<void> {
  const { ui, bots } = host;
  const save: Save = async change => (await bots.ask({ action: "update", bot: id, change })).bot;
  let selected: string | undefined;
  for (;;) {
    const { bot } = await bots.ask({ action: "get", bot: id }), { settings } = bot, { consolidation, notifications } = settings;
    const passes = [...(consolidation.nightly ? ["night"] : []), ...(consolidation.weekly ? ["week"] : []), ...(consolidation.monthly ? ["month"] : [])], hooks = bot.channels.filter(({ type }) => type === "webhook").length;
    const picked = selected = await ui.choose({ title: `Settings · ${bot.name}`, selected, enter: "change", items: [
      { value: "name", label: "Name", description: settings.name },
      { value: "soul", label: "Identity", description: settings.soul.trim().split("\n")[0] || "not written yet" },
      { value: "folder", label: "Folder", description: tail(settings.folder) || "its own folder" },
      { value: "model", label: "Model", description: settings.model || `Octave's default, ${bot.model}` },
      { value: "effort", label: "Effort", description: settings.effort || "Octave's default" },
      { value: "recall", label: "Memories recalled", description: settings.recall ? `${settings.recall} when a turn starts` : "off" },
      { value: "sessions", label: "Sessions at once", description: settings.sessions ? `${settings.sessions}, for long work` : "off, it does the work itself" },
      { value: "timezone", label: "Time zone", description: settings.timezone },
      { value: "consolidation", label: "Consolidation", description: passes.length ? `${consolidation.time}, every ${passes.join(", ")}` : "off" },
      { value: "outbox", label: "Messages it sends", description: settings.outbox === "ask" ? "wait for you" : "leave on their own" },
      { value: "webhooks", label: "Webhooks", description: hooks ? `${hooks} ${hooks === 1 ? "address" : "addresses"} it can write to` : "none" },
      { value: "notifications", label: "Notifications", description: notifications.quiet ? `quiet from ${notifications.quiet.from} to ${notifications.quiet.to}` : "at any hour" },
    ] });
    if (picked === "name") {
      await typed(ui, { title: "Name", value: settings.name }, async name => { const { name: kept } = await save({ name }); if (shown) ui.setTitle(kept); });
    } else if (picked === "soul") {
      await typed(ui, { title: "Identity", value: settings.soul, about: "Who it is, how it speaks, what it must not do. It reads this before every answer.", long: true }, soul => save({ soul }));
    } else if (picked === "folder") await moved(ui, bot, save);
    else if (picked === "model") {
      const model = await pickModel(host, settings.model, "The model Octave uses");
      if (model !== undefined) await tried(ui, save({ model }));
    } else if (picked === "effort") {
      const effort = await ui.choose({ title: "Reasoning effort", current: settings.effort, items: [{ value: "", label: "Default", description: "The effort Octave uses" }, ...EFFORT_LEVELS.map(value => ({ value }))] });
      if (effort !== undefined) await tried(ui, save({ effort }));
    } else if (picked === "recall") {
      await typed(ui, { title: "Memories recalled", value: String(settings.recall), about: "Looked up when a turn starts. Zero turns this off." }, recall => save({ recall: Number(recall) }));
    } else if (picked === "sessions") {
      await typed(ui, { title: "Sessions at once", value: String(settings.sessions), about: "It opens them for long work, and you see them in your list. Zero turns this off." }, sessions => save({ sessions: Number(sessions) }));
    } else if (picked === "timezone") {
      const timezone = await ui.choose({ title: "Time zone", filter: true, current: settings.timezone, items: [...new Set([settings.timezone, "UTC", ...Intl.supportedValuesOf("timeZone")])].map(value => ({ value })) });
      if (timezone) await tried(ui, save({ timezone }));
    } else if (picked === "consolidation") await hours(host, id, save);
    else if (picked === "outbox") {
      const outbox = await ui.choose({ title: "Before a message leaves", current: settings.outbox, items: [{ value: "ask", label: "Ask me first", description: "Each one waits for you" }, { value: "allow", label: "Send freely", description: "They leave on their own" }] });
      if (outbox === "ask" || outbox === "allow") await tried(ui, save({ outbox }));
    } else if (picked === "webhooks") await webhooks(host, id);
    else if (picked === "notifications") await notices(host, id, save);
    else return;
  }
}

/** Un choix refusé se dit, et la liste revient. */
async function tried(ui: ChatUI, work: Promise<unknown>): Promise<void> { try { await work; } catch (error) { ui.note(said(error), "failed"); } }

/** Un refus rouvre la saisie avec sa raison et ce qui était tapé. Rend `false` si la personne renonce. */
async function typed(ui: ChatUI, { title, value, about, empty, long }: { title: string; value: string; about?: string; empty?: boolean; long?: boolean }, save: (value: string) => Promise<unknown>): Promise<boolean> {
  const saved = value;
  for (let refusal: string | undefined; ;) {
    const shown = { title, value, about: [refusal, about].filter(Boolean).join("\n") }, next = long ? await ui.promptLong({ ...shown, saved }) : await ui.promptText({ ...shown, empty });
    if (next === undefined) return false;
    try { await save(next); return true; } catch (error) { refusal = said(error); value = next; }
  }
}

/** `""` : suivre le réglage d'Octave. */
async function pickModel({ ui, models }: Pick<BotHost, "ui" | "models">, current: string, fallback: string): Promise<string | undefined> {
  const known = await models();
  if (!known.length) ui.note(NO_MODEL);
  return ui.choose({ title: "Choose a model", filter: true, current, items: [{ value: "", label: "Default", description: fallback },
    // Celui du bot reste proposé quand son fournisseur n'est plus connecté : sans lui, Entrée le changerait.
    ...(current && !known.some(({ provider, id }) => `${provider}/${id}` === current) ? [{ value: current, description: "Its provider is not connected" }] : []),
    ...known.map(({ provider, id, name }) => ({ value: `${provider}/${id}`, description: name }))] });
}

async function moved(ui: ChatUI, { name, settings }: BotDetail, save: Save): Promise<void> {
  await typed(ui, { title: "Folder", value: settings.folder, about: "Where it works, such as ~/project. Leave it empty for its own folder.", empty: true }, async folder => {
    if (folder === settings.folder) return;
    if (await ui.choose({ title: `Move ${name} to ${folder || "its own folder"}?`, about: "It starts a new conversation there. Its memory stays.", items: [{ value: "stay", label: "Stay here" }, { value: "move", label: "Change the folder" }] }) === "move") await save({ folder });
  });
}

async function hours(host: Pick<BotHost, "ui" | "bots" | "models">, id: string, save: Save): Promise<void> {
  const { ui, bots } = host;
  let selected: string | undefined;
  for (;;) {
    const { consolidation: now } = (await bots.ask({ action: "get", bot: id })).bot.settings, change = (consolidation: Partial<typeof now>) => save({ consolidation });
    const picked = selected = await ui.choose({ title: "Consolidation", about: "It rereads what was said and tidies its memory.", selected, enter: "change", items: [
      { value: "time", label: "Hour", description: `${now.time}, the same for every pass` },
      { value: "nightly", label: "Every night", description: flag(now.nightly, "rereads the day") },
      { value: "weekly", label: "Every week", description: flag(now.weekly, "joins what repeats, on Monday") },
      { value: "monthly", label: "Every month", description: flag(now.monthly, "retires what no longer serves, on the 1st") },
      { value: "model", label: "Model for these passes", description: now.model || "same as the bot" },
    ] });
    if (picked === "time") await typed(ui, { title: "Hour of these passes", value: now.time }, time => change({ time }));
    else if (picked === "nightly" || picked === "weekly" || picked === "monthly") await tried(ui, change({ [picked]: !now[picked] }));
    else if (picked === "model") {
      const model = await pickModel(host, now.model, "Same as the bot");
      if (model !== undefined) await tried(ui, change({ model }));
    } else return;
  }
}

async function notices({ ui, bots }: Pick<BotHost, "ui" | "bots">, id: string, save: Save): Promise<void> {
  let selected: string | undefined;
  for (;;) {
    const { notifications: now } = (await bots.ask({ action: "get", bot: id })).bot.settings, change = (notifications: Partial<typeof now>) => save({ notifications });
    const quiet = now.quiet ? `${now.quiet.from} to ${now.quiet.to}` : "";
    const picked = selected = await ui.choose({ title: "Notifications", selected, enter: "change", items: [
      { value: "quiet", label: "Quiet hours", description: quiet || "off" },
      { value: "desktop", label: "On the desktop", description: flag(now.desktop, "where the Octave app is open") },
      ...(Object.keys(NOTICES) as NotificationKind[]).map(kind => ({ value: kind, label: NOTICES[kind], description: now.muted.includes(kind) ? "off · stay in the list, already read" : "on" })),
    ] });
    if (picked === "quiet") {
      await typed(ui, { title: "Quiet hours", value: quiet || "22:00 to 07:30", about: "Nothing rings between these hours. Leave it empty to turn this off.", empty: true }, async text => {
        const range = /^(\S+)\s+to\s+(\S+)$/i.exec(text);
        if (text && !range) throw new Error("Write them like 22:00 to 07:30.");
        await change({ quiet: range ? { from: range[1]!, to: range[2]! } : null });
      });
    } else if (picked === "desktop") await tried(ui, change({ desktop: !now.desktop }));
    else if (picked) {
      const kind = picked as NotificationKind;
      await tried(ui, (async () => {
        // La liste part entière : celle du moment, pas celle de l'ouverture.
        const { muted } = (await bots.ask({ action: "get", bot: id })).bot.settings.notifications, others = muted.filter(item => item !== kind);
        await change({ muted: now.muted.includes(kind) ? others : [...others, kind] });
      })());
    } else return;
  }
}

/** Les adresses où le bot peut envoyer ses messages. */
async function webhooks({ ui, bots }: Pick<BotHost, "ui" | "bots">, id: string): Promise<void> {
  const read = async () => (await bots.ask({ action: "get", bot: id })).bot.channels.filter(({ type }) => type === "webhook");
  /** Un webhook part entier : ce qui n'est pas changé ici est relu juste avant. */
  const write = async (known: string | undefined, change: { name?: string; url?: string; enabled?: boolean }) => {
    const now = known === undefined ? undefined : (await read()).find(item => item.id === known);
    if (known !== undefined && !now) throw new AgentRunError("This webhook no longer exists.");
    await bots.ask({ action: "channel", bot: id, ...(known === undefined ? {} : { id: known }), name: now?.name ?? "", url: now?.url ?? "", enabled: now?.enabled ?? true, ...change });
  };
  let selected: string | undefined;
  for (;;) {
    const list = await read();
    const picked = selected = await ui.choose({ title: "Webhooks", about: "Addresses its messages can go to, as a JSON POST.", selected, items: [
      ...list.map(({ id, name, url, enabled }) => ({ value: id, label: name, description: `${enabled ? "on" : "off"} · ${url}` })), { value: "add", label: "+ Add a webhook" }] });
    if (!picked) return;
    const known = list.find(channel => channel.id === picked);
    const action = known ? await ui.choose({ title: known.name, about: known.url, items: [{ value: "edit", label: "Edit" }, { value: "switch", label: known.enabled ? "Turn off" : "Turn on" }, { value: "remove", label: "Remove", description: "Messages waiting for it will not leave" }] }) : "edit";
    if (action === "remove") await tried(ui, bots.ask({ action: "channel-remove", bot: id, id: known!.id }));
    else if (action === "switch") await tried(ui, write(picked, { enabled: !known!.enabled }));
    else if (action === "edit") {
      let name = known?.name ?? "", url = known?.url ?? "https://";
      for (let refusal: string | undefined; ;) {
        const called = await ui.promptText({ title: "Name of this webhook", value: name, about: refusal });
        const address = called && await ui.promptText({ title: `Address of ${called}`, value: url });
        if (!address) break;
        name = called; url = address;
        try { await write(known?.id, { ...(name === known?.name ? {} : { name }), ...(url === known?.url ? {} : { url }) }); break; }
        catch (error) { refusal = said(error); }
      }
    }
  }
}
