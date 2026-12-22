import type { Authorize } from "./authorize.ts";
import type { Readable, Writable } from "node:stream";

/** Port de sortie du moteur. L’adaptateur possède le processus et toutes ses ressources. */
export interface KernelProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly guestRoot?: string;
  readonly guestCwd?: string;
  readonly guestSnapshot?: string;
  readonly pid?: number;
  /** Délai d’annonce ready, démarrage de l’environnement compris (une VM par exemple). 5 s par défaut. */
  readonly readyTimeoutMs?: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  /** Se résout après fermeture des flux et nettoyage ; rejet en cas d’erreur. */
  readonly closed: Promise<void>;
}

export interface KernelLaunch {
  readonly cwd: string;
  readonly agentId: string;
  readonly kind: "main" | "spawn" | "fork";
  /** Racine de la copie Git isolée si le lancement se fait dans un sous-dossier de cette copie. */
  readonly isolatedRoot?: string;
  readonly signal?: AbortSignal;
  /** Répertoire privé du parent à exposer en lecture seule pour la restauration. */
  readonly snapshot?: string;
  /** Session du moteur, exposée au Python par OCTAVE_SESSION_ID. */
  readonly sessionId?: string;
}

export interface KernelLauncher {
  /** Nom de l’environnement pour le journal (gondolin…). */
  readonly sandbox?: string;
  /** Chaque lancement isole un nouveau kernel avec les mêmes droits sur le dossier initial. */
  readonly delegation?: "same-workspace";
  start(launch: KernelLaunch): Promise<KernelProcess>;
  /** Lancement sans repli : l’adaptateur doit cumuler les droits hôte et ce filtre supplémentaire. */
  startAuthorized?(launch: KernelLaunch, authorize: Authorize): Promise<KernelProcess>;
}
