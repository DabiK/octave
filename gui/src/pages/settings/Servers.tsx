import { useEffect, useId, useRef, useState } from "preact/hooks";
import { Check } from "../../components/content/icons.tsx";
import { Command } from "../../components/servers/Command.tsx";
import { useNow } from "../../hooks/index.ts";
import type { ServersControl } from "../../hooks/use-servers.ts";
import { ago, plural } from "../../lib/format.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { Maintenance, ServerHealth, SavedServer, ServerCheck, SetupStep, StepId } from "../../protocol/servers.ts";

/** Les étapes, telles qu'on les lit avant d'avoir un serveur. */
const GUIDE: Record<StepId, { title: string; about: string }> = {
  connect: { title: "Connect over SSH", about: "Octave uses the keys and aliases this computer already has. It never asks for a password." },
  account: { title: "Give Octave its own account", about: "Agents act with all the rights of the account that runs them, so avoid root." },
  tools: { title: "Install Git, Node.js and uv", about: "Octave runs on Node.js. uv provides Python for the agents." },
  octave: { title: "Install Octave on the server", about: "The same Octave as here, without its desktop window." },
  boot: { title: "Start Octave with the server", about: "Optional. Reopens your sessions when the server restarts." },
  model: { title: "Connect a model", about: "Model connections stay on each computer, so the server needs its own." },
};
const STATE: Record<SetupStep["state"], string> = { done: "Done", todo: "To do", optional: "Optional", later: "Later" };

const actions: Record<Maintenance, { step: StepId; label: string; detail: string }> = {
  tools: { step: "tools", label: "Install missing tools", detail: "Download missing tools into ~/.local for this account only: Git from the system package index, Node.js 24 with npm from nodejs.org and uv from Astral. No sudo." },
  install: { step: "octave", label: "Install Octave", detail: "Install DabiK/octave from GitHub in ~/octave. Run its headless installer, including npm dependencies and Python. No desktop, Chromium or microVM. This does not enable automatic connections." },
  enableBoot: { step: "boot", label: "Enable startup", detail: "Allow this account’s programs to run while signed out (linger). Install or replace the systemd user unit and start the service. Sessions and bots can resume and make model calls after a reboot." },
  disableBoot: { step: "boot", label: "Disable startup", detail: "Remove Octave from startup. The service and sessions stay running. This does not revoke linger for the account." },
  update: { step: "octave", label: "Update Octave", detail: "Update the server’s main branch from its upstream and reinstall dependencies. Wait for active turns and do not start new ones. Restart separately to use the new version." },
  restart: { step: "octave", label: "Restart service", detail: "Save open sessions and restart the service without forcing active turns to stop. Connections will drop briefly. Reopened sessions and bots may make model calls." },
};

