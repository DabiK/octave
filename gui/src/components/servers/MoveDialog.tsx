import type { ComponentChildren } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { navigate } from "../../app/history.ts";
import type { MoveTarget, ServersControl } from "../../hooks/use-servers.ts";
import { byteSize, plural } from "../../lib/format.ts";
import type { MovePlan, MoveView } from "../../protocol/servers.ts";
import { Cloud } from "../content/icons.tsx";
import { Command } from "./Command.tsx";

/** Fenêtre d'un déplacement : choisir le serveur, lire ce qui part, suivre l'envoi, puis continuer là-bas. */
export function MoveDialog({ servers, onContinue, onReopen, onTerminal, onDone }: {
  onContinue(move: Extract<MoveView, { phase: "done" }>): Promise<void>;
  servers: ServersControl; /** Rouvre ici une session que le déplacement avait fermée. */ onReopen(session: string, host?: string, folder?: string): Promise<void>;
  onTerminal(session: string): Promise<unknown>; /** La personne a lu le résultat. `moved` : la session est là-bas. */ onDone(move: MoveView): void;
}) {
  const { target, move, hidden } = servers;
  if (move && hidden) return <button class="btn move-capsule" onClick={() => servers.hide(false)}><Cloud />{progressText(move)}</button>;
  // Un déplacement en cours passe avant un nouveau choix : il n'y en a qu'un à la fois.
  if (move) return <Moving key={move.id} move={move} servers={servers} onContinue={onContinue} onReopen={onReopen} onTerminal={onTerminal} onDone={onDone} />;
  return target ? <Choice key={target.session} target={target} servers={servers} /> : null;
}

const progressText = (move: MoveView) => move.phase !== "working" ? `Moving to ${move.host || "Local"}`
  : `${move.step}${move.sent === undefined ? "" : ` ${move.total ? `${byteSize(move.sent)} of ${byteSize(move.total)}` : byteSize(move.sent)}`}`;

