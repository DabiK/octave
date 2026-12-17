import { useState } from "preact/hooks";
import { folderName } from "../lib/format.ts";
import { useLineage } from "../hooks/index.ts";
import type { Journal, Launcher } from "../protocol/launcher.ts";
import type { AppState } from "../store/state.ts";
import { Thread } from "./session/Thread.tsx";

/** Session passée, lue dans son journal sans lancer de moteur. « Reprendre » la relance comme `--resume`. */
export function Past({ journal, state, launcher, agentId, onClose }: { journal: Journal; state: AppState; launcher: Launcher; agentId: string; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Session reprise : le fil des sessions qu'elle continue, au-dessus du sien.
  const lineage = useLineage(launcher, journal.session.resumedFrom, journal.session.id);
  const resume = async () => {
    setBusy(true); setError(undefined);
    try { await launcher.open(journal.session.folder, { resume: journal.session.id }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Reprise impossible."); setBusy(false); }
  };
  return (
    <>
      <header class="topbar">
        {/* Une reprise fermée avant tout message ne continue rien : elle garde le titre de sa ligne. */}
        <h1 class="title ellipsis">{(journal.session.title ? lineage.title ?? journal.session.title : undefined) ?? (state.title || "Session sans message")}</h1>
        <div class="grow" />
        <span class="sub">{folderName(journal.session.folder)}</span>
      </header>
      <div class="view">
        <Thread state={state} live={false} waiting="Aucun message dans ce journal" agentId={agentId} onOpenCells={() => {}} history={lineage.history} historyNote={lineage.note} />
        <div class="access neutral">
          <span class="grow-wide">Session passée, lue dans son journal : messages en extraits, sans sortie Python.{journal.truncated ? " Seule la fin d’un long journal est relue." : ""}</span>
          {error && <span class="bad-text" role="alert">{error}</span>}
          <button class="btn" onClick={onClose}>Fermer</button>
          <button class="btn" disabled={busy} onClick={() => void resume()}>{busy ? "Reprise…" : "Reprendre cette session"}</button>
        </div>
      </div>
    </>
  );
}
