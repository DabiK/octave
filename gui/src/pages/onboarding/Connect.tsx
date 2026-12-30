import { useState } from "preact/hooks";
import { MoreProviders, Provider, isFolded, useJustDisconnected } from "../../components/providers/Providers.tsx";
import type { EngineClient } from "../../protocol/client.ts";
import type { Settings } from "../../protocol/frames.ts";
import type { AuthProgress } from "../../store/state.ts";
import { WizardStep } from "./WizardStep.tsx";

/** Demandes tirées du README. Aucune n'est une commande : l'agent en écrit le déroulé en Python. */
const REQUESTS = [
  ["Take ticket 123 to a merge request.", "It checks that the ticket is ready, routes it, starts a developer and a reviewer, loops until the review passes, then runs the tests."],
  ["Try two fixes and keep the better one.", "Two forks of itself, each on its own copy of the project. It compares the patches and merges one."],
  ["Sort these hundred issues.", "One typed decision per issue, in parallel, without starting an agent. Only the unsure ones get a closer look."],
  ["Simulate every order this checkout can run in.", "Python runs the loops on your machine. The data stays there, out of the conversation."],
  ["Show me all of it live.", "It draws a dashboard in the conversation, with buttons wired to its own code."],
] as const;

/** Ce que les accès actuels permettent parmi ces demandes. Seules les décisions typées dépendent du fournisseur. */
function reach(settings: Settings, connected: boolean): string {
  if (!connected) return "Any of them covers this. Only typed decisions need an OpenCode Go key.";
  const decisions = settings.decisions?.available ?? settings.providers.some(item => item.id === "opencode-go" && item.connection !== "none");
  return decisions ? "You can ask for all of this now." : "You can ask for all of this now, except typed decisions. They need an OpenCode Go key.";
}

export function Connect({ settings, auth, client, onLater, onContinue }: {
  settings: Settings; auth: Record<string, AuthProgress>; client: EngineClient; onLater(): void; onContinue(): void;
}) {
  const connected = settings.providers.some(provider => provider.connection !== "none");
  const [all, setAll] = useState(false);
  const left = useJustDisconnected(settings.providers), folded = settings.providers.filter(provider => isFolded(provider) && !left.has(provider.id));
  return (
    <WizardStep step={1} title="Connect a model provider" lead="Connect one to start. You can add the others at any time in Settings."
      actions={<>
        <button class="btn" onClick={onLater}>Later</button>
        <button class="btn primary" disabled={!connected} title={connected ? undefined : "Connect a provider first"} onClick={onContinue}>Continue</button>
      </>}
      aside={
        <section class="wizard-aside" aria-labelledby="premier-demandes">
          <div>
            <h2 class="wizard-aside-title" id="premier-demandes">One message can start all of this</h2>
            <p class="sub">None of these is a built-in command. The agent writes the workflow in Python, for your project, each time you ask.</p>
          </div>
          <ul class="facts">
            {REQUESTS.map(([request, work]) => <li key={request}><h3>{request}</h3><p>{work}</p></li>)}
          </ul>
          <p class="sub" role="status">{reach(settings, connected)}</p>
        </section>
      }>
      {([["oauth", "Sign in with a subscription you have"], ["key", "Or use an API key"], ["local", "Or run models on your computer"]] as const)
        .filter(([method]) => settings.providers.some(provider => provider.method === method)).map(([method, title]) => (
        <section key={method} aria-label={title}>
          <h2 class="wizard-label">{title}</h2>
          <div class="provider-grid">
            {settings.providers.filter(provider => provider.method === method).map(provider => (
              <div key={provider.id} hidden={!all && folded.includes(provider)}><Provider card provider={provider} step={auth[provider.id]} client={client} /></div>
            ))}
            {method === "key" && folded.length > 0 && <MoreProviders count={folded.length} open={all} onToggle={() => { left.clear(); setAll(!all); }} />}
          </div>
        </section>
      ))}
      <p class="sub">Octave stores its own credentials in {settings.storage || "its settings folder"}. It does not read Pi or Codex credentials. If sign-in fails, Octave never switches to another provider or a paid key automatically.</p>
    </WizardStep>
  );
}
