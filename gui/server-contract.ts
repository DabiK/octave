/**
 * Contrat entre la page et le service pour les serveurs de la personne et le déplacement d'une session. Des types seulement.
 * Les demandes partent en `POST /api/servers` avec `{ launcher, ...ServerRequest }`. Un refus arrive avec un statut 4xx et une phrase lisible.
 * La page ne donne jamais de commande : elle nomme une étape, et le service écrit lui-même ce que le terminal lancera.
 */
/** Tout ce que la personne doit savoir avant d'accepter : ce qui part, ce qui s'arrête, ce qui reste. Le terminal et l'app l'affichent chacun à leur façon. */
export interface MovePlan {
  session: string; title?: string; host: string; /** Depuis le dossier personnel du serveur. */ folder: string; platform: string; free: number;
  goes: { name: string; text: string }[]; restarts: string[];
  /** Fichiers laissés ici, que la personne peut ajouter. Les noms de secrets d'abord. */ left: { path: string; secret: boolean }[];
  stays: string[]; notices: string[];
  /** Taille des fichiers du projet qui partent, hors commits. */ bytes: number;
}

export type StepId = "connect" | "account" | "tools" | "octave" | "boot" | "model";

export interface SetupStep {
  id: StepId;
  /** `optional` : utile, sans empêcher un déplacement. `later` : illisible tant qu'une étape précédente manque. */
  state: "done" | "todo" | "optional" | "later";
  detail: string;
  /** À lancer sur le serveur, ou ici si `local`. */
  command?: string;
  local?: true;
  /** Accès administrateur au même serveur, avec lequel lancer cette commande. */
  on?: string;
  link?: { label: string; url: string };
  /** Autre compte du même serveur, où Octave est déjà installé. */
  use?: string;
}

/** État d'un serveur, lu par SSH sans rien y changer. */
export interface ServerCheck { host: string; /** Une session peut y être déplacée. */ ready: boolean; root?: true; steps: SetupStep[] }
export interface SavedServer { host: string; ready: boolean; checkedAt: string; /** Cet accès se connecte en root. */ root?: true }

export type MoveView = { id: string; session: string; host: string } & (
  /** `sent` et `total` en octets, pendant un envoi. */
  | { phase: "working"; step: string; sent?: number; total?: number }
  /** Attend l'accord de la personne. Un dossier ajouté la repose, avec le nouveau plan. `problem` : le dernier ajout refusé. */
  | { phase: "review"; plan: MovePlan; problem?: string }
  | { phase: "done"; folder: string; command: string; notes: string[] }
  /** `closed` : la session, ouverte au départ, a été fermée ici. `unsure` : elle est peut-être arrivée. */
  | { phase: "failed"; reason: string; closed: boolean; unsure?: true }
  | { phase: "cancelled"; reason: string; closed: boolean });

export interface ServerState {
  servers: SavedServer[];
  /** Raccourcis de ~/.ssh/config. */
  aliases: string[];
  /** Le service sait ouvrir un terminal sur cet ordinateur. */
  terminal: boolean;
  /** Déplacement en cours, ou fini et pas encore lu. */
  move?: MoveView;
}

export type ServerRequest =
  | { action: "state" }
  | { action: "check"; host: string }
  | { action: "forget"; host: string }
  /** Ferme la session si elle est ouverte ici, puis prépare le plan. */
  | { action: "move"; session: string; host: string }
  | { action: "progress"; move: string }
  /** `include` : fichiers laissés ici à envoyer aussi. */
  | { action: "confirm"; move: string; include: string[] }
  | { action: "cancel"; move: string }
  /** La personne a lu le résultat : aucune page ne le montrera plus. */
  | { action: "dismiss"; move: string }
  /** Ouvre un terminal sur une étape d'un serveur vérifié, ou sur une session déplacée. */
  | { action: "terminal"; host: string; step: StepId }
  | { action: "terminal"; session: string };

export type ServerReply<A extends ServerRequest["action"]> =
  A extends "state" | "forget" ? ServerState
  : A extends "check" ? { check: ServerCheck }
  : A extends "terminal" | "dismiss" ? Record<string, never>
  : { move: MoveView };