function Modal({ title, children, actions, onEscape }: { title: string; children: ComponentChildren; actions: ComponentChildren; /** Absent : Échap ne ferme rien. */ onEscape?(): void }) {
  const dialog = useRef<HTMLDialogElement>(null), heading = useId();
  useLayoutEffect(() => {
    const element = dialog.current!, from = document.activeElement;
    element.showModal();
    return () => { element.close(); if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} class="move-dialog" aria-labelledby={heading} onCancel={event => { event.preventDefault(); onEscape?.(); }}>
    <h2 id={heading}>{title}</h2>
    <div class="move-body">{children}</div>
    <div class="move-actions">{actions}</div>
  </dialog>;
}

function Choice({ target, servers }: { target: MoveTarget; servers: ServersControl }) {
  const known = servers.state?.servers.filter(server => server.ready && !server.root && server.host !== target.source && (!target.source || server.enabled)) ?? [];
  const [host, setHost] = useState(target.host ?? known[0]?.host);
  const manual = host && !known.find(item => item.host === host)?.enabled;
  const [enable, setEnable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = () => servers.choose(undefined);
  const start = async () => {
    setBusy(true); setError(undefined);
    try { await servers.start(target, host!, !!manual && enable); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start the move."); setBusy(false); }
  };
  const setUp = () => { cancel(); navigate({ page: "settings", section: "servers" }); };
  const local = host === "" && !!target.source;
  return <Modal title={local ? "Bring back to Local" : host && known.length < 2 ? `Continue on ${host}` : "Continue on a server"} onEscape={cancel} actions={<>
    <button class="btn" onClick={cancel}>Cancel</button>
    {host || local ? <button class="btn primary" disabled={busy} onClick={() => void start()}>{target.open ? "Close and review" : "Review"}</button>
      : <button class="btn primary" onClick={setUp}>Set up a server</button>}
  </>}>
    {target.title && <p class="move-session">{target.title}</p>}
    {local && <p>Octave saves and closes this session on <b>{target.source}</b>. Background commands stop. Review the transfer, then check any changes before applying them locally.</p>}
    {host === undefined && <p>No server is ready yet. Octave can guide you through setting one up.</p>}
    {host && known.length > 1 && <fieldset class="move-hosts"><legend>Server</legend>
      {known.map(server => <label key={server.host}><input type="radio" name="serveur" checked={server.host === host} onChange={() => { setEnable(false); setHost(server.host); }} />{server.host}</label>)}
    </fieldset>}
    {manual && <>
      <label class="move-notice"><input type="checkbox" checked={enable} onChange={event => setEnable(event.currentTarget.checked)} /> Open the chat here after moving. Enable automatic SSH connections to {host} so Octave can show its sessions and start its service.</label>
      {!enable && <p class="sub">Manual only: after moving, continue in a terminal or enable this server in Settings.</p>}
    </>}
    {target.source && host && <p>From {target.source} via this computer. Neither server receives SSH keys.</p>}
    {host && <p>{target.open ? "Octave saves this session and closes it here. Its servers and background commands stop." : "If this session is open, Octave saves it and closes it here first."} You then see what goes to the server, and nothing is sent until you accept.</p>}
    {error && <p class="bad-text" role="alert">{error}</p>}
  </Modal>;
}

function Moving({ move, servers, onContinue, onReopen, onTerminal, onDone }: { move: MoveView } & Parameters<typeof MoveDialog>[0]) {
  const [include, setInclude] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { setBusy(false); setError(undefined); }, [move.phase]);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true); setError(undefined);
    try { await action(); } catch (cause) { setError(cause instanceof Error ? cause.message : "Octave did not answer."); }
    finally { setBusy(false); }
  };
  const [destination, setDestination] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const local = !move.host, name = move.host || "Local";
  const connected = local || servers.state?.servers.some(item => item.enabled && item.host === move.host);
  const opened = useRef(false);
  const proceed = () => void act(async () => {
    if (move.phase !== "done") return;
    await onContinue(move);
    await servers.dismiss();
  });
  useEffect(() => {
    if (!servers.initiated || move.phase !== "done" || !connected || opened.current || move.notes.length) return;
    opened.current = true;
    proceed();
  }, [move.phase, connected]);
  const done = () => { void servers.dismiss(); onDone(move); };
  const failure = error && <p class="bad-text" role="alert">{error}</p>;
  if (move.phase === "working") {
    const percent = move.sent !== undefined && move.total ? Math.min(100, Math.floor(100 * move.sent / move.total)) : undefined;
    return <Modal title={`Moving to ${name}`} onEscape={() => servers.hide(true)} actions={<>
      <button class="btn" disabled={busy} onClick={() => void act(servers.cancel)}>{busy ? "Cancelling…" : "Cancel move"}</button>
      <button class="btn" onClick={() => servers.hide(true)}>Hide</button></>}>
      <p role="status">{move.step}</p>
      <progress class="move-progress" aria-label="Sent" max={100} value={percent} />
      <p class="sub move-count">{move.sent === undefined ? "" : move.total ? `${byteSize(move.sent)} of ${byteSize(move.total)}` : byteSize(move.sent)}</p>
      {failure}
    </Modal>;
  }
  // Un dossier déjà ajouté n'est plus parmi les fichiers laissés ici.
  const chosen = move.phase === "review" ? move.plan.left.map(item => item.path).filter(path => include.has(path)) : [];
  // Le second clic d'un double-clic accepterait un plan que la personne n'a pas encore lu.
  const back = move.phase === "review" ? move.plan.returnTo : undefined;
  const cancel = () => { if (!busy) void act(servers.cancel); };
  if (move.phase === "review" && back?.folder) {
    const conflict = back.conflicts.length > 0;
    return <Modal title={conflict ? "Resolve conflicts" : "Review local changes"} onEscape={cancel} actions={<>
      <button class="btn" disabled={busy} onClick={cancel}>Cancel</button>
      {back.worktree && <button class="btn" disabled={busy} onClick={() => void act(() => servers.confirm([], { worktree: true }))}>Use separate worktree</button>}
      <button class={`btn ${conflict ? "danger" : "primary"}`} disabled={busy || conflict && !overwrite}
        onClick={event => { if (event.detail < 2) void act(() => servers.confirm([], { overwriteConflicts: conflict && overwrite })); }}>
        {conflict ? "Overwrite conflicts" : "Bring back to Local"}</button>
    </>}>
      <p>From <b>{move.source}</b> to <code>{back.folder}</code>. Applying the changes below leaves local Git history and staging untouched.</p>
      <p>Remote commits and staging stay on <b>{move.source}</b>. The project copy on the server is kept. Only file contents and the session come back.</p>
      {move.plan.notices.map(notice => <p key={notice} class="move-notice">{notice}</p>)}
      <h3>{plural(back.changes.length, "file change")}</h3>
      {back.changes.length > 0 && <ul class="move-paths">{(back.details ?? back.changes.map(path => ({ path, kind: "change" }))).map(({ path, kind }) => <li key={path}><b>{kind}</b> · <code>{path}</code>{back.conflicts.includes(path) && <b class="bad-text"> · Conflict</b>}</li>)}</ul>}
      {back.worktree && <p>Open the server’s files in a separate worktree at <code>{back.worktree}</code> based on your departure commit. Local edits stay in the original folder, which will not change.</p>}
      {conflict && <label class="move-notice"><input type="checkbox" checked={overwrite} onChange={event => setOverwrite(event.currentTarget.checked)} /> Replace my local edits in {plural(back.conflicts.length, "conflicting file")}, including deletions. This cannot be undone.</label>}
      {move.problem && <p class="bad-text" role="alert">{move.problem}</p>}{failure}
    </Modal>;
  }
  if (move.phase === "review") return <Modal title={`Continue on ${name}`} onEscape={cancel} actions={<>
    <button class="btn" disabled={busy} onClick={() => void act(servers.cancel)}>Keep it here</button>
    <button class="btn primary" disabled={busy || !!back && !destination.trim()} onClick={event => { if (event.detail < 2) void act(() => servers.confirm(chosen, back ? { to: destination.trim() } : undefined)); }}>{chosen.length ? `Move with ${plural(chosen.length, "extra item")}` : "Move session"}</button></>}>
    {move.source && <p>From <b>{move.source}</b> → <b>{name}</b></p>}
    {back && <label>New local folder<input class="field" placeholder="/absolute/path/to/new-folder" value={destination} onInput={event => setDestination(event.currentTarget.value)} /></label>}
    <p class="sub">History, Python variables and Git history may contain sensitive data. Only move sessions between machines you trust.</p>
    <Plan source={move.source} plan={move.plan} include={include} onInclude={(path, on) => setInclude(current => { const next = new Set(current); if (on) next.add(path); else next.delete(path); return next; })} />
    {move.problem && <p class="bad-text" role="alert">{move.problem}</p>}
    {failure}
  </Modal>;
  if (move.phase === "done" && connected) return <Modal title={`Now on ${name}`} onEscape={busy ? undefined : done} actions={<>
    <button class="btn" disabled={busy} onClick={done}>Close</button>
    {move.notes.map(note => <p key={note} class="sub">{note}</p>)}
    <button class="btn primary" disabled={busy} onClick={proceed}>{busy ? "Opening…" : "Open session"}</button>
  </>}>
    <p>Saved in <code>{move.folder}</code>. The original is read-only.</p>
    {error && <p>The transfer is complete. Opening the chat failed. Retry here or check the destination before continuing.</p>}
    {failure}
  </Modal>;
  if (move.phase === "done") return <Modal title={`Now on ${move.host}`} onEscape={done} actions={<button class="btn primary" onClick={done}>Done</button>}>
    <p>The session and its project are in <code>{move.folder}</code>. Continue there with this command:</p>
    <Command command={move.command} onOpen={servers.state?.terminal ? () => onTerminal(move.session) : undefined} />
    <p class="sub">This copy is read-only. You can also enable the server in Settings and open the session from the sidebar.</p>
    {move.notes.map(note => <p key={note} class="sub">{note}</p>)}
  </Modal>;
  const unsure = move.phase === "failed" && move.unsure;
  return <Modal title={move.phase === "cancelled" ? "Move cancelled" : unsure ? "Check the server" : "The session was not moved"} onEscape={done} actions={<>
    <button class="btn" onClick={done}>Close</button>
    {move.closed && !unsure && <button class="btn primary" disabled={busy} onClick={() => void act(async () => { await onReopen(move.reopen?.session ?? move.session, move.source, move.reopen?.folder); await servers.dismiss(); })}>{busy ? "Reopening…" : move.source ? `Reopen on ${move.source}` : "Reopen it here"}</button>}</>}>
    <p role="status">{move.reason}</p>
    {move.closed && !unsure && <p>The session was saved and closed on {move.source || "this computer"}.</p>}
    {failure}
  </Modal>;
}

function Plan({ plan, source, include, onInclude }: { source?: string; plan: MovePlan; include: ReadonlySet<string>; onInclude(path: string, on: boolean): void }) {
  return <>
    {plan.title && <p class="move-session">{plan.title}</p>}
    <p class="sub">To <code>{plan.folder}</code> · {plan.platform}, {byteSize(plan.free)} free</p>
    {plan.notices.map(notice => <p key={notice} class="move-notice">{notice}</p>)}
    <h3>Goes there</h3>
    <dl class="move-goes">{plan.goes.map(({ name, text }) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
    <h3>Starts again there</h3>
    <ul>{plan.restarts.map(line => <li key={line}>{line}</li>)}</ul>
    <h3>{source ? `Stays on ${source}` : "Stays on this computer"}</h3>
    {plan.left.length > 0 && <fieldset class="move-left"><legend>Not sent unless you tick them</legend>
      {plan.left.map(({ path, secret }) => <label key={path}><input type="checkbox" checked={include.has(path)} onChange={event => onInclude(path, event.currentTarget.checked)} />
        <span class="mono">{path}</span>{secret && <span class="pill">may hold secrets</span>}</label>)}
    </fieldset>}
    <ul>{plan.stays.map(line => <li key={line}>{line}</li>)}</ul>
  </>;
}
