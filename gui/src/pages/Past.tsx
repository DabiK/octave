import type { SessionCollection } from "../../session-id.ts";
import { SessionPanel } from "../components/layout/SessionPanel.tsx";
import { agentRows } from "../store/sessions.ts";
import { Agents } from "./session/Agents.tsx";
import { useRef, useState } from "preact/hooks";
import { LogoBerth, Passage } from "../particles/Particles.tsx";
import { folderName } from "../lib/format.ts";
import { parseSlash } from "../lib/commands.ts";
import { Send } from "../components/content/icons.tsx";
import { finishDraft, markDraft, useDraft, useLineage } from "../hooks/index.ts";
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
  const local = !launcher.host && !journal.moved && collection === "sessions" && journal.resumable;
  const draft = useDraft(journal.session.id, undefined, launcher.host, { journal: true });
  const lock = useRef(false);
  const resume = async (send = false) => {
    const text = draft.value.trim(), generation = journal.continuation;
    if (lock.current || send && (!local || !generation || !text)) return;
    if (send && parseSlash(text)) { setError("Resume this session before using commands."); return; }
    lock.current = true;
    setBusy(true); setError(undefined);
    try {
      if (local && draft.value) markDraft(journal.session.id);
      await launcher.open(journal.session.folder, { resume: journal.session.id,
        ...(local ? { continuation: send && generation ? { generation, text } : "review" as const } : {}),
        onOpened(id) { if (local) finishDraft(journal.session.id, draft.value, send ? undefined : id); } });
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not resume session."); }
    finally { lock.current = false; setBusy(false); }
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
          {local && <section class="composer-wrap" aria-label="Composer">
            {!journal.continuation && <div class="notice warn-text" role="status">The last turn or save could not be verified. Resume explicitly and check the thread before sending.</div>}
            <div class="composer">
              <label class="sr-only" for="past-message">Continue session</label>
              <textarea id="past-message" rows={2} placeholder={journal.continuation ? "Write a message to continue this session" : "Write a draft"}
                value={draft.value} readOnly={busy} onInput={event => draft.set(event.currentTarget.value)} onKeyDown={event => {
                  if (event.key !== "Enter" || event.shiftKey || event.isComposing || !journal.continuation) return;
                  event.preventDefault(); void resume(true);
                }} />
              <div class="composer-bar"><span class="meta">{busy ? "Resuming…" : journal.continuation ? "Sending resumes this session" : "Draft only"}</span>
                <div class="grow" />
                <button class="round primary" aria-label="Send" title="Send" disabled={busy || !journal.continuation || !draft.value.trim()} onClick={() => void resume(true)}><Send /></button>
              </div>
            </div>
          </section>}
        </div>
      </div>
      {agentsOpen && <SessionPanel agentsOnly view="agents" cells={0} agents={agentRows(state).length} onView={() => onAgents()} onClose={onCloseAgents}>
        <Agents state={state} live={false} agentId={agentId} onSelect={onAgents} />
      </SessionPanel>}
    </div>
  );
}
