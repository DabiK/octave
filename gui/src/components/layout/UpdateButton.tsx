import { useState } from "preact/hooks";
import { useStore } from "../../hooks/index.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import { shortCommit } from "../../store/updates.ts";
import type { UpdatesStore } from "../../store/updates.ts";
import { Close, Download, Warning } from "../content/icons.tsx";

/** Nouvelle version d'Octave, en bas à droite de la barre latérale, repliée ou non. Absente tant qu'il n'y en a pas. */
export function UpdateButton({ updates, launcher }: { updates: UpdatesStore; launcher?: Launcher }) {
  useStore(updates);
  const { available, update } = updates.state;
  // L'avertissement ne vaut que pour la version qu'on a voulu installer.
  const [asking, setAsking] = useState(false), [failure, setFailure] = useState<{ target: string; reason: string }>();
  if (!available || !update) return null;
  const install = async () => {
    setFailure(undefined);
    setAsking(true);
    const reason = await updates.install(launcher), target = updates.state.update?.target;
    setFailure(reason && target ? { target, reason } : undefined);
    setAsking(false);
  };
  return <div onKeyDown={event => { if (event.key === "Escape") setFailure(undefined); }}>
    {failure?.target === update.target && <div class="update-note" role="alert" aria-label="Octave update">
      <Warning /><span>{failure.reason}</span>
      <button type="button" class="icon-btn" aria-label="Dismiss" title="Dismiss" onClick={() => setFailure(undefined)}><Close /></button>
    </div>}
    <button type="button" class="icon-btn update-button" aria-label="Update Octave" aria-busy={asking} title={`Update available · ${shortCommit(update.target)}`}
      onClick={() => { if (!asking) void install(); }}><Download /></button>
  </div>;
}
