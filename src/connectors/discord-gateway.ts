// Point d’entrée privé, uniquement pour la durée de l’écoute. Aucune erreur brute du SDK ne franchit le port.
import { parentPort, workerData } from "node:worker_threads";
import { ConnectorError } from "./contract.ts";
import { gateway } from "./discord.ts";

if (parentPort) {
  const port = parentPort;
  const { account, token, mentions } = workerData;
  void gateway({ account, credentials: { token }, mentions, fetch, signal: new AbortController().signal,
    online: () => port.postMessage({ type: "online" }), receive: arrivals => port.postMessage({ type: "receive", arrivals }),
  }).catch(error => port.postMessage({ type: "failure", credentials: error instanceof ConnectorError && error.kind === "credentials" }));
}
