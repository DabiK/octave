import type { BotPanel } from "../../app/route.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { Bot } from "../../protocol/bots.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { BotsStore } from "../../store/bots.ts";
import type { Store } from "../../store/store.ts";

/** Ce que reçoit chaque vue du panneau. */
export interface Desk {
  bots: BotsStore; bot: Bot; panel: BotPanel; now: number;
  /** Fuseau du bot : ses heures se lisent chez lui. */
  zone: string;
  launcher: Launcher;
  /** Moteur de la page, pour la liste des modèles seulement. */
  store: Store; client: EngineClient;
  go(panel: BotPanel, replace?: boolean): void;
  /** Montre une session lancée par le bot, vivante ou passée. */
  openSession(id: string): Promise<void>;
  /** Revient à la conversation. */
  talk(): void;
}
