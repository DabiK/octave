import type { ComponentChildren } from "preact";
import { useId } from "preact/hooks";
import { navigate } from "../../app/history.ts";
import type { Section } from "../../app/route.ts";
import { Check } from "../../components/content/icons.tsx";
import { effortLabel } from "../../components/providers/Providers.tsx";
import { fallbackModel } from "../../components/providers/models.ts";
import { useRequest } from "../../hooks/use-request.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { Settings } from "../../protocol/frames.ts";
import type { AppState } from "../../store/state.ts";
import type { DiscoveryRequest } from "./Discover.tsx";
import { SANDBOX_LABEL, vmUnavailable, missingForVm } from "./Sandbox.tsx";

interface Action { label: string; run(): void; disabled?: boolean }
interface CapabilityRow {
  id: string; name: string; on: boolean; what: ComponentChildren;
  /** Ce qui manque, ou l'étape en cours. */
  need?: string; busy?: boolean; error?: string;
  action?: Action;
  /** Second geste possible, quand le premier contourne le problème sans le réparer. */
  repair?: Action;
}

const OFF = ["", "One optional capability is", "Two optional capabilities are", "Three optional capabilities are", "Four optional capabilities are"];
const open = (section: Section) => navigate({ page: "settings", section });

function Capability({ row }: { row: CapabilityRow }) {
  const name = useId();
  return (
    <li><div class={`capability ${row.on ? "on" : ""}`} role="group" aria-labelledby={name}>
      <span class="capability-state"><Check /><span class="sr-only">{row.on ? "On" : "Off"}</span></span>
      <h3 id={name}>{row.name}</h3>
      <div class="capability-what">
        <p>{row.what}</p>
        {/* Toujours présent : l'étape en cours est annoncée dès la première. */}
        <p class="capability-need" role="status">{row.need}</p>
        {row.error && <p class="bad-text" role="alert">{row.error}</p>}
      </div>
      <div class="capability-actions">{[row.action, row.repair].map(action => action &&
        <button key={action.label} class="btn" disabled={action.disabled || row.busy} onClick={action.run}>{action.label}</button>)}</div>
    </div></li>
  );
}

/** Ce qui manque pour joindre un fournisseur, et le bouton qui y mène. */
function missingProvider(settings: Settings, id: string) {
  const provider = settings.providers.find(item => item.id === id), name = provider?.name ?? id;
  const key = provider?.method === "key";
  return { need: key ? `Needs your ${name} API key.` : `Needs ${name}, which is not connected.`,
    action: { label: key ? "Add a key" : `Connect ${name}`, run: () => open("providers") } };
}

