import type { KernelLaunch } from "./kernel.ts";

/** Métadonnées uniquement : jamais le contenu des fichiers, le corps ou les en-têtes HTTP. */
export type KernelAction =
  | { type: "filesystem"; operation: string; path?: string; oldPath?: string; newPath?: string; flags?: string | number }
  | { type: "http"; method: string; origin: string; pathname: string };

export type Authorize = (agent: Pick<KernelLaunch, "agentId" | "kind" | "cwd">,
  action: KernelAction) => boolean | Promise<boolean>;
