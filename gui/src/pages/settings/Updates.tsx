import { useEffect, useState } from "preact/hooks";
import { useStore } from "../../hooks/index.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import { shortCommit as short } from "../../store/updates.ts";
import type { UpdatesStore } from "../../store/updates.ts";

export function Updates({ updates, launcher }: { updates: UpdatesStore; launcher?: Launcher }) {
  useStore(updates);
  const { supported, version, update, available, busy } = updates.state;
  const [error, setError] = useState("");
  const ask = async (request: Promise<string>) => { setError(""); setError(await request); };
  useEffect(() => { void ask(updates.read()); }, [updates]);
  const installed = version?.installed ?? version?.head;
  const status = !update ? "" : available ? `Update available · ${short(update.target)}`
    : version?.installed ? "Octave is up to date." : version?.release ? "This is the latest version. Its setup did not finish. Install it again to complete it." : "The checkout matches main. Install it to record this version.";
  return (
    <section aria-labelledby="updates-title">
      <h2 class="settings-heading" id="updates-title">Updates</h2>
      {!supported ? <p class="sub pad-top">Open the Octave desktop app to view the installed version and update, or run <code>octave update</code> in a terminal.</p> : <>
        <div class="provider row-like">
          <div class="provider-head">
            <div class="provider-name grow-wide">Installed version</div>
            {version && <span class="mono">Octave {version.version}{installed && ` · ${short(installed)}`}</span>}
          </div>
          {version && !version.installed && !version.release && <p class="sub">No successful setup recorded. Showing the local checkout.</p>}
          {version?.installed && version.head && !version.release && version.installed !== version.head &&
            <p class="sub">The checkout is at {short(version.head)}. The installed version shows the last successful setup.</p>}
          {version?.release && version.head && version.installed !== version.head &&
            <p class="sub">Version {short(version.head)} is in place, but its setup did not finish. Run <code>octave update</code> in a terminal to see what is missing.</p>}
          {version?.dirty && <p class="sub">Local changes detected. Commit or stash tracked changes in the Octave repository before updating.</p>}
        </div>
        <div class="provider row-like">
          <div class="provider-head">
            <div class="grow-wide"><div class="provider-name">GitHub · DabiK/octave</div><div class="sub">{version?.release ? "Published versions" : "Updates from the main branch"}. Checked every hour.</div></div>
            <button class={`btn ${available ? "" : "primary"}`} disabled={!!busy} onClick={() => ask(updates.check())}>Check for updates</button>
          </div>
          <div role="status" class="sub">{busy || status}</div>
          {update && <div class="provider-head">
            <span class="sub grow-wide">Octave will save and close idle sessions, install this version and reopen.</span>
            <button class={`btn ${available ? "primary" : ""}`} disabled={!!busy} onClick={() => ask(updates.install(launcher))}>
              {available ? "Update and restart" : version?.installed ? "Reinstall and restart" : "Install and restart"}
            </button>
          </div>}
        </div>
        {error && <p class="sub bad-text pad-top" role="alert">{error}</p>}
      </>}
    </section>
  );
}
