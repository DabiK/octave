import { useMemo, useState } from "preact/hooks";
import { folderName } from "../format.ts";
import type { Journal, Launcher } from "../protocol/launcher.ts";
import { replayJournal } from "../store/journal.ts";
import { Thread } from "./Thread.tsx";

/** Session passée, lue dans son journal sans lancer de moteur. « Reprendre » la relance comme `--resume`. */
export function Past({ journal, launcher, agentId, onClose }: { journal: Journal; launcher: Launcher; agentId: string; onClose(): void }) {
  const state = useMemo(() => replayJournal(journal.session.id, journal.session.model, journal.events), [journal]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const resume = async () => {
    setBusy(true); setError(undefined);
    try { await launcher.open(journal.session.folder, { resume: journal.session.id }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Reprise impossible."); setBusy(false); }
  };
  return (
    <>
      <header class="topbar">
        <h1 class="title ellipsis">{journal.session.title ?? (state.title || "Session sans message")}</h1>
        <div class="grow" />
        <span class="sub">{folderName(journal.session.folder)}</span>
      </header>
      <div class="view">
        <Thread state={state} live={false} waiting="Aucun message dans ce journal" agentId={agentId} onAnswer={async () => ({ ok: false, reason: "Session passée." })} onOpenCells={() => {}} />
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
