import { useEffect, useRef, useState } from "preact/hooks";
import { Refusal } from "../../components/bots/parts.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import type { Plugin } from "../../protocol/bots.ts";
import type { PluginDesk } from "../Plugins.tsx";

type Props = { desk: PluginDesk; plugin: Plugin; refresh(): void };
const accountApps = <a href="https://id.atlassian.com/manage-profile/apps" target="_blank" rel="noopener noreferrer">Atlassian connected apps ↗</a>;

export function PluginJira({ desk: { bots }, plugin, refresh }: Props) {
  const [approved, setApproved] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [attempt, setAttempt] = useState<string>();
  const [launch, setLaunch] = useState<string>();
  const [error, setError] = useState<string>();
  const act = useBotAct(bots, "profile/jira");
  const base = { bot: "profile", action: "plugin-jira", revision: plugin.revision! } as const;
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => {
    if (!attempt) return;
    let timer: number | undefined, ended = false;
    const poll = async () => {
      try {
        const reply = await bots.call({ ...base, operation: "poll", attempt });
        if (ended) return;
        if (reply.done) { ended = true; setAttempt(undefined); setLaunch(undefined); setApproved(false); refresh(); return; }
        setLaunch(reply.launch);
        timer = window.setTimeout(poll, 1000);
      } catch (cause) {
        if (ended) return;
        setError(cause instanceof Error ? cause.message : "Sign-in failed. Check Atlassian access and try again.");
        setAttempt(undefined); setLaunch(undefined); refresh();
      }
    };
    void poll();
    return () => {
      clearTimeout(timer);
      if (!ended) void bots.call({ ...base, operation: "cancel", attempt }).catch(() => {});
      ended = true;
    };
  }, [attempt, bots, plugin.revision]);
  const start = async () => {
    setError(undefined);
    const reply = await act.run("connect", { ...base, operation: "connect", confirmed: true });
    if (!reply?.attempt) return;
    if (!live.current) { await bots.call({ ...base, operation: "cancel", attempt: reply.attempt }).catch(() => {}); return; }
    setAttempt(reply.attempt);
  };
  return <div class="jira-setup">
    {plugin.account ? <>
      <p role="status">Connected as <strong><bdi>{plugin.account}</bdi></strong></p>
      <p class="sub">{plugin.enabled ? "Only sessions you allow below can read issues. Results may be sent to the model." : "Turn on Jira Cloud, then allow a session. Turning it off keeps this connection."}</p>
      {confirm ? <>
        <p>Remove access for all sessions, delete the local connection and request token revocation? You can also revoke access in {accountApps}.</p>
        <div class="plugin-actions">
          <button class="btn" disabled={!!act.busy} onClick={async () => {
            await act.run("disconnect", { ...base, operation: "disconnect", confirmed: true }); setConfirm(false); refresh();
          }}>Confirm disconnect</button>
          <button class="btn" disabled={!!act.busy} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      </> : <button class="link" onClick={() => setConfirm(true)}>Disconnect</button>}
    </> : attempt ? <>
      <p role="status">{launch ? "Select one Jira Cloud site in your browser, then return here." : "Waiting for Atlassian…"} Keep this page open. Sign-in expires after three minutes.</p>
      <div class="plugin-actions">
        {launch && /^http:\/\/127\.0\.0\.1:\d+\/start\/[\w-]{43}$/.test(launch) &&
          <a href={launch} class="btn primary" target="_blank" rel="noopener noreferrer">Open Atlassian ↗</a>}
        <button class="btn" onClick={() => { setAttempt(undefined); setLaunch(undefined); setApproved(false); setError("Sign-in canceled."); }}>Cancel</button>
      </div>
    </> : <>
      <p>Use this computer’s browser. Select one site and approve identity, Jira read and search, and offline access. No developer app or API key.</p>
      <p class="sub">Requires macOS Keychain or Linux Secret Service. Not available on Windows. Your organization must allow Atlassian MCP and local browser callbacks.</p>
      <label class="jira-consent"><input type="checkbox" checked={approved} disabled={!!act.busy} onChange={e => setApproved(e.currentTarget.checked)} />
        <span>I approve contacting Atlassian to verify my account and site and test search with at most one open issue. No session gets access yet.</span></label>
      <div class="plugin-actions">
        <button class="btn primary" disabled={!approved || !!act.busy} onClick={start}>{act.busy ? "Connecting…" : "Connect"}</button>
        <button class="link" disabled={!!act.busy} onClick={() => void act.run("remove", { action: "plugin-install", bot: "profile", plugin: "jira", remove: true })}>Remove</button>
      </div>
      {plugin.blocked && plugin.blocked !== "Connect one Atlassian site first." && <p role="alert">{plugin.blocked} {accountApps}</p>}
    </>}
    {error && <p role="alert" class="bad-text">{error} If you already granted access, review {accountApps}.</p>}
    <Refusal act={act} />
  </div>;
}
