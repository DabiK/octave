import type { BotReply, BotRequest } from "../../gui/bot-contract.ts";
import type { EngineInfo } from "./discovery.ts";

/** Une session ouverte pour cet écran : son moteur, son dossier, le nom que la personne lui a donné, et le bot qui y parle. */
export interface AttachedSession { engine: EngineInfo; folder: string; name?: string; bot?: string }
/** `state` : un tour en cours, ouverte au repos, ou seulement sauvegardée. */
export interface SessionRow { id: string; title?: string; folder: string; state: "running" | "open" | "saved"; at: string }
export interface SessionList { sessions: SessionRow[]; archived: SessionRow[]; trashed: SessionRow[] }

/** Les bots du service : les demandes de l'app, donc les mêmes bots. */
export interface BotDesk {
  ask<A extends Exclude<BotRequest["action"], "watch" | "open">>(request: BotRequest & { action: A }): Promise<BotReply<A>>;
  /** Démarre le bot au besoin et rend sa conversation. `signal` : l'écran n'attend plus la réponse. */
  open(bot: string, signal?: AbortSignal): Promise<AttachedSession>;
}

/**
 * Les sessions que l'écran partage avec les autres fenêtres d'Octave. Elles appartiennent au service d'arrière-plan : l'écran
 * demande, sans jamais lancer ni arrêter un moteur lui-même.
 */
export interface Sessions {
  list(): Promise<SessionList>;
  /** Sans `resume`, une nouvelle session. Avec, celle-ci : rejointe si elle est ouverte, reprise de sa sauvegarde sinon. */
  open(request: { folder: string; resume?: string }): Promise<AttachedSession>;
  /** L'écran quitte une session sans message : elle se ferme si aucune autre fenêtre ne la montre. */
  leaveBlank(id: string): Promise<boolean>;
  rename(id: string, name: string): Promise<void>;
  /** Sauvegarde et ferme. Refuse pendant un tour. */
  close(id: string): Promise<void>;
  file(id: string, action: "archive" | "restore" | "delete"): Promise<void>;
  bots: BotDesk;
  /** Ce que le service a à dire à cet écran, hors du fil d'une session. */
  listen(listener: ((line: string) => void) | undefined): void;
}
