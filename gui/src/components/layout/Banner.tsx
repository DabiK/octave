import type { ConnectionStatus } from "../../protocol/client.ts";
import { useNow } from "../../hooks/index.ts";
import { Warning } from "../content/icons.tsx";

/** Bandeau d'état de la connexion. Rien quand tout va bien. */
export function Banner({ connection, everLive, onRetry }: { connection: ConnectionStatus; everLive: boolean; onRetry(): void }) {
  const now = useNow(connection.phase === "offline");
  if (connection.phase === "live" || connection.phase === "replaying") return null;
  if (connection.phase === "connecting" && connection.attempt === 0) return null;
  let text: string, retry = true;
  if (connection.phase === "connecting") text = `Reconnecting to engine (attempt ${connection.attempt})…`, retry = false;
  else if (connection.phase === "offline") {
    const seconds = Math.max(0, Math.ceil((connection.retryAt - now) / 1000));
    text = everLive
      ? `Lost connection to the engine. Retrying in ${seconds} s (attempt ${connection.attempt}). The engine is still running. The thread will pick up where it left off.`
      : `Engine unreachable. Retrying in ${seconds} s (attempt ${connection.attempt}). Check that npm run gui is still running.`;
  } else if (retry = false, connection.kind === "closing") text = `The engine stopped: ${connection.reason} Run npm run gui again to resume the session.`;
  else text = connection.reason;
  return (
    <div class="banner" role="status">
      <span class="warn-icon"><Warning /></span>
      <span class="grow-wide">{text}</span>
      {retry && <button class="btn" onClick={onRetry}>Retry now</button>}
    </div>
  );
}
