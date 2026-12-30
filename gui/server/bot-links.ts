// Messageries des bots, côté service : une écoute par messagerie reliée, l'envoi de ce qui attend, et les commandes de la personne.
// Rien ici ne sait laquelle c'est : tout passe par le contrat de src/connectors.
import { setTimeout as pause } from "node:timers/promises";
import { AgentRunError } from "../../src/agent-run.ts";
import type { Inbound } from "../../src/bot/inbound.ts";
import type { Link, Links, Outcome } from "../../src/bot/links.ts";
import type { Outbox } from "../../src/bot/outbox.ts";
import type { BotStore } from "../../src/bot/store.ts";
import { askReply, BOT_COMMANDS, runBotCommand } from "../../src/connectors/commands.ts";
import type { BotAsk, BotControls, Reply } from "../../src/connectors/commands.ts";
import { ConnectorError } from "../../src/connectors/index.ts";
import type { Account, Address, Connector, Credentials, Line } from "../../src/connectors/index.ts";
import type { BotInvite, BotLink } from "../bot-contract.ts";

/** Attente après une écoute coupée. Elle double jusqu'au plafond, et repart de zéro dès que la messagerie répond. */
const RETRY_MS = 1000, RETRY_MAX_MS = 60_000, CONFLICT_MS = 30_000, CHECK_MS = 30_000;
/** Une messagerie efface vite « écrit… » : il se redit avant. */
const TYPING_MS = 3000;
/** Un signe encore en route quand la réponse est prête s'afficherait après elle. Elle l'attend jusque-là, puis l'annule. */
const SHOWN_MS = 2000;
/** Un envoi qui n'est pas parti recommence vite une fois, puis au rythme d'une vraie panne. */
const SLIP_MS = 500;
const refuse = (message: string): never => { throw new AgentRunError(message); };
const reason = ({ kind, code }: ConnectorError) => `${kind}${code ? ` (${code})` : ""}`;

export interface LinkedBot { id: string; store: BotStore; inbound: Inbound; outbox: Outbox; links: Links }
export interface LinkHost {
  connectors: readonly Connector[]; fetch: typeof fetch; now(): number; retryMs?: number;
  /** Étapes et identifiants, jamais un texte. */ trace(line: string): void;
  /** `mark` : rang du dernier message que la commande a pu viser. */ controls(bot: LinkedBot, mark?: number): BotControls;
  /** Vrai pendant et après sa suppression. */ removed(bot: LinkedBot): boolean;
  /** Ce qui attend une décision, à l'instant. */ asks(bot: LinkedBot): BotAsk[];
  quiet(bot: LinkedBot): boolean;
  /** Vrai s'il ne répondra pas tant que la personne ne fait rien. */ idle(bot: LinkedBot): string | undefined;
  /** Un message attend un tour, ou un état vient de changer. */ moved(): void;
}
interface Live { connector: Connector; line: Line; abort: AbortController; done: Promise<void>; state: BotLink["state"]; problem?: string; sending?: Promise<void>; /** Pas d'envoi avant cette date. */ until: number; /** Envois de suite qui ne sont pas partis. */ slips: number;
  /** Prochain signe, et date avant laquelle la messagerie n'en veut pas. */ sign: number; hush: number; showing?: { abort: AbortController; done: Promise<void> }; /** Attente montrée à la personne : le message auquel le bot répond. */ waiting?: { event: string; bubble: number; step: number } }

export class BotLinks {
  private readonly host: LinkHost;
  private readonly lives = new Map<string, Live>();
  /** Bots dont le journal d'écriture montre peut-être encore des identifiants effacés. */
  private readonly stained = new Set<string>();
  private readonly closing = new AbortController();
  /** Dernier numéro donné à une attente. Il part de l'heure : un redémarrage n'en reprend pas un ancien. */
  private bubbles = 0;
  constructor(host: LinkHost) { this.host = host; }

  private connector(type: string): Connector { return this.host.connectors.find(item => item.type === type) ?? refuse("Octave does not know this messaging app."); }

  // ---------------------------------------------------------------- Demandes

