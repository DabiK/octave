import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AgentRunError } from "./agent-run.ts";
import { publish, requestReceipt, syncDirectory } from "./execution-store.ts";
import { privateEntry, publishPrivate } from "./private-entry.ts";

/** Texte d'un événement, en unités UTF-16. */
export const EVENT_TEXT_CHARS = 8192;
/** Début de la source d'un message reçu par une messagerie reliée : `channel.telegram`. */
export const CHANNEL_SOURCE = "channel.";
/** Texte d'un tel message : une personne y colle plus long qu'un programme n'en envoie. */
export const CHANNEL_TEXT_CHARS = 32_768;
/** Un fichier valide tient dessous, échappements JSON compris : au-delà, il n'est pas lu. */
const EVENT_FILE_BYTES = 256 * 1024;

export interface EventPolicy {
  /** Pendant un tour : le remettre à ce tour, attendre la fin du tour, ou l'abandonner. */
  ifActive: "deliver" | "hold" | "discard";
  /** Au repos : ouvrir un tour, ou attendre le prochain tour. */
  ifIdle: "wake" | "hold";
}
export interface InboxEvent extends EventPolicy {
  schemaVersion: 1;
  /** Stable, choisi par la source : deux dépôts du même identifiant ne comptent qu'une fois. */
  id: string;
  source: string;
  at: string;
  text: string;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** Nom du fichier d'un événement : son identifiant peut contenir n'importe quel caractère. */
export const eventFile = (id: string) => sha256(id) + ".json";
/** Identifiant de demande dérivé de celui de l'événement et du rang de l'essai : `ExecutionStore` ne partage que les UUID entre les reprises. */
export function eventRequestId(id: string, attempt = 0): string {
  const hex = sha256((attempt ? `octave-event-retry\0${attempt}\0` : "octave-event\0") + id);
  // Version 8 (RFC 9562) : contenu propre à l'application.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function parsePolicy(ifActive: unknown, ifIdle: unknown): EventPolicy {
  if (ifActive !== "deliver" && ifActive !== "hold" && ifActive !== "discard") throw new AgentRunError("ifActive must be 'deliver', 'hold' or 'discard'.");
  if (ifIdle !== "wake" && ifIdle !== "hold") throw new AgentRunError("ifIdle must be 'wake' or 'hold'.");
  return { ifActive, ifIdle };
}

function parseEvent(value: unknown): InboxEvent {
  const row = value as Partial<Record<keyof InboxEvent, unknown>> | null;
  if (!row || typeof row !== "object" || row.schemaVersion !== 1) throw new AgentRunError("Unknown event version.");
  const { id, source, at, text } = row;
  if (typeof id !== "string" || !id || id.length > 512) throw new AgentRunError("Event id must be 1 to 512 characters long.");
  if (typeof source !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(source)) throw new AgentRunError("Invalid event source.");
  if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) throw new AgentRunError("Event date must be ISO 8601.");
  const most = source.startsWith(CHANNEL_SOURCE) ? CHANNEL_TEXT_CHARS : EVENT_TEXT_CHARS;
  if (typeof text !== "string" || !text.trim() || text.length > most) throw new AgentRunError(`Event text must be 1 to ${most} characters long.`);
  // Les champs inconnus sont ignorés : une source plus récente reste lisible.
  return { schemaVersion: 1, id, source, at: new Date(at).toISOString(), text, ...parsePolicy(row.ifActive, row.ifIdle) };
}

function openDirectory(path: string) {
  mkdirSync(path, { mode: 0o700, recursive: true });
  privateEntry(path, true);
}

/**
 * Dépose un événement dans la boîte d'une lignée, depuis n'importe quel processus du même utilisateur.
 * Rend faux si cet identifiant a déjà été déposé, qu'il attende encore ou qu'il ait été traité.
 */