/** Serveurs où continuer une session : les vérifier, et finir leur installation étape par étape. */
export function Servers({ servers, launcher }: { servers: ServersControl; launcher?: Launcher }) {
  const [address, setAddress] = useState(""), [current, setCurrent] = useState<ServerCheck>();
  const [status, setStatus] = useState("");
  const [shown, setShown] = useState<string>(), [checking, setChecking] = useState<string>();
  const [error, setError] = useState<{ host: string; text: string }>();
  const now = useNow(true), field = useId(), names = useId();
  const { state } = servers, saved = state?.servers ?? [];
  const active = useRef(false);
  const run = async (host: string, message: string, work: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setChecking(host); setError(undefined); setStatus(message);
    try { await work(); }
    catch (cause) { setStatus(""); setError({ host, text: cause instanceof Error ? cause.message : "Could not reach the server." }); }
    finally { active.current = false; setChecking(undefined); }
  };
  const check = (host: string, operation?: Maintenance) => {
    if (!launcher || !host) return;
    return run(host, operation ? `${actions[operation].label} on ${host}… This can take several minutes.` : `Checking ${host}…`, async () => {
      setShown(host); setCurrent(undefined);
      const { check } = operation ? await launcher.servers({ action: "setup", host, operation, confirmed: true }) : await launcher.servers({ action: "check", host });
      setCurrent(check); setAddress("");
      setStatus(operation ? `${actions[operation].label} completed on ${host}.` : check.ready ? `${host} can receive sessions.` : "");
      await servers.refresh();
    });
  };
  // De retour du terminal, la personne veut savoir si l'étape est passée.
  const returning = useRef<string | undefined>(undefined), again = useRef(check);
  again.current = check;
  useEffect(() => {
    const back = () => { const host = returning.current; returning.current = undefined; if (host) void again.current(host); };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);

  if (!launcher) return <><h2 class="settings-heading">Servers</h2><p class="sub pad-top">Servers are available when Octave runs with the launcher.</p></>;
  const forget = (host: string) => run(host, "", async () => {
    servers.receive(await launcher.servers({ action: "forget", host }));
    if (shown === host) { setShown(undefined); setCurrent(undefined); }
  });
  const toggle = (host: string, enabled: boolean) => run(host, "", async () => {
    servers.receive(await launcher.servers({ action: "autoconnect", host, enabled, confirmed: true }));
    setStatus(`Automatic connections to ${host} are ${enabled ? "on" : "off"}.`);
  });
  const providers = (host: string) => run(host, `Opening providers on ${host}…`, async () => {
    await launcher.at!(host).attach!(); setStatus("");
  });
  const enabled = saved.find(item => item.host === shown)?.enabled;
  const suggestions = (state?.aliases ?? []).filter(alias => !saved.some(server => server.host === alias));
  return <>
    <h2 class="settings-heading">Servers</h2>
    <p class="sub servers-about">Use an existing SSH connection to a Linux server. Checking reads its status without installing anything. Each server has its own provider sign-in. Move sessions from the menu under the chat.</p>
    <form class="provider-form servers-add" onSubmit={event => { event.preventDefault(); void check(address.trim()); }}>
      <label class="provider-name" for={field}>Add a server</label>
      <input id={field} class="field" value={address} list={names} maxLength={255} autoComplete="off" autocapitalize="off" spellcheck={false} placeholder="SSH alias, or user@address" onInput={event => setAddress(event.currentTarget.value)} />
      <datalist id={names}>{suggestions.map(alias => <option key={alias} value={alias} />)}</datalist>
      <button class="btn" type="submit" disabled={!address.trim() || !!checking}>Check server</button>
    </form>
    {suggestions.length > 0 && !saved.length && <p class="sub servers-aliases">From your SSH settings: {suggestions.slice(0, 6).map(alias =>
      <button key={alias} class="chip" type="button" disabled={!!checking} onClick={() => void check(alias)}>{alias}</button>)}</p>}
    {saved.length > 0 && <ul class="servers-list" aria-label="Your servers">{saved.map(server =>
      <Server key={server.host} server={server} now={now} open={shown === server.host} busy={checking === server.host} disabled={!!checking} onCheck={() => void check(server.host)} onForget={() => void forget(server.host)} onDisable={() => void toggle(server.host, false)} />)}</ul>}
    <p class="sub servers-status" role="status">{status}</p>
    {error && <p class="bad-text" role="alert">{error.host}: {error.text}</p>}
    {current?.ready && !current.root && !enabled && <Review host={current.host} label="Enable automatic connections" busy={!!checking}
      detail="Whenever Octave opens, connect over SSH to list this account’s sessions in the sidebar. This may start the remote service. No local provider credentials or projects will be copied. Turn this off in Servers at any time."
      onConfirm={() => void toggle(current.host, true)} />}
    {current?.health && <Health health={current.health} />}
    {shown && !checking && <button class="link servers-again" onClick={() => void check(shown)}>Check again</button>}
    <h3 class="servers-guide">{shown ? `Setting up ${shown}` : "What a server needs"}</h3>
    <ol class="capabilities">{(Object.keys(GUIDE) as StepId[]).map(id => <Step key={`${shown}:${id}`} id={id} step={current?.steps.find(step => step.id === id)} host={shown} busy={!!checking}
      operations={current?.operations?.filter(operation => actions[operation].step === id)} onRun={operation => void check(shown!, operation)}
      onProviders={current?.ready && !current.root && launcher.at ? () => void providers(current.host) : undefined} enabled={!!enabled}
      terminal={!checking && (state?.terminal ?? false)} onUse={host => void check(host)}
      onOpen={() => { returning.current = shown; return launcher.servers({ action: "terminal", host: shown!, step: id }); }} />)}</ol>
  </>;
}

function Server({ server, now, open, busy, disabled, onCheck, onForget, onDisable }: { server: SavedServer; now: number; open: boolean; busy: boolean; disabled: boolean; onCheck(): void; onForget(): void; onDisable(): void }) {
  const name = useId();
  return <li><div class={`servers-row${open ? " on" : ""}`} role="group" aria-labelledby={name}>
    <span class="provider-name grow-wide" id={name}>{server.host}</span>
    <span class="sub">checked {ago(server.checkedAt, now)}</span>
    <span class={`pill ${server.ready ? "good" : ""}`}>{server.ready ? "Ready" : "Not ready"}</span>
    <button class="btn" disabled={disabled} onClick={onCheck}>{busy ? "Checking…" : server.ready ? "Check" : "Continue setup"}</button>
    {server.enabled ? <button class="btn" disabled={disabled} onClick={onDisable}>Disable automatic connections</button> : <span class="sub">Manual only</span>}
    <button class="btn" disabled={disabled} onClick={onForget}>Remove</button>
  </div></li>;
}

function Step({ id, step, host, busy, terminal, onUse, onOpen, operations, onRun, enabled, onProviders }: {
  operations?: Maintenance[]; onRun(operation: Maintenance): void; enabled: boolean; onProviders?: () => void;
  id: StepId; step?: SetupStep; host?: string; busy: boolean; terminal: boolean; onUse(host: string): void; onOpen(): Promise<unknown> }) {
  const name = useId(), { title, about } = GUIDE[id], state = step?.state;
  return <li><div class={`capability server-step ${state === "done" ? "on" : ""} ${state === "later" ? "later" : ""}`} role="group" aria-labelledby={name}>
    <span class="capability-state"><Check /></span>
    <h3 id={name}>{title}{state && <span class={`sub step-state${state === "todo" ? " todo" : ""}`}>{STATE[state]}</span>}</h3>
    <div class="capability-what">
      <p>{step?.detail || about}</p>
      {step?.use && <button class="btn" disabled={busy} onClick={() => onUse(step.use!)}>Use {step.use}</button>}
      {host && operations?.map(operation => <Review key={operation} host={host} {...actions[operation]} busy={busy} onConfirm={() => onRun(operation)} />)}
      {id === "model" && onProviders && <>
        {!enabled && <p class="sub">Enable automatic connections above to manage providers for {host}.</p>}
        <button class="btn" disabled={busy || !enabled} onClick={onProviders}>Connect provider on {host}</button>
      </>}
      {step?.command && (id === "octave" && step.command.startsWith("git clone") || !operations?.length && (id !== "model" || !onProviders) || step.on || step.local || step.command.startsWith("sudo ")) && <Command command={step.command} where={step.local ? "Run on this computer" : `Run on ${step.on ?? host}`} onOpen={terminal ? onOpen : undefined} />}
      {step?.link && <a class="link" href={step.link.url} target="_blank" rel="noopener noreferrer">{step.link.label}</a>}
    </div>
  </div></li>;
}

function Review({ host, label, detail, busy, onConfirm }: { host: string; label: string; detail: string; busy: boolean; onConfirm(): void }) {
  const [review, show] = useState(false);
  return review ? <div class="servers-about" role="group" aria-label={`Review: ${label}`}>
    <p><strong>{label} on {host}?</strong> {detail}</p>
    <div class="servers-aliases">
      <button class="btn" disabled={busy} onClick={() => show(false)}>Cancel</button>
      <button class="btn" disabled={busy} onClick={() => { show(false); onConfirm(); }}>Confirm {label.toLowerCase()}</button>
    </div>
  </div> : <button class="btn" disabled={busy} onClick={() => show(true)}>{label}</button>;
}

function Health({ health }: { health: ServerHealth }) {
  const { service, version, cpus, load, availableMiB, freeMiB, kernels, running, total, sessions, events } = health;
  const resources = [cpus !== undefined && `${cpus} CPUs`, load !== undefined && `1 min load ${load}`, availableMiB !== undefined && `${availableMiB} MiB RAM available`,
    freeMiB !== undefined && `${freeMiB} MiB disk free`].filter(Boolean);
  return <section aria-label="Server status">
    <h3 class="servers-guide">Service: {service}{version && ` · ${version === "other" ? "another installation" : `${version} version`}`}</h3>
    <p class="sub">{resources.join(" · ")}</p>
    <p class="sub">{total !== undefined && `${plural(total, "open session")} · ${plural(running ?? 0, "running turn")} · `}{kernels !== undefined && `${plural(kernels, "agent kernel")} on this account`}</p>
    {sessions.length > 0 && <details><summary>Open sessions (first {sessions.length})</summary>
      {sessions.map(({ id, state }) => <p class="sub"><code>{id}</code> · {state}</p>)}
    </details>}
    <details><summary>Recent service events and errors ({events.length})</summary>
      <p class="sub">Last 20 matching events. Messages and paths are hidden.</p>
      {events.slice().reverse().map(event => <p class={/failed|unavailable|not /.test(event) ? "bad-text" : "sub"}>{event}</p>)}
    </details>
  </section>;
}