  /** Vérifie puis garde les identifiants. `taken` : nom du bot qui tient déjà ce compte. */
  async connect(bot: LinkedBot, type: string, given: Record<string, unknown>, taken: (type: string, account: string) => string | undefined): Promise<{ link: BotLink; invite?: BotInvite }> {
    const connector = this.connector(type), credentials: Credentials = {};
    for (const { name, label } of connector.setup.fields) {
      const value = given?.[name];
      credentials[name] = typeof value === "string" && value.trim() && value.length <= 4096 ? value.trim() : refuse(`${label} is missing.`);
    }
    let account: Account;
    try { account = await connector.check({ credentials, fetch: this.host.fetch, signal: AbortSignal.any([this.closing.signal, AbortSignal.timeout(CHECK_MS)]) }); }
    catch (error) { return refuse(error instanceof ConnectorError ? error.message : `Could not reach ${connector.label}.`); }
    this.present(bot);
    const owner = taken(type, account.id);
    if (owner) refuse(`${owner} already uses this ${connector.label} account. Give each bot its own.`);
    const old = bot.links.all().find(item => item.type === type), link = bot.links.connect(type, credentials, account);
    // Mêmes compte et personne, nouveaux identifiants : l'écoute repart avec eux. Un autre compte : celle de l'ancien s'arrête.
    if (old) { await this.stop(old.id); this.present(bot); this.scrub(bot); }
    const invite = link.person ? undefined : this.invite(bot, link.id);
    this.beat(bot);
    return { link: this.view(bot).find(item => item.id === link.id)!, ...(invite ? { invite } : {}) };
  }
  /** Après une attente : supprimé entre-temps, il n'a plus rien à relier, et une écoute ouverte maintenant n'aurait plus personne pour la fermer. */
  private present(bot: LinkedBot): void { if (this.host.removed(bot)) refuse("This bot was deleted."); }
  invite(bot: LinkedBot, id: string): BotInvite {
    const link = bot.links.get(id) ?? refuse("This connection does not exist."), connector = this.connector(link.type), { code, until } = bot.links.invite(id), url = connector.invite?.(link.account, code);
    return { code, until, ...(url ? { url } : {}) };
  }
  async remove(bot: LinkedBot, id: string): Promise<void> {
    if (!bot.links.get(id)) refuse("This connection does not exist.");
    await this.stop(id);
    bot.links.remove(id);
    this.scrub(bot);
  }
  private scrub(bot: LinkedBot): void { if (bot.store.scrub()) this.stained.delete(bot.id); else this.stained.add(bot.id); }

  view(bot: LinkedBot): BotLink[] {
    return bot.links.all().map(({ id, type, account, person, linkedAt, pairing }) => {
      const live = this.lives.get(id);
      return { id, type, label: this.host.connectors.find(item => item.type === type)?.label ?? type, account: account.handle ?? account.name, ...(person ? { person: person.handle ?? person.name } : {}), ...(linkedAt ? { linkedAt } : {}), ...(pairing ? { pairing: true } : {}),
        state: live?.state ?? "connecting", ...(live?.problem ? { problem: live.problem } : {}) };
    });
  }
  /** Change quand l'état d'une écoute change, sans que la base ait bougé. */
  mark(bot: LinkedBot): string { return bot.links.all().map(({ id, pairing }) => `${id}${this.lives.get(id)?.state}${this.lives.get(id)?.problem ?? ""}${pairing}`).join(); }

  // ---------------------------------------------------------------- Battement

  /** À chaque battement du service : écoutes à ouvrir, avis à transmettre, envois à faire. */
  beat(bot: LinkedBot): void {
    if (this.closing.signal.aborted) return;
    if (this.stained.has(bot.id)) this.scrub(bot);
    for (const link of bot.links.all()) {
      const connector = this.host.connectors.find(item => item.type === link.type);
      if (!connector) continue;
      const live = this.lives.get(link.id) ?? this.open(bot, link, connector);
      if (link.person) this.forward(bot, link, connector);
      this.flush(bot, link.id, live);
      this.show(bot, link, live);
    }
  }

