import type { EngineClient } from "../../protocol/client.ts";
import type { SandboxProfile, SandboxResult } from "../../protocol/frames.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../hooks/use-request.ts";

const labels: Record<SandboxProfile, string> = {
  local: "None (local)",
  gondolin: "Gondolin VM",
};

function summary(profile: SandboxProfile, result: SandboxResult) {
  if (!result.ok) return result.error;
  const seconds = ((result.launchMs + result.readyMs) / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${profile === "local" ? "Local Python ready" : "VM ready"} in ${seconds} s`;
}

export function Sandbox({ state, client, live }: { state: AppState; client: EngineClient; live: boolean }) {
  const request = useRequest(client), prepare = useRequest(client), test = useRequest(client);
  const sandbox = state.settings?.sandbox;
  if (!sandbox) return <p class="sub pad-top">This engine does not report its sandbox settings.</p>;
  const preferred = sandbox.default ?? "local";
  const profile = preferred === "local" ? sandbox.session : preferred;
  const missing = sandbox.checks.some(c => !c.ok && (c.id === "guest" || c.id === "image"));
  const progress = state.preparation, running = progress?.state === "running";
  const result = state.sandboxTest?.profile === profile ? state.sandboxTest.result : undefined;
  const testing = test.busy || !!state.testing;
  const error = request.error ?? prepare.error ?? test.error;

  return <>
    <h2 class="settings-heading">Subagent sandbox</h2>
    <div class="provider row-like" role="group" aria-labelledby="sandbox-session">
      <div class="provider-head">
        <div class="grow-wide">
          <div class="provider-name" id="sandbox-session">Session sandbox</div>
          <div class="sub">Selected at engine startup.</div>
        </div>
        <span class="pill plain">This session</span>
        <span class="provider-name">{labels[sandbox.session]}</span>
      </div>
    </div>
    <div class="provider row-like">
      <div class="provider-head">
        <div class="grow-wide">
          <label class="provider-name" for="sandbox-default">Default sandbox</label>
          <div class="sub">For future sessions in all projects.</div>
        </div>
        <span class="pill plain">Global · {state.settings?.storage}</span>
        <select id="sandbox-default" class="chip select" value={preferred} disabled={!live || request.busy || testing}
          onChange={event => request.run({ type: "set_default", childSandbox: event.currentTarget.value as SandboxProfile })}>
          {Object.entries(labels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      {sandbox.override && <div class="sub">OCTAVE_CHILD_SANDBOX forces “{labels[sandbox.override]}” while this variable is set.</div>}
      {(preferred === "gondolin" || sandbox.session === "gondolin") && <div class="sub">Full access to the project folder and the public web. No other access to this machine.</div>}
    </div>
    <div class="provider row-like">
      <div class="provider-head">
        <div class="grow-wide provider-name">Prerequisites</div>
        <button class="btn" disabled={!live || request.busy} onClick={() => request.run({ type: "settings" })}>Verify</button>
        {running
          ? <button class="btn" disabled={!live || request.busy} onClick={() => request.run({ type: "sandbox_cancel" })}>Cancel</button>
          : missing && <button class="btn" disabled={!live || prepare.busy} onClick={() => prepare.run({ type: "sandbox_prepare" })}>Prepare</button>}
      </div>
      <div role="list" aria-label="Prerequisites" class="provider">
        {sandbox.checks.map(check => <div key={check.id} class="provider-head" role="listitem">
          <div class="grow-wide sub">{check.label}{!check.ok && check.detail && <div>{check.detail}</div>}</div>
          <span class={check.ok ? "pill good" : "pill bad-text"}>{check.ok ? "Ready" : "Missing"}</span>
        </div>)}
      </div>
      {missing && <div class="sub">Setup downloads Linux Python and the Alpine VM image.</div>}
      {/* Zone toujours présente : un lecteur d'écran annonce aussi la première étape. */}
      <div role="status" aria-label="Setup" class={progress?.state === "failed" ? "sub bad-text" : "sub"}>{progress?.message}</div>
    </div>
    <div class="provider row-like">
      <div class="provider-head">
        <div class="grow-wide">
          <div class="provider-name">{labels[profile]}</div>
          <div class="sub">Test in an empty temporary folder using the {preferred === "local" ? "current session profile" : "default profile"}.</div>
        </div>
        <button class="btn" disabled={!live || testing || running || request.busy}
          onClick={() => test.run({ type: "sandbox_test", profile })}>Test sandbox</button>
      </div>
      <div role="status" aria-label="Sandbox test" class={result && !result.ok && !testing ? "sub bad-text" : "sub"}>
        {testing ? "Starting…" : result && summary(profile, result)}
      </div>
    </div>
    {error && <p class="sub bad-text pad-top" role="alert">{error}</p>}
    {!live && <p class="sub pad-top">Settings unavailable offline.</p>}
    <p class="sub pad-top">With a VM, the main agent can restrict a child’s access using <code>authorize=</code>. See <code>help(task.spawn)</code>.</p>
  </>;
}
