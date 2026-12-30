import { useEffect, useState } from "preact/hooks";
import { useChoice } from "../../hooks/use-choice.ts";
import { useRequest } from "../../hooks/use-request.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { SandboxProfile, Settings } from "../../protocol/frames.ts";
import type { AppState } from "../../store/state.ts";
import { Discover, type DiscoveryRequest } from "../settings/Discover.tsx";
import { SANDBOX_LABEL, SandboxSetup, VM_REACH, LOCAL_ACCESS, vmUnavailable, missingForVm } from "../settings/Sandbox.tsx";
import { WizardStep } from "./WizardStep.tsx";

const PROFILES: readonly [SandboxProfile, string][] = [["local", "With your account’s permissions."], ["gondolin", "In a small virtual machine."]];

/** Ce qu'un worker atteint selon l'endroit où il tourne. Le schéma redit la phrase : il est décoratif. */
function WorkerReach({ profile }: { profile: SandboxProfile }) {
  const vm = profile === "gondolin";
  return (
    <section class="wizard-aside" aria-labelledby="premier-portee">
      <div>
        <h2 class="wizard-aside-title" id="premier-portee">What a worker can reach</h2>
        <p class="sub" role="status">{vm ? VM_REACH : "Everything your account can. Use it on projects you trust."}</p>
      </div>
      <div class={`reach ${vm ? "walled" : ""}`} aria-hidden="true">
        <div class="reach-row"><b>This machine</b></div>
        <div class="reach-wall">
          <div class="reach-row"><b>{vm ? SANDBOX_LABEL.gondolin : "No boundary"}</b>{vm && <span>Isolated</span>}</div>
          <div class="reach-worker">Worker<span>Its own Python session</span></div>
          <div class="reach-row"><span class="reach-name">Project folder</span><span>Read and write</span></div>
        </div>
        <div class="reach-row"><span class={vm ? "reach-name off" : "reach-name"}>Your other files and programs</span><span>{vm ? "Out of reach" : "Same as you"}</span></div>
        <div class="reach-row outside"><span class="reach-name">Public web</span><span>Open</span></div>
      </div>
      <p class="sub">With a VM, the agent can also narrow what each worker is allowed to do, with <code>authorize=</code>.</p>
    </section>
  );
}

/**
 * Sandbox choisie pour les workers. Seul un geste de la personne écrit ce réglage : son choix, ou la fin de la préparation qu'il attend.
 * Tenue par le premier lancement, l'attente survit à un retour en arrière.
 */
export function useSandboxChoice(client: EngineClient, sandbox: Settings["sandbox"], live: boolean) {
  const request = useRequest(client);
  const { wanted, saving, choose } = useChoice<{ childSandbox: SandboxProfile }>(change => request.run({ type: "set_default", ...change }));
  const saved = sandbox?.default ?? "local", ready = !!sandbox && !missingForVm(sandbox.checks).length;
  // La VM ne devient le réglage des prochaines sessions qu'une fois prête : sans son image, leurs workers ne démarreraient pas.
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting || !ready || !live) return;
    setWaiting(false);
    void choose({ childSandbox: "gondolin" });
  }, [waiting, ready, live]);
  return {
    profile: waiting ? "gondolin" as const : wanted.childSandbox ?? saved, saved, ready, saving, error: request.error,
    choose(profile: SandboxProfile) {
      const later = profile === "gondolin" && !ready;
      setWaiting(later);
      if (!later && (saving || profile !== saved)) void choose({ childSandbox: profile });
    },
  };
}

/** Options facultatives : aucune n'est nécessaire, et passer cette étape ne change aucun réglage. */
export function Extras({ state, settings, choice, client, live, discoveryRequest, onBack, onFinish }: {
  state: AppState; settings: Settings; choice: ReturnType<typeof useSandboxChoice>; client: EngineClient; live: boolean; discoveryRequest: DiscoveryRequest; onBack(): void; onFinish(): void;
}) {
  const { sandbox, discovery } = settings, { profile, saved } = choice;
  return (
    <WizardStep step={3} title="Optional extras" lead="Octave works without them. You can add either one later in Settings."
      actions={<>
        <button class="btn" onClick={onBack}>Back</button>
        <button class="btn primary" disabled={choice.saving} onClick={onFinish}>{saved === "gondolin" || discovery?.enabled ? "Continue" : "Skip for now"}</button>
      </>}
      aside={sandbox && <WorkerReach profile={profile} />}>
      {sandbox && (
        <section class="provider card-like" aria-labelledby="premier-sandbox">
          <div class="provider-head"><h2 class="provider-name" id="premier-sandbox">Subagent sandbox</h2><span class="pill">Experimental</span></div>
          <p class="sub">{vmUnavailable(sandbox.checks) ? LOCAL_ACCESS : "Choose where workers run their code. The main agent stays on this machine."}</p>
          <div class="places" role="radiogroup" aria-label="Default sandbox">
            {PROFILES.map(([id, detail]) => (
              <label key={id} class="place">
                <input type="radio" name="premier-sandbox" checked={profile === id} disabled={!live || (id === "gondolin" && vmUnavailable(sandbox.checks))} onChange={() => choice.choose(id)} />
                <span>{SANDBOX_LABEL[id]}<span class="sub">{detail}</span></span>
              </label>
            ))}
          </div>
          {sandbox.override && <p class="sub">OCTAVE_CHILD_SANDBOX forces “{SANDBOX_LABEL[sandbox.override]}” while this variable is set.</p>}
          {profile === "gondolin" && <SandboxSetup state={state} client={client} live={live} />}
          {profile === "gondolin" && !choice.ready && <p class="sub">{(sandbox.override ?? saved) === "gondolin"
            ? "New sessions already use the VM. Their workers cannot start until it is ready."
            : "Until the VM is ready, workers keep running on this machine. You can finish later in Settings, under Setup."}</p>}
          {choice.error && <p class="sub bad-text" role="alert">{choice.error}</p>}
        </section>
      )}
      <Discover onboarding discovery={discovery} request={discoveryRequest} live={live} />
    </WizardStep>
  );
}
