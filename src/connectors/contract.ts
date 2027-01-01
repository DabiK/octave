// Ce qu'une messagerie doit savoir faire pour qu'un bot y parle. Rien ici ne dépend de l'une d'elles, et rien ailleurs ne doit
// regarder laquelle c'est : en ajouter une, c'est écrire un fichier et l'inscrire dans index.ts.

import type { Logo } from "./logos.ts";
import { Unsent } from "./request.ts";

/** Où répondre. `thread` : fil de discussion, pour les messageries qui en ont. */
export interface Address { conversation: string; thread?: string }
/** `id` : identifiant stable de la messagerie. Un nom se change et s'imite, il ne sert qu'à l'affichage. */
export interface Person { id: string; name: string; handle?: string }
interface Arrival { /** Unique et stable : le même message reçu deux fois ne compte qu'une fois. */ id: string; at: string; sender: Person }
export type Incoming =
  | Arrival & { type: "message"; address: Address; /** Conversation privée entre cette personne et le bot. */ direct: boolean; /** Mention explicite du bot dans un espace partagé, jamais une commande. */ mention?: true; text: string; /** Écrit par quelqu'un d'autre, que cette personne transmet. */ forwarded?: true; /** Code apporté par le lien d'association, quand la personne l'a suivi. */ code?: string;
      /** Genres des pièces jointes que le connecteur ne lit pas : « photo », « voice message ». */ attachments: string[] }
  /** La personne a choisi une réponse proposée. `choice` : identifiant donné à l'envoi. */
  | Arrival & { type: "choice"; choice: string; /** Où elle l'a choisie. */ address?: Address };

/** `id` : 64 caractères au plus, sans espace. */
export interface Choice { id: string; label: string }
/** Octets déjà validés, jamais une adresse locale ou distante. */
export interface DocumentFile { name: string; mime: string; size: number; bytes: Uint8Array }
export interface FileSupport { maxBytes: number; captionChars: number; group: boolean; requirement?: string }
export interface Outgoing {
  /** Markdown simple, ou légende facultative (vide sans légende). */ text: string;
  /** Lot ordonné, un seul document si le connecteur ne sait pas grouper. */ files?: DocumentFile[];
  /** Réponses proposées, sous ce message. */ choices?: Choice[]; /** Sans son. */ quiet?: boolean }

export type Credentials = Record<string, string>;
export interface Field { name: string; label: string; help: string; /** Jamais montré ni écrit dans un journal. */ secret?: true }
/** Le compte que le bot tient sur cette messagerie. */
/** Une source d’événements partagée ne peut pas être répartie entre deux bots. Empreinte interne, jamais affichée. */
export type Account = Person & { reservation?: string };
/** Ce que reçoit chaque appel. `fetch` est remplacé dans les essais. */
export interface Line { credentials: Credentials; account: Account; signal: AbortSignal; fetch: typeof fetch }
export interface Listening extends Line {
  /** Permission explicite : recevoir les mentions dans les espaces partagés. */ mentions?: boolean;
  /** Rendu par le dernier `receive`, pour reprendre où l'écoute s'était arrêtée. */ cursor?: string;
  /** La messagerie répond. À redire à chaque échange : une panne passée s'efface. */ online(): void;
  /** Enregistre les arrivées et le curseur d'un seul geste. Une fois rendue, le connecteur peut les confirmer à la messagerie ; si elle échoue, il ne le doit pas. */
  receive(arrivals: Incoming[], cursor?: string): void;
}

