import { useEffect, useId, useRef, useState } from "preact/hooks";
import { Check } from "../../components/content/icons.tsx";
import { Command } from "../../components/servers/Command.tsx";
import { useNow } from "../../hooks/index.ts";
import type { ServersControl } from "../../hooks/use-servers.ts";
import { ago } from "../../lib/format.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { SavedServer, ServerCheck, SetupStep, StepId } from "../../protocol/servers.ts";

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

/** Serveurs où continuer une session : les vérifier, et finir leur installation étape par étape. */
export function Servers({ servers, launcher }: { servers: ServersControl; launcher?: Launcher }) {
  const [address, setAddress] = useState(""), [checks, setChecks] = useState<Record<string, ServerCheck>>({});
  const [shown, setShown] = useState<string>(), [checking, setChecking] = useState<string>();
  const [error, setError] = useState<{ host: string; text: string }>();
  const now = useNow(true), field = useId(), names = useId();
  const { state } = servers, saved = state?.servers ?? [];
  const latest = useRef(0);

  const check = async (host: string) => {
    if (!launcher || !host) return;
    const turn = ++latest.current;
    setShown(host); setChecking(host); setError(undefined);
    try {
      const { check } = await launcher.servers({ action: "check", host });
      setChecks(current => ({ ...current, [host]: check }));
      if (turn === latest.current) setAddress("");
      await servers.refresh();
    } catch (cause) { if (turn === latest.current) setError({ host, text: cause instanceof Error ? cause.message : "Could not check this server." }); }
    finally { if (turn === latest.current) setChecking(undefined); }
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
  const forget = async (host: string) => {
    setError(undefined);
    try { servers.receive(await launcher.servers({ action: "forget", host })); setShown(current => current === host ? undefined : current); }
    catch (cause) { setError({ host, text: cause instanceof Error ? cause.message : "Could not remove this server." }); }
  };
  const current = shown === undefined ? undefined : checks[shown];
  const suggestions = (state?.aliases ?? []).filter(alias => !saved.some(server => server.host === alias));
  return <>
    <h2 class="settings-heading">Servers</h2>
    <p class="sub servers-about">Continue a session on a computer that stays on, such as a VPS. Octave copies the session, its Python variables and its project there over SSH. Nothing goes through another service.</p>
    <form class="provider-form servers-add" onSubmit={event => { event.preventDefault(); void check(address.trim()); }}>
      <label class="provider-name" for={field}>Add a server</label>
      <input id={field} class="field" value={address} list={names} maxLength={255} autoComplete="off" autocapitalize="off" spellcheck={false} placeholder="SSH alias, or user@address" onInput={event => setAddress(event.currentTarget.value)} />
      <datalist id={names}>{suggestions.map(alias => <option key={alias} value={alias} />)}</datalist>
      <button class="btn" type="submit" disabled={!address.trim() || !!checking}>Check server</button>
    </form>
    {suggestions.length > 0 && !saved.length && <p class="sub servers-aliases">From your SSH settings: {suggestions.slice(0, 6).map(alias =>
      <button key={alias} class="chip" type="button" disabled={!!checking} onClick={() => void check(alias)}>{alias}</button>)}</p>}
    {saved.length > 0 && <ul class="servers-list" aria-label="Your servers">{saved.map(server =>
      <Server key={server.host} server={server} now={now} open={shown === server.host} busy={checking === server.host} disabled={!!checking} onCheck={() => void check(server.host)} onForget={() => void forget(server.host)} />)}</ul>}
    <p class="sub servers-status" role="status">{checking ? `Checking ${checking}…` : current?.ready ? `${current.host} can receive sessions. Use “Local” under a session’s message field to continue it there.` : ""}</p>
    {error && <p class="bad-text" role="alert">{error.text}</p>}
    <h3 class="servers-guide">{shown ? `Setting up ${shown}` : "What a server needs"}</h3>
    <ol class="capabilities">{(Object.keys(GUIDE) as StepId[]).map(id => <Step key={id} id={id} step={current?.steps.find(step => step.id === id)} host={shown} busy={!!checking}
      terminal={state?.terminal ?? false} onUse={host => void check(host)}
      onOpen={() => { returning.current = shown; return launcher.servers({ action: "terminal", host: shown!, step: id }); }} />)}</ol>
    {current && <p class="sub servers-again">Octave only reads the server’s state. It changes nothing until you run a command yourself. <button class="link" disabled={!!checking} onClick={() => void check(current.host)}>Check again</button></p>}
  </>;
}

function Server({ server, now, open, busy, disabled, onCheck, onForget }: { server: SavedServer; now: number; open: boolean; busy: boolean; disabled: boolean; onCheck(): void; onForget(): void }) {
  const name = useId();
  return <li><div class={`servers-row${open ? " on" : ""}`} role="group" aria-labelledby={name}>
    <span class="provider-name grow-wide" id={name}>{server.host}</span>
    <span class="sub">checked {ago(server.checkedAt, now)}</span>
    <span class={`pill ${server.ready ? "good" : ""}`}>{server.ready ? "Ready" : "Not ready"}</span>
    <button class="btn" disabled={disabled} onClick={onCheck}>{busy ? "Checking…" : server.ready ? "Check" : "Continue setup"}</button>
    <button class="btn" disabled={disabled} onClick={onForget}>Remove</button>
  </div></li>;
}

function Step({ id, step, host, busy, terminal, onUse, onOpen }: { id: StepId; step?: SetupStep; host?: string; busy: boolean; terminal: boolean; onUse(host: string): void; onOpen(): Promise<unknown> }) {
  const name = useId(), { title, about } = GUIDE[id], state = step?.state;
  return <li><div class={`capability server-step ${state === "done" ? "on" : ""} ${state === "later" ? "later" : ""}`} role="group" aria-labelledby={name}>
    <span class="capability-state"><Check /></span>
    <h3 id={name}>{title}{state && <span class={`sub step-state${state === "todo" ? " todo" : ""}`}>{STATE[state]}</span>}</h3>
    <div class="capability-what">
      <p>{step?.detail || about}</p>
      {step?.use && <button class="btn" disabled={busy} onClick={() => onUse(step.use!)}>Use {step.use}</button>}
      {step?.command && <Command command={step.command} where={step.local ? "Run on this computer" : `Run on ${step.on ?? host}`} onOpen={terminal ? onOpen : undefined} />}
      {step?.link && <a class="link" href={step.link.url} target="_blank" rel="noopener noreferrer">{step.link.label}</a>}
    </div>
  </div></li>;
}