export function depositEvent(root: string, event: InboxEvent): boolean {
  const row = parseEvent(event), inbox = join(root, "inbox"), name = eventFile(row.id);
  privateEntry(root, true);
  openDirectory(inbox);
  if (privateEntry(join(inbox, "done"), true, true) && privateEntry(join(inbox, "done", name), false, true)) return false;
  const temp = join(inbox, randomUUID() + ".tmp");
  try {
    writeFileSync(temp, JSON.stringify(row), { mode: 0o600, flag: "wx", flush: true });
    // Contrairement à un renommage, un lien refuse d'écraser : le premier dépôt gagne, et le fichier naît complet.
    publishPrivate(temp, join(inbox, name), false);
    syncDirectory(inbox);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally { rmSync(temp, { force: true }); }
}

/** Vrai si cet événement a déjà été déposé, qu'il attende encore ou non. */
export function depositedEvent(root: string, id: string): boolean {
  const inbox = join(root, "inbox"), name = eventFile(id);
  return privateEntry(inbox, true, true) && (privateEntry(join(inbox, name), false, true) || privateEntry(join(inbox, "done"), true, true) && privateEntry(join(inbox, "done", name), false, true));
}

/** Lecture de la boîte par le seul moteur propriétaire de la lignée. */
export class EventInbox {
  private readonly path: string;
  private readonly guard: () => void;
  private readonly onRejected?: (file: string) => void;
  /** Un fichier publié n'est changé que par `replace` : il n'est lu qu'une fois. */
  private readonly known = new Map<string, InboxEvent>();

  constructor(root: string, guard: () => void, onRejected?: (file: string) => void) {
    this.path = join(root, "inbox");
    this.guard = guard;
    this.onRejected = onRejected;
  }

  /** Événements en attente, du plus ancien au plus récent. */
  pending(): InboxEvent[] {
    if (!privateEntry(this.path, true, true)) return [];
    const names = readdirSync(this.path).filter(name => /^[a-f0-9]{64}\.json$/.test(name)), present = new Set(names);
    for (const name of this.known.keys()) if (!present.has(name)) this.known.delete(name);
    for (const name of names) {
      if (this.known.has(name)) continue;
      // Déposé de nouveau pendant son traitement : le second exemplaire n'a plus d'objet.
      if (this.treated(name)) { this.guard(); rmSync(join(this.path, name), { force: true }); continue; }
      try { this.known.set(name, this.read(name)); }
      catch (error) {
        // Disparu, ou illisible pour une raison passagère : la lecture suivante réessaie.
        if (!(error instanceof AgentRunError) && !(error instanceof SyntaxError)) continue;
        this.move(name, "rejected");
        this.onRejected?.(name);
      }
    }
    return [...this.known.values()].sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1);
  }

  /** Vrai si l'événement a déjà été remis, a déjà ouvert un tour ou a été abandonné. */
  settled(id: string): boolean { return this.treated(eventFile(id)); }

  /** Vrai aussi quand sa demande est admise sans que l'événement ait été rangé : un moteur tué entre les deux ne la rejouera pas. */
  spent(id: string): boolean {
    if (this.settled(id)) return true;
    for (let attempt = 0; ; attempt++) {
      const row = requestReceipt(dirname(this.path), eventRequestId(id, attempt));
      if (!row?.unanswered) return row !== undefined && !row.prepared;
    }
  }

  /** Met à jour un événement en attente, sous le même identifiant. */
  replace(event: InboxEvent): void {
    const name = eventFile(event.id);
    this.guard();
    publish(join(this.path, name), event);
    this.known.set(name, event);
  }

  /** L'événement est traité : il ne sera plus jamais présenté. */
  settle(id: string): void {
    const name = eventFile(id);
    if (privateEntry(join(this.path, name), false, true)) this.move(name, "done");
    this.known.delete(name);
  }

  private treated(name: string): boolean {
    const done = join(this.path, "done");
    return privateEntry(done, true, true) && privateEntry(join(done, name), false, true);
  }

  private read(name: string): InboxEvent {
    const path = join(this.path, name);
    privateEntry(path, false);
    if (lstatSync(path).size > EVENT_FILE_BYTES) throw new AgentRunError("Event file is too large.");
    const event = parseEvent(JSON.parse(readFileSync(path, "utf8")));
    if (eventFile(event.id) !== name) throw new AgentRunError("Event file does not match its id.");
    return event;
  }

  private move(name: string, state: "done" | "rejected"): void {
    this.guard();
    const target = join(this.path, state);
    openDirectory(target);
    publishPrivate(join(this.path, name), join(target, name), true);
    syncDirectory(target);
    syncDirectory(this.path);
  }
}
