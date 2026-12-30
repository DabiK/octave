import { useState } from "preact/hooks";
import { CopyButton } from "../content/CopyButton.tsx";
import { Terminal } from "../content/icons.tsx";

/** Une commande à lancer : la copier, ou l'ouvrir dans le terminal de cet ordinateur. Rien ne part sans un geste de la personne. */
export function Command({ command, where, onOpen }: { command: string; /** Où elle s'exécute. */ where?: string; /** Absent quand le service ne sait pas ouvrir de terminal. */ onOpen?(): Promise<unknown> }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true); setError(undefined);
    try { await onOpen!(); } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not open a terminal."); }
    finally { setBusy(false); }
  };
  return <div class="command">
    {where && <div class="command-where">{where}</div>}
    <div class="command-line"><code>{command}</code><CopyButton text={command} label="Copy command" /></div>
    {onOpen && <button class="btn command-open" type="button" disabled={busy} onClick={() => void open()}><Terminal />Open in Terminal</button>}
    {error && <p class="sub bad-text" role="alert">{error}</p>}
  </div>;
}