export interface Connector {
  /** Nom court, en minuscules : `octave bot connect NOVA telegram`. */ type: string;
  label: string;
  /** Ce que la personne doit fournir, et comment l'obtenir. Les écrans sont faits à partir d'ici. */ /** Appairage d'un appareil, répertoire créé par le service et jamais saisi sur un écran. */
  device?: { pair(directory: string, signal: AbortSignal, qr: (url: string) => void): Promise<Account>; revoke(directory: string): Promise<void> };
  /** Identité et DM stables ; ne jamais répondre à un inconnu. */
  strictDM?: true;
  setup: { /** Sans logo, la page montre l'initiale du nom. */ logo?: Logo; primary?: true; mentions?: true; qr?: string; steps: string[]; fields: Field[] };
  /** Ce que l'agent doit savoir de l'écran où sa réponse sera lue. */ style: string;
  /** Ce qui ouvre une commande. Slack garde « / » pour les siennes. */ prefix: string;
  /** Vérifie les identifiants sans rien changer sur la messagerie. */
  check(line: Omit<Line, "account">): Promise<Account>;
  /** Écoute jusqu'à l'arrêt de `signal`, ou jusqu'à une panne : l'hôte décide alors quand recommencer. */
  listen(line: Listening): Promise<void>;
  /** Envoie un morceau. `signal` expire aussi au changement de titulaire : le vérifier après chaque préparation et
   * avant toute nouvelle tentative. `listener` identifie l’écoute qui, elle, peut continuer. Une `ConnectorError` dit si le morceau est parti. */
  send(line: Line & { listener?: AbortSignal }, to: Address, message: Outgoing): Promise<void>;
  /** Absent : texte seulement. L’hôte applique aussi le plafond du lot. */
  files?: FileSupport;
  /** Coupe un texte à la taille d'un message. */
  split(text: string): string[];
  /** Lien qui ouvre la conversation et envoie le code d'association. */
  invite?(account: Account, code: string): string;
  /** Un choix a été traité : la messagerie arrête de le montrer en attente. */
  settle?(line: Line, arrival: string): Promise<void>;
  /** Montre que le bot réfléchit, jusqu'à son prochain message. Rappelé toutes les quelques secondes, avec un `step` de plus à chaque fois. `bubble` : entier différent pour chaque attente. Son échec ne se voit pas. `line.signal` l'annule : sa bulle suivrait la réponse. */
  typing?(line: Line, to: Address, waiting: { bubble: number; step: number }): Promise<void>;
  /** Propose les commandes dans l'interface de la messagerie. */
  publish?(line: Line, commands: { name: string; description: string }[]): Promise<void>;
}

/**
 * `credentials` : refusés, la personne doit en donner d'autres. `conflict` : un autre programme lit déjà ce compte. `refused` : la
 * messagerie ne prendra jamais ce message. `retry` : rien n'est parti, réessayer. `unknown` : le message est peut-être parti.
 */
export type ConnectorFailure = "credentials" | "conflict" | "refused" | "retry" | "unknown";
/**
 * Code de la panne si rien n'est parti : l'envoi peut recommencer. `trackedFetch` le sait. Sans lui, il faut qu'aucune connexion ne se soit
 * ouverte : le même code pendant une lecture ne prouve rien, le message a pu arriver avant. Node rend une erreur par adresse quand aucune n'a répondu.
 */
export function unreached(error: unknown): string | undefined {
  if (error instanceof Unsent) return error.code;
  const { code, syscall, errors } = ((error as { cause?: unknown } | undefined)?.cause ?? {}) as { code?: unknown; syscall?: unknown; errors?: unknown };
  const tried = Array.isArray(errors) && errors.length ? errors as { syscall?: unknown }[] : [{ syscall }];
  return typeof code === "string" && (code === "UND_ERR_CONNECT_TIMEOUT" || tried.every(item => item?.syscall === "connect" || item?.syscall === "getaddrinfo")) ? code : undefined;
}

/** Son message est montré à la personne : ni identifiant, ni adresse d'appel, ni texte d'un message. */
export class ConnectorError extends Error {
  readonly kind: ConnectorFailure;
  /** Attente demandée par la messagerie. */
  readonly retryMs?: number;
  /** Code de la panne de réseau, pour le journal. */
  readonly code?: string;
  constructor(kind: ConnectorFailure, message: string, retryMs?: number, code?: string) { super(message); this.kind = kind; if (retryMs !== undefined) this.retryMs = retryMs; if (code !== undefined) this.code = code; }
}

/** Coupe entre deux paragraphes, sinon deux lignes, sinon deux mots. Un bloc de code coupé est refermé, puis rouvert. */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [], FENCE = "```", LANGUAGE = /^```[\w+#.-]{0,20}/;
  let rest = text.trim(), open = "";
  while (open.length + rest.length > max) {
    // Place pour refermer un bloc de code.
    const room = Math.max(max - open.length - FENCE.length - 1, 2), slice = rest.slice(0, room);
    let at = Math.max(slice.lastIndexOf("\n\n"), 0);
    if (at < room / 2) at = Math.max(slice.lastIndexOf("\n"), 0);
    if (at < room / 2) at = Math.max(slice.lastIndexOf(" "), 0);
    // Jamais au milieu d'un caractère écrit sur deux unités.
    if (at < room / 2) at = /[\uD800-\uDBFF]$/.test(slice) ? room - 1 : room;
    const head = open + rest.slice(0, at), fences = [...head.matchAll(/^```[^\n`]*$/gm)];
    const inside = fences.length % 2 === 1;
    parts.push(inside ? `${head}\n${FENCE}` : head);
    // Seulement son langage : un bloc écrit sur une seule ligne se répéterait en entier.
    open = inside ? `${LANGUAGE.exec(fences.at(-1)![0])![0]}\n` : "";
    rest = inside ? rest.slice(at).replace(/^\n/, "") : rest.slice(at).trimStart();
  }
  if (rest || !parts.length) parts.push(open + rest);
  return parts;
}
