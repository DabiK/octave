import type { SessionCollection } from "../../session-id.ts";
import { SessionPanel } from "../components/layout/SessionPanel.tsx";
import { agentRows } from "../store/sessions.ts";
import { Agents } from "./session/Agents.tsx";
import { useState } from "preact/hooks";
import { LogoBerth, Passage } from "../particles/Particles.tsx";
import { folderName } from "../lib/format.ts";
import { useLineage } from "../hooks/index.ts";
import { Command } from "../components/servers/Command.tsx";
import type { Journal, Launcher } from "../protocol/launcher.ts";
import type { AppState } from "../store/state.ts";
import { Thread } from "./session/Thread.tsx";

/** Session passée, lue dans son journal sans lancer de moteur. « Reprendre » la relance comme `--resume`. */
export function Past({ name, collection, journal, state, launcher, agentId, agentsOpen, terminal, onAgents, onCloseAgents, onClose }: {
  /** Le service sait ouvrir un terminal ici. */ terminal: boolean;
  name?: string; collection: SessionCollection; journal: Journal; state: AppState; launcher: Launcher; agentId?: string; agentsOpen: boolean;
  onAgents(id?: string): void; onCloseAgents(): void; onClose(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Session reprise : le fil des sessions qu'elle continue, au-dessus du sien.
  const lineage = useLineage(launcher, journal.session.resumedFrom, journal.session.id);
  const resume = async () => {
    setBusy(true); setError(undefined);
    try { await launcher.open(journal.session.folder, { resume: journal.session.id }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not resume session."); }
    finally { setBusy(false); }
  };
  return (
    <div class="session-workspace">
      <div class="session-chat">
        <LogoBerth role="back" id={journal.session.id} />
        <Passage id={journal.session.id} />
        <header class="topbar">
          {/* Une reprise fermée avant tout message ne continue rien : elle garde le titre de sa ligne. */}
          <h1 class="title ellipsis">{name ?? (journal.session.title ? lineage.title ?? journal.session.title : undefined) ?? (state.title || "Session without messages")}</h1>
          <div class="grow" />
          <span class="sub">{folderName(journal.session.folder)}</span>
          {!agentsOpen && <button class="btn" onClick={() => onAgents()}>Agents · {agentRows(state).length}</button>}
        </header>
        <div class="view">
          <Thread state={state} live={false} waiting="No messages in this log" onOpenAgent={onAgents} history={lineage.history} historyNote={lineage.note} />
          {journal.moved && <div class="access neutral moved-note">
            <span class="grow-wide"><b>Moved to {journal.moved.host || "Local"} on {journal.moved.at.slice(0, 10)}.</b> This copy is read-only.</span>
            {!launcher.host && journal.moved.host && <Command command={journal.moved.command} onOpen={terminal ? () => launcher.servers({ action: "terminal", session: journal.session.id }) : undefined} />}
          </div>}
          <div class="access neutral">
            <span class="grow-wide">Past session loaded from the log. Messages are excerpts and Python output is unavailable.{journal.truncated ? " Only the end of a long log is loaded." : ""}</span>
            {error && <span class="bad-text" role="alert">{error}</span>}
            <button class="btn" onClick={onClose}>Close</button>
            {journal.moved ? null : journal.resumable !== true ? <span class="sub">{journal.resumable === false ? "No saved session to resume." : "Resume availability unknown."}</span>
              : collection === "sessions" ? <button class="btn" disabled={busy} onClick={() => void resume()}>{busy ? "Resuming…" : "Resume this session"}</button>
              : <span class="sub">Restore this session before resuming it.</span>}
          </div>
        </div>
      </div>
      {agentsOpen && <SessionPanel agentsOnly view="agents" cells={0} agents={agentRows(state).length} onView={() => onAgents()} onClose={onCloseAgents}>
        <Agents state={state} live={false} agentId={agentId} onSelect={onAgents} />
      </SessionPanel>}
    </div>
  );
}
