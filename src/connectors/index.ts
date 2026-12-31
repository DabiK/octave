import type { Connector } from "./contract.ts";
import { slack } from "./slack.ts";
import { discord } from "./discord.ts";
import { whatsapp } from "./whatsapp.ts";
import { telegram } from "./telegram.ts";

/** Les messageries qu'Octave connaît. Une nouvelle s'ajoute ici, et nulle part ailleurs. */
export const CONNECTORS: readonly Connector[] = [telegram, slack, discord, whatsapp];

export type * from "./contract.ts";
export { ConnectorError, unreached } from "./contract.ts";
export { trackedFetch } from "./request.ts";
