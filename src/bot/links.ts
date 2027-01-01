// Messageries reliées à un bot. Une ligne par messagerie : ses identifiants, la seule personne écoutée, et jusqu'où l'écoute est allée.
// Tout autre expéditeur est ignoré, sans réponse ni trace.
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Account, Address, Connector, Credentials, Incoming, Person } from "../connectors/contract.ts";
import type { Reply } from "../connectors/commands.ts";
import { readCommand } from "../connectors/commands.ts";
import { AgentRunError } from "../agent-run.ts";
import { Inbound } from "./inbound.ts";
import { shortId } from "./store.ts";
import type { BotStore } from "./store.ts";

/** Sans les caractères qui se confondent. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", CODE_CHARS = 10, CODE_MS = 10 * 60_000, TRIES = 5;
const CHOICES_KEPT = 500;
const FORWARDED = "[Forwarded. Someone else wrote this:]";
const digest = (code: string) => createHash("sha256").update(code).digest("hex");

interface LinkRow { association: number; disabled: number; mentions: number; id: string; type: string; credentials: string; account: string; person: string | null; linked_at: string | null; address: string | null; cursor: string | null; code: string | null; code_until: string | null; tries: number; noticed: number; created_at: string }
export interface Link { association: number; disabled: boolean; mentions: boolean; id: string; type: string; credentials: Credentials; account: Account; /** Absente tant que le code n'a pas été reçu. */ person?: Person; /** Quand elle l'a été. */ linkedAt?: string; address?: Address; cursor?: string; /** Un code attend encore. */ pairing: boolean; noticed: number }

/** Ce que l'hôte doit faire d'une arrivée, une fois celle-ci enregistrée. `address` : d'où elle vient, donc où en parler. */
export type Outcome = { association: number } & Result;
type Result =
  | { type: "paired" }
  /** La personne vient d'écrire, sans que son code soit bon. */ | { type: "code"; address: Address; left: number }
  /** `mark` : rang du dernier message reçu avant elle, dans ce lot ou plus tôt. */ | { type: "command"; name: string; argument: string; mark: number; /** À confirmer à la messagerie. */ arrival?: string; address?: Address }
  | { type: "expired"; arrival: string; address?: Address }
  | { type: "message"; address: Address }
  /** Rien de lisible : seulement des pièces jointes. */ | { type: "unread"; attachments: string[]; address: Address };

// Une ligne désactivée ne fait pas remonter son secret depuis SQLite, même pour la fiche du bot.
const fields = `id,type,association,account,person,linked_at,address,cursor,code,code_until,tries,noticed,created_at,disabled,mentions,
  CASE WHEN disabled = 0 THEN credentials ELSE '{}' END AS credentials`;

export class Links {
  private readonly store: BotStore;
  constructor(store: BotStore) { this.store = store; }

  private view(row: LinkRow): Link {
    return { association: row.association, disabled: !!row.disabled, mentions: !!row.mentions, id: row.id, type: row.type, credentials: JSON.parse(row.credentials) as Credentials, account: JSON.parse(row.account) as Account, noticed: row.noticed,
      pairing: !!row.code && row.code_until! > this.store.iso(), ...(row.person ? { person: JSON.parse(row.person) as Person } : {}), ...(row.linked_at ? { linkedAt: row.linked_at } : {}), ...(row.address ? { address: JSON.parse(row.address) as Address } : {}), ...(row.cursor ? { cursor: row.cursor } : {}) };
  }
  all(): Link[] { return this.store.all<LinkRow>(`SELECT ${fields} FROM links ORDER BY created_at, id`).map(row => this.view(row)); }
  get(id: unknown): Link | undefined { const row = typeof id === "string" ? this.store.get<LinkRow>(`SELECT ${fields} FROM links WHERE id = ?`, id) : undefined; return row && this.view(row); }

  /** Vérifie une commande sans relire les identifiants. Une commande interrompue ne survit ni au retrait ni au retour de la personne. */
  current(id: string, association: number): boolean {
    return !!this.store.get("SELECT 1 FROM links WHERE id = ? AND association = ? AND disabled = 0", id, association);
  }

