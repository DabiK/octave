import type { ConnectionStatus } from "../../protocol/client.ts";
import { useNow } from "../../hooks/index.ts";
import { Warning } from "../content/icons.tsx";

/** Bandeau d'état de la connexion. Rien quand tout va bien. */
export function Banner({ connection, everLive, onRetry }: { connection: ConnectionStatus; everLive: boolean; onRetry(): void }) {
  const now = useNow(connection.phase === "offline");
  if (connection.phase === "live" || connection.phase === "replaying") return null;
  if (connection.phase === "connecting" && connection.attempt === 0) return null;
  let text: string, retry = true;
  if (connection.phase === "connecting") text = `Reconnexion au moteur en cours (essai ${connection.attempt})…`, retry = false;
  else if (connection.phase === "offline") {
    const seconds = Math.max(0, Math.ceil((connection.retryAt - now) / 1000));
    text = everLive
      ? `Connexion au moteur perdue. Nouvel essai dans ${seconds} s (essai ${connection.attempt}). Le moteur continue de travailler : le fil reprendra là où il s’est arrêté.`
      : `Moteur injoignable. Nouvel essai dans ${seconds} s (essai ${connection.attempt}). Vérifie que npm run gui tourne toujours.`;
  } else if (retry = false, connection.kind === "closing") text = `Le moteur s’est arrêté : ${connection.reason} Relance npm run gui pour reprendre la session.`;
  else text = connection.reason;
  return (
    <div class="banner" role="status">
      <span class="warn-icon"><Warning /></span>
      <span class="grow-wide">{text}</span>
      {retry && <button class="btn" onClick={onRetry}>Réessayer maintenant</button>}
    </div>
  );
}
