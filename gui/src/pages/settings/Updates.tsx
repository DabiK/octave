import { useEffect, useState } from "preact/hooks";

type Version = { version: string; installed?: string; head?: string; dirty: boolean };
type Update = { before: string; target: string };
type Failure = { error: string };
declare global {
  interface Window {
    octaveUpdates?: {
      version(): Promise<Version | Failure>;
      check(): Promise<Update | Failure>;
      install(): Promise<{ cancelled: true } | Failure>;
    };
  }
}

const short = (sha: string) => sha.slice(0, 10);
const unavailable = "Could not reach the desktop app. Reopen Octave and try again.";

export function Updates() {
  const app = window.octaveUpdates;
  const [version, setVersion] = useState<Version>();
  const [update, setUpdate] = useState<Update>();
  const [busy, setBusy] = useState("Reading version…");
  const [error, setError] = useState("");
  useEffect(() => {
    void app?.version().then(result => "error" in result ? setError(result.error) : setVersion(result)).catch(() => setError(unavailable)).finally(() => setBusy(""));
  }, [app]);

  async function run(action: "check" | "install") {
    if (!app || busy) return;
    setBusy(action === "check" ? "Checking GitHub…" : "Waiting for confirmation and restart…");
    setError("");
    try {
      if (action === "check") setUpdate(undefined);
      const result = await app[action]();
      if ("error" in result) setError(result.error);
      else if ("target" in result) setUpdate(result);
    } catch { setError(unavailable); }
    finally { setBusy(""); }
  }

  const installed = version?.installed ?? version?.head;
  const available = update && (update.target !== installed || update.target !== update.before);
  const status = !update ? "" : available ? `Update available · ${short(update.target)}`
    : version?.installed ? "Octave is up to date." : "The checkout matches main. Install it to record this version.";
  return (
    <section aria-labelledby="updates-title">
      <h2 class="settings-heading" id="updates-title">Updates</h2>
      {!app ? <p class="sub pad-top">Open the Octave desktop app to view the installed version and update, or run <code>octave update</code> in a terminal.</p> : <>
        <div class="provider row-like">
          <div class="provider-head">
            <div class="provider-name grow-wide">Installed version</div>
            {version && <span class="mono">Octave {version.version}{installed && ` · ${short(installed)}`}</span>}
          </div>
          {version && !version.installed && <p class="sub">No successful setup recorded. Showing the local checkout.</p>}
          {version?.installed && version.head && version.installed !== version.head &&
            <p class="sub">The checkout is at {short(version.head)}. The installed version shows the last successful setup.</p>}
          {version?.dirty && <p class="sub">Local changes detected. Commit or stash tracked changes in the Octave repository before updating.</p>}
        </div>
        <div class="provider row-like">
          <div class="provider-head">
            <div class="grow-wide"><div class="provider-name">GitHub · DabiK/octave</div><div class="sub">Updates from the main branch.</div></div>
            <button class={`btn ${available ? "" : "primary"}`} disabled={!!busy} onClick={() => run("check")}>Check for updates</button>
          </div>
          <div role="status" class="sub">{busy || status}</div>
          {update && <div class="provider-head">
            <span class="sub grow-wide">Octave will save and close idle sessions, install this version and reopen.</span>
            <button class={`btn ${available ? "primary" : ""}`} disabled={!!busy} onClick={() => run("install")}>
              {available ? "Update and restart" : version?.installed ? "Reinstall and restart" : "Install and restart"}
            </button>
          </div>}
        </div>
        {error && <p class="sub bad-text pad-top" role="alert">{error}</p>}
      </>}
    </section>
  );
}