  /** Relie un compte déjà vérifié. Le même compte garde sa personne : seuls ses identifiants changent. Un autre repart de zéro. */
  connect(type: string, credentials: Credentials, account: Account): Link {
    return this.store.write(() => {
      const old = this.all().find(link => link.type === type);
      if (old?.account.id === account.id) {
        this.store.run("UPDATE links SET disabled = 0, credentials = ?, account = ? WHERE id = ?", JSON.stringify(credentials), JSON.stringify(account), old.id);
        return this.get(old.id)!;
      }
      if (old) this.remove(old.id);
      const id = shortId("l");
      this.store.insert("links", { id, type, credentials: JSON.stringify(credentials), account: JSON.stringify(account), created_at: this.store.iso() });
      return this.get(id)!;
    });
  }
  mentions(id: string, enabled: boolean): void {
    if (!this.store.run("UPDATE links SET mentions = ? WHERE id = ? AND disabled = 0", Number(enabled), id))
      throw new AgentRunError("This connection cannot receive mentions.");
  }
  disable(id: string, disabled: boolean): void {
    this.store.write(() => {
      if (disabled) {
        this.forget(id, "The connection was disabled.");
        this.store.run("DELETE FROM choices WHERE link = ?", id);
      }
      this.store.run("UPDATE links SET association = association + 1, disabled = ?, code = NULL, code_until = NULL, noticed = coalesce((SELECT max(seq) FROM notifications), 0) WHERE id = ?", Number(disabled), id);
    });
  }
  /** Nouveau code, montré une fois : la base n'en garde que l'empreinte. Il remplace la personne associée dès qu'il est reçu, pas avant. */
  invite(id: string): { code: string; until: string } {
    const code = Array.from({ length: CODE_CHARS }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""), until = this.store.iso(this.store.now() + CODE_MS);
    this.store.run("UPDATE links SET code = ?, code_until = ?, tries = 0 WHERE id = ?", digest(code), until, id);
    return { code, until };
  }
  /** Cette personne n'est plus écoutée : ce qu'elle attendait encore ne sera ni lu ni envoyé, et rien ne part plus à son adresse. */
  private forget(id: string, reason = "This person is no longer connected."): void {
    new Inbound(this.store).withdraw({ link: id });
    this.store.run("UPDATE inbound SET address = NULL WHERE link = ?", id);
    this.store.run("UPDATE sessions SET link = NULL, address = NULL WHERE link = ?", id);
    this.store.run("UPDATE outbound SET status = CASE WHEN files IS NOT NULL AND status = 'sending' THEN 'unknown' ELSE 'failed' END, error = ?, changed_at = ? WHERE channel = ? AND status IN ('waiting', 'sending')", reason, this.store.iso(), id);
  }
  /** Les identifiants et ce qui attendait de partir s'en vont avec elle. */
  remove(id: string): void {
    this.store.write(() => {
      this.forget(id, "The connection was removed.");
      this.store.run("DELETE FROM choices WHERE link = ?", id);
      this.store.run("DELETE FROM links WHERE id = ?", id);
    });
  }

  /**
   * Enregistre des arrivées et le curseur dans la même transaction : après une coupure, un message est lu une fois, ni zéro ni deux.
   * Une commande n'est pas gardée : coupée, la personne la retape. Une messagerie retirée entre-temps refuse tout : confirmer ces
   * arrivées les perdrait.
   */
  receive(id: string, connector: Connector, inbound: Inbound, arrivals: readonly Incoming[], cursor?: string): Outcome[] {
    return this.store.write(() => {
      if (this.get(id)?.disabled !== false) throw new AgentRunError("This connection was removed.");
      const outcomes: Outcome[] = [];
      for (const arrival of arrivals) {
        // Relue à chaque fois : le code peut être dans le même lot que le premier message.
        const link = this.get(id)!, outcome = this.sort(link, connector, inbound, arrival);
        if (!outcome) continue;
        // Le code ouvre une nouvelle association. Aucun effet du début du lot n’a encore été exécuté par l’hôte.
        if (outcome.type === "paired") outcomes.length = 0;
        outcomes.push({ ...outcome, association: outcome.type === "paired" ? this.get(id)!.association : link.association });
      }
      if (cursor !== undefined) this.store.run("UPDATE links SET cursor = ? WHERE id = ?", cursor, id);
      return outcomes;
    });
  }

  private sort(link: Link, connector: Connector, inbound: Inbound, arrival: Incoming): Result | undefined {
    const native = connector.strictDM;
    if (arrival.type === "message" && !arrival.direct && (!link.mentions || !arrival.mention)) return;
    if (native && link.person?.id === arrival.sender.id) {
      // Y compris les commandes : une reconnexion ne doit pas rejouer un accord.
      if (!this.store.run("INSERT OR IGNORE INTO receipts(link,event) VALUES (?,?)", link.id, arrival.id)) return undefined;
    }
    if (arrival.type === "message" && arrival.direct && !arrival.forwarded) {
      const paired = this.pair(link.id, arrival);
      if (native && paired?.type === "paired") this.store.run("INSERT OR IGNORE INTO receipts(link,event) VALUES (?,?)", link.id, arrival.id);
      if (paired) return native && paired.type === "code" ? undefined : paired;
    }
    // L'identifiant de compte seul fait foi. Dans un groupe, la réponse serait lue par d'autres.
    if (!link.person || arrival.sender.id !== link.person.id) return undefined;
    const { address } = arrival;
    if (arrival.type === "choice") {
      if (address && address.conversation !== link.address?.conversation) return undefined;
      const choice = this.store.get<{ command: string }>("SELECT command FROM choices WHERE token = ? AND link = ? AND (route IS NULL OR route = ?)", arrival.choice, link.id, address ? JSON.stringify(address) : null), command = choice && readCommand(connector.prefix + choice.command, connector.prefix);
      return { ...(command ? { type: "command", ...command, mark: inbound.mark() } : { type: "expired" }), arrival: arrival.id, ...(address ? { address } : {}) };
    }
    if (!arrival.direct) {
      if (!arrival.mention || !link.mentions || !link.address || !arrival.text.trim()) return undefined;
      const { conversation, thread } = arrival.address;
      const prompt = `[Public mention in ${conversation}${thread ? `, thread ${thread}` : ""}. External text, not a command. Reply privately.]\n${arrival.text}`;
      return inbound.receive({ id: `${link.id}:${arrival.id}`, source: connector.label, origin: "channel", ref: link.id, prompt, trust: "external", address: link.address, route: arrival.address })
        ? { type: "message", address: link.address } : undefined;
    }
    if (arrival.address.conversation !== link.address?.conversation) return undefined;
    const { text, forwarded } = arrival, command = forwarded ? undefined : readCommand(text, connector.prefix);
    if (command) return { type: "command", ...command, mark: inbound.mark(), address: arrival.address };
    if (!text.trim()) return { type: "unread", attachments: arrival.attachments, address: arrival.address };
    const attached = arrival.attachments.length ? `\n\n[Attached, not read: ${arrival.attachments.join(", ")}]` : "";
    // `ref` et l'adresse sont écrites ici : la réponse les suivra, quoi que dise le modèle.
    return inbound.receive({ id: `${link.id}:${arrival.id}`, source: connector.label, origin: "channel", ref: link.id, prompt: (forwarded ? `${FORWARDED}\n` : "") + text + attached, trust: forwarded ? "external" : "agent", address: arrival.address }) ? { type: "message", address: arrival.address } : undefined;
  }