  private open(bot: LinkedBot, link: Link, connector: Connector): Live {
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, this.closing.signal]);
    const live: Live = { connector, abort, line: { credentials: link.credentials, account: link.account, signal, fetch: this.host.fetch }, state: "connecting", until: 0, slips: 0, sign: 0, hush: 0, done: Promise.resolve() };
    this.lives.set(link.id, live);
    live.done = this.listen(bot, link.id, live).catch(() => this.host.trace(`${bot.id} ${link.type} listening ended`));
    return live;
  }
  private async stop(id: string): Promise<void> {
    const live = this.lives.get(id);
    if (!live) return;
    live.abort.abort();
    // Gardée jusqu'au bout : un battement qui ne la trouverait plus en ouvrirait une autre.
    await Promise.allSettled([live.done, live.sending]);
    if (this.lives.get(id) === live) this.lives.delete(id);
  }
  /** Le bot s'en va : sa base va se fermer. */
  async drop(bot: LinkedBot): Promise<void> { let ids: string[] = []; try { ids = bot.links.all().map(({ id }) => id); } catch { /* Base illisible : ses écoutes finissent avec le service. */ } await Promise.all(ids.map(id => this.stop(id))); }
  async close(): Promise<void> { this.closing.abort(); await Promise.allSettled([...this.lives.values()].flatMap(({ done, sending }) => [done, sending])); }

  private turn(live: Live, state: BotLink["state"], problem?: string): void {
    if (live.state === state && live.problem === problem) return;
    live.state = state;
    if (problem === undefined) delete live.problem; else live.problem = problem;
    this.host.moved();
  }

  private async listen(bot: LinkedBot, id: string, live: Live): Promise<void> {
    const { connector, line } = live, { signal } = line, first = this.host.retryMs ?? RETRY_MS;
    let delay = first, slips = 0;
    while (!signal.aborted) {
      let wait: number;
      try {
        const cursor = bot.links.get(id)?.cursor;
        await connector.listen({ ...line, ...(cursor === undefined ? {} : { cursor }), online: () => { delay = first; slips = 0; this.turn(live, "online"); },
          receive: (arrivals, next) => {
            const outcomes = bot.links.receive(id, connector, bot.inbound, arrivals, next);
            // Sans attendre : « stop » ne doit pas faire la queue derrière une commande lente.
            for (const outcome of outcomes) void this.act(bot, id, live, outcome).catch(() => this.host.trace(`${bot.id} ${connector.type} ${outcome.type} failed`));
            if (outcomes.some(outcome => outcome.type === "message")) this.host.moved();
          } });
        wait = delay;
      } catch (error) {
        if (signal.aborted) return;
        const failure = error instanceof ConnectorError ? error : new ConnectorError("retry", `${connector.label} stopped answering.`);
        this.host.trace(`${bot.id} ${connector.type} ${reason(failure)}`);
        // Une seule demande perdue en route n'est pas une panne : la suivante le dira.
        if (live.state !== "online" || slips++ || failure.retryMs !== undefined || failure.kind !== "retry" && failure.kind !== "unknown") this.turn(live, "offline", failure.message);
        if (failure.kind === "credentials") {
          bot.store.notify("error", `${connector.label} is disconnected`, failure.message, { view: "connections", id });
          this.host.moved();
          return;
        }
        wait = failure.retryMs ?? (failure.kind === "conflict" ? Math.max(delay, this.host.retryMs ?? CONFLICT_MS) : delay);
      }
      delay = Math.min(delay * 2, RETRY_MAX_MS);
      await pause(wait, undefined, { signal }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- Ce que la personne envoie

  private async act(bot: LinkedBot, id: string, live: Live, outcome: Outcome): Promise<void> {
    const { connector, line } = live, person = bot.links.get(id)?.person?.id, controls = this.host.controls(bot, outcome.type === "command" ? outcome.mark : undefined), { name } = controls, { prefix } = connector;
    const to = "address" in outcome ? outcome.address : undefined;
    const say = (reply: Reply) => {
      // Retirée ou reliée à quelqu'un d'autre pendant la commande : la réponse n'a plus de destinataire.
      if (outcome.type !== "code" && bot.links.get(id)?.person?.id !== person) return;
      bot.outbox.tell({ id, name: connector.label }, reply, "command", to);
      this.flush(bot, id, live);
    };
    const settle = (arrival: string) => { void connector.settle?.(line, arrival).catch(() => { /* Le bouton cessera seul d'attendre. */ }); };
    switch (outcome.type) {
      case "paired": {
        const waiting = this.host.asks(bot).length;
        say({ text: `You are connected to ${name}. Write here as you would in Octave. ${prefix}help lists the commands.`, ...(waiting ? { choices: [{ label: `${waiting} waiting for you`, command: "pending" }] } : {}) });
        this.host.trace(`${bot.id} ${connector.type} paired`);
        this.host.moved();
        await connector.publish?.(line, BOT_COMMANDS.filter(command => !command.hidden).map(({ name, description }) => ({ name, description }))).catch(() => this.host.trace(`${bot.id} ${connector.type} commands not published`));
        return;
      }
      case "code": say({ text: outcome.left > 0 ? "This bot only answers its owner. Send the code that Octave shows." : "Too many wrong codes. Ask Octave for a new one." }); return;
      case "unread": say({ text: outcome.attachments.length ? `I can only read text here for now, not a ${outcome.attachments.join(" or a ")}.` : "I can only read text here for now." }); return;
      case "expired": settle(outcome.arrival); say({ text: `This button is too old. ${prefix}pending shows what still waits for you.` }); return;
      case "message": {
        const reason = this.host.idle(bot);
        if (reason) say({ text: `${reason} Your message is kept, and will be read when ${name} starts.`, choices: [{ label: `Start ${name}`, command: "start" }] });
        return;
      }
      case "command": {
        if (outcome.arrival) settle(outcome.arrival);
        say(await runBotCommand(controls, outcome, prefix));
        this.host.moved();
      }
    }
  }

  // ---------------------------------------------------------------- Ce que la personne reçoit

  /** Les notifications d'Octave, avec les deux réponses quand il en faut une. Le texte à approuver vient de la demande, en entier. */
  private forward(bot: LinkedBot, link: Link, connector: Connector): void {
    if (!bot.store.get("SELECT 1 FROM notifications WHERE seq > ? LIMIT 1", link.noticed)) return;
    const asks = this.host.asks(bot), name = bot.store.settings.name;
    bot.store.write(() => {
      for (const { kind, title, text, ref } of bot.links.news(link)) {
        const ask = asks.find(item => item.id === ref), plain = kind === "message" && title === name ? text : `**${title}**\n\n${text}`;
        bot.outbox.tell({ id: link.id, name: connector.label }, ask ? askReply(ask) : { text: plain }, "notice");
      }
    });
  }

  private flush(bot: LinkedBot, id: string, live: Live): void {
    if (live.sending || this.host.now() < live.until || live.line.signal.aborted) return;
    if (!bot.outbox.due(id)) return;
    const { connector, line } = live;
    // Avant de prendre un message : pendant cette attente il reste à envoyer, même si Octave s'arrête ou si la personne est remplacée.
    live.sending = this.hide(live).then(() => bot.outbox.carry(id, {
      split: row => connector.split(row.purpose === "send" && row.trust === "external" ? `${row.text}\n\n(Written after reading text from outside.)` : row.text),
      send: async (part, last, row) => {
        const to = row.address ? JSON.parse(row.address) as Address : bot.links.get(id)?.address;
        if (!to) throw new ConnectorError("refused", "Nobody is connected yet.");
        // La nuit, seul ce que la personne vient de demander sonne : le résultat d'une session arrive quand il veut.
        const awaited = row.purpose === "command" || row.purpose === "reply" && bot.inbound.inbound(row.event!)?.origin === "channel";
        const choices = last && row.choices ? bot.links.offer(id, JSON.parse(row.choices) as NonNullable<Reply["choices"]>) : undefined;
        await connector.send(line, to, { text: part, ...(choices ? { choices } : {}), ...(!awaited && this.host.quiet(bot) ? { quiet: true } : {}) });
        // Ce message a pris la place du signe : si le bot travaille encore, un autre le suit aussitôt.
        live.sign = 0; delete live.waiting;
      } }, line.signal)).then(result => {
      const slipped = result?.failure.kind === "retry";
      if (result?.retryMs !== undefined) live.until = this.host.now() + (slipped && !live.slips && result.failure.retryMs === undefined ? SLIP_MS : result.retryMs);
      live.slips = slipped ? live.slips + 1 : 0;
      if (result) this.host.trace(`${bot.id} ${connector.type} send ${reason(result.failure)}`);
    }, () => { live.until = this.host.now() + RETRY_MS; this.host.trace(`${bot.id} ${connector.type} send failed`); }).finally(() => { live.sending = undefined; });
  }

  /** Le signe en route aboutit, ou s'arrête : la réponse qui suit ne doit pas le voir arriver après elle. */
  private async hide({ showing }: Live): Promise<void> {
    if (!showing) return;
    await Promise.race([showing.done, pause(SHOWN_MS, undefined, { ref: false })]);
    showing.abort.abort();
  }
  private show(bot: LinkedBot, link: Link, live: Live): void {
    const { connector, line } = live, now = this.host.now();
    if (!connector.typing || line.signal.aborted || live.state !== "online" || live.showing || live.sending || now < Math.max(live.sign, live.hush) || this.host.idle(bot)) return;
    const row = bot.store.get<{ id: string; address: string | null }>("SELECT id, address FROM inbound WHERE ref = ? AND origin = 'channel' AND status = 'working' ORDER BY rowid LIMIT 1", link.id), to = row?.address ? JSON.parse(row.address) as Address : undefined;
    if (!row || !to) return;
    live.sign = now + TYPING_MS;
    const { event, bubble, step } = live.waiting ?? { event: "", bubble: 0, step: 0 }, abort = new AbortController();
    live.waiting = event === row.id ? { event, bubble, step: step + 1 } : { event: row.id, bubble: this.bubbles = Math.max(this.bubbles + 1, Math.floor(now / 1000)), step: 0 };
    // Un signe, pas un message : son échec ne se dit pas. Une demande de ralentir se respecte.
    const done = connector.typing({ ...line, signal: AbortSignal.any([line.signal, abort.signal]) }, to, live.waiting)
      .catch((error: unknown) => { if (error instanceof ConnectorError && error.retryMs !== undefined) live.hush = this.host.now() + error.retryMs; }).finally(() => { delete live.showing; });
    live.showing = { abort, done };
  }
}
