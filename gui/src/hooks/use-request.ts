import { useState } from "preact/hooks";
import type { EngineClient } from "../protocol/client.ts";
import type { ControlRequest } from "../protocol/frames.ts";

/** Envoie une commande de réglage et garde le refus du moteur pour l'afficher. */
export function useRequest(client: EngineClient): { busy: boolean; error: string | undefined; run(command: ControlRequest): Promise<boolean>; /** Oublie le dernier refus affiché. */ clear(): void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return {
    busy, error,
    clear: () => setError(undefined),
    async run(command) {
      setBusy(true);
      setError(undefined);
      const outcome = await client.request(command);
      setBusy(false);
      if (!outcome.ok) setError(outcome.reason);
      return outcome.ok;
    },
  };
}