/** Une ligne par capacité : son état, ce qui manque et le geste qui l'active. Une capacité que le moteur ne publie pas est omise. */
export function Setup({ state, settings, client, live, discoveryRequest, onIntroduction }: {
  state: AppState; settings: Settings; client: EngineClient; live: boolean; discoveryRequest: DiscoveryRequest; onIntroduction(): void;
}) {
  const model = useRequest(client), vm = useRequest(client);
  const { sandbox, discovery, decisions } = settings;
  const nameOf = (id: string) => settings.models.find(item => item.id === id)?.name || id;
  const providerOf = (id: string) => settings.providers.find(item => item.id === id.split("/")[0]);

  const current = providerOf(settings.model), fallback = fallbackModel(settings);
  // Connecté mais refusé : seule sa connexion est à revoir, aucun de ses modèles ne répondrait.
  const refused = !settings.available && current && current.connection !== "none" ? current : undefined;
  const check = refused && { label: `Check ${refused.name}`, run: () => open("providers") };
  const useFallback = async () => {
    if (fallback && await model.run({ type: "configure", model: fallback.id })) await model.run({ type: "set_default", model: fallback.id });
  };
  const rows: CapabilityRow[] = [{
    id: "agent", name: "Run the agent and its workers", on: settings.available, error: model.error, busy: model.busy,
    what: settings.available
      ? `${nameOf(settings.model)} through ${current?.name ?? settings.model.split("/")[0]}, at ${effortLabel[settings.effectiveEffort] ?? settings.effectiveEffort} effort.`
      : "Every session needs a model it can reach.",
    need: settings.available ? undefined : current?.connection === "none" ? `${nameOf(settings.model)} needs ${current.name}, which is not connected.` : settings.reason,
    action: settings.available ? { label: "Change model", run: () => open("model") }
      : fallback ? { label: `Use ${fallback.name || fallback.id} by default`, run: () => void useFallback(), disabled: !live || state.session?.activity === "turn" }
      : check ?? { label: "Connect a provider", run: () => open("providers") },
    repair: fallback && check,
  }];

  if (settings.advisor) {
    const off = settings.advisor === "off", connected = settings.models.some(item => item.id === settings.advisor && item.connected);
    const provider = settings.advisor.split("/")[0]!;
    rows.push({ id: "advisor", name: "Ask for a second opinion", on: !off && connected,
      what: off ? <>Turned off in this session. Choose a model with <code>/advisor</code>.</>
        : <>The agent calls <code>advise</code>. It consults {nameOf(settings.advisor)}. Change it with <code>/advisor</code> in a session{settings.originalAdvisor && ", or for future ones under “Model, effort and context”"}.</>,
      ...(off || connected ? {} : missingProvider(settings, provider)) });
  }
  if (decisions) rows.push({ id: "decisions", name: "Take small typed decisions in code", on: decisions.available,
    what: <>{decisions.available ? decisions.name : "A decision model"} answers inside the agent’s Python. <code>decide</code></>,
    ...(decisions.available ? {} : missingProvider(settings, decisions.model.split("/")[0]!)) });

  if (sandbox && !vmUnavailable(sandbox.checks)) {
    const missing = missingForVm(sandbox.checks), { preparation } = state, running = preparation?.state === "running";
    const chosen = (sandbox.override ?? sandbox.default) === "gondolin", on = chosen && !missing.length;
    // Le moteur sait télécharger ces deux-là. Le reste s'explique dans la rubrique de la sandbox.
    const preparable = missing.length > 0 && missing.every(check => check.id === "guest" || check.id === "image");
    const forced = sandbox.override === "local";
    rows.push({ id: "sandbox", name: "Limit what a worker can reach", on, error: vm.error ?? (missing.length && preparation?.state === "failed" && !preparation.canceled ? preparation.message : undefined), busy: vm.busy && !running,
      what: <>{on ? "New sessions run their workers in a Gondolin VM." : "Workers run in a Gondolin VM."} The agent can narrow each one. <code>authorize=</code></>,
      need: on ? undefined : running ? preparation?.message
        : forced ? `OCTAVE_CHILD_SANDBOX forces “${SANDBOX_LABEL.local}” while this variable is set.`
        : missing.length ? `Missing: ${missing.map(check => check.label).join(", ")}.` : "Ready. Workers still run on this machine by default.",
      action: on ? undefined
        : running ? { label: "Cancel", run: () => { void client.request({ type: "sandbox_cancel" }); }, disabled: !live }
        : forced ? { label: "Open sandbox settings", run: () => open("sandbox") }
        : preparable ? { label: "Prepare", run: () => void vm.run({ type: "sandbox_prepare" }), disabled: !live }
        : missing.length ? { label: "Open sandbox settings", run: () => open("sandbox") }
        : { label: "Use by default", run: () => void vm.run({ type: "set_default", childSandbox: "gondolin" }), disabled: !live } });
  }
  if (discovery) rows.push({ id: "discovery", name: "Find a tool from a description", on: discovery.enabled, error: discoveryRequest.error, busy: discoveryRequest.busy,
    what: <>The search runs on this machine, in Ollama. <code>discover</code></>,
    need: discovery.enabled ? undefined : discoveryRequest.busy ? "Installing…" : "Ollama must be running. About 622 MB to download.",
    action: discovery.enabled ? undefined : { label: discoveryRequest.error ? "Retry installation" : "Install and enable",
      run: () => void discoveryRequest.run({ type: "set_discovery", enabled: true }), disabled: !live } });

  const left = rows.slice(1).filter(row => !row.on).length;
  const summary = !settings.available ? "Octave needs a model before it can work." : left ? `Octave is ready to use. ${OFF[left]} off.` : "Everything is on.";
  return (
    <>
      <h2 class="settings-heading">Setup</h2>
      <p class="setup-summary" role="status" aria-label="Setup summary">{summary}</p>
      <ul class="capabilities" aria-label="Capabilities">{rows.map(row => <Capability key={row.id} row={row} />)}</ul>
      <div class="setup-intro">
        <div class="grow-wide"><p class="provider-name">New to Octave, or showing it to someone?</p><p class="sub">Two screens on the session and the agents it starts. They change no setting.</p></div>
        <button class="btn" onClick={onIntroduction}>Open the introduction</button>
      </div>
    </>
  );
}