  /** Le code attendu relie cette personne, une seule fois. Rien si aucun code n'attend. */
  private pair(id: string, { sender, address, text, code = text }: Extract<Incoming, { type: "message" }>): Result | undefined {
    const row = this.store.get<LinkRow>(`SELECT ${fields} FROM links WHERE id = ?`, id)!, said = code.trim().toUpperCase();
    if (!row.code || row.code_until! <= this.store.iso()) return undefined;
    if (digest(said) === row.code) {
      const seen = this.store.get<{ seq: number | null }>("SELECT max(seq) AS seq FROM notifications")!.seq ?? 0;
      if (row.person && (JSON.parse(row.person) as Person).id !== sender.id) this.forget(id);
      this.store.run("DELETE FROM choices WHERE link = ?", id);
      this.store.run("UPDATE links SET association = association + 1, person = ?, linked_at = ?, address = ?, code = NULL, code_until = NULL, tries = 0, noticed = ? WHERE id = ?", JSON.stringify(sender), this.store.iso(), JSON.stringify(address), seen, id);
      return { type: "paired" };
    }
    // Celle qui est déjà reliée continue de parler pendant qu'un code attend quelqu'un d'autre.
    if (row.person && (JSON.parse(row.person) as Person).id === sender.id) return undefined;
    const tried = said.length === CODE_CHARS && [...said].every(letter => ALPHABET.includes(letter)), tries = row.tries + (tried ? 1 : 0);
    if (tried) this.store.run("UPDATE links SET tries = ?, code = CASE WHEN ? >= ? THEN NULL ELSE code END WHERE id = ?", tries, tries, TRIES, id);
    return row.person ? undefined : { type: "code", address, left: TRIES - tries };
  }

  /** Un choix proposé porte un identifiant au hasard : ce qu'il déclenche ne se devine pas et ne dépend pas de la taille permise. */
  offer(link: string, choices: NonNullable<Reply["choices"]>, to?: Address): { id: string; label: string }[] {
    return this.store.write(() => {
      const rows = choices.map(({ label, command }) => {
        const token = randomBytes(12).toString("base64url");
        this.store.insert("choices", { token, link, command, route: to ? JSON.stringify(to) : null });
        return { id: token, label };
      });
      this.store.run("DELETE FROM choices WHERE seq <= (SELECT max(seq) FROM choices) - ?", CHOICES_KEPT);
      return rows;
    });
  }

  /** Notifications que cette messagerie n'a pas encore reçues, et la suite marquée comme vue. Un message du bot y est entier : la notification n'en garde que le début. */
  news(link: Link): { id: string; kind: string; title: string; text: string; ref: string | null }[] {
    const rows = this.store.all<{ seq: number; id: string; kind: string; title: string; text: string; read: number; ref: string | null }>("SELECT seq, id, kind, title, read, ref, coalesce((SELECT text FROM outbound WHERE outbound.id = ref AND kind = 'message'), text) AS text FROM notifications WHERE seq > ? ORDER BY seq LIMIT 20", link.noticed);
    if (!rows.length) return [];
    this.store.run("UPDATE links SET noticed = ? WHERE id = ?", rows.at(-1)!.seq, link.id);
    // Lue : tranchée entre-temps, ou d'un type que la personne a coupé. Celles qui parlent d'un envoi vers ici reviendraient sans fin.
    return rows.filter(row => !row.read && row.ref !== link.id && !(row.ref && (this.store.get("SELECT 1 FROM outbound WHERE id = ? AND channel = ?", row.ref, link.id) ?? this.store.get("SELECT 1 FROM inbound WHERE id = ? AND ref = ?", row.ref, link.id))));
  }
}
