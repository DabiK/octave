import { useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import type { DiscoveryRequest } from "../settings/Discover.tsx";
import { Connect } from "./Connect.tsx";
import { Extras, useSandboxChoice } from "./Extras.tsx";
import { Model, useModelChoice } from "./Model.tsx";
import { Welcome } from "./Welcome.tsx";

export type OnboardingStep = "welcome" | "connect" | "model" | "extras";

/** Premier lancement : bienvenue, fournisseur, modèle par défaut, options. L'accueil en est la dernière étape. */
export function Onboarding({ start, state, client, live, onLater, onFinish, onIntroduction, discoveryRequest }: {
  /** Première étape montrée : la bienvenue, ou la connexion quand on y revient depuis la session. */
  start: OnboardingStep; state: AppState; client: EngineClient; live: boolean; discoveryRequest: DiscoveryRequest;
  onLater(): void; onFinish(): void; onIntroduction(): void;
}) {
  const [step, setStep] = useState(start);
  const settings = state.settings;
  const model = useModelChoice(client), sandbox = useSandboxChoice(client, settings?.sandbox, live);
  if (step === "welcome") return <Welcome onStart={() => setStep("connect")} onIntroduction={onIntroduction} />;
  if (!settings) return <main class="onboarding"><p class="muted onboarding-wait">Waiting for engine settings…</p></main>;
  const extras = settings.sandbox || settings.discovery;
  if (step === "connect") return <Connect settings={settings} auth={state.auth} client={client} onLater={onLater} onContinue={() => setStep("model")} />;
  if (step === "model") return <Model settings={settings} choice={model} ready={live && state.session?.activity !== "turn"}
    onBack={() => setStep("connect")} onContinue={() => extras ? setStep("extras") : onFinish()} />;
  return <Extras state={state} settings={settings} choice={sandbox} client={client} live={live} discoveryRequest={discoveryRequest} onBack={() => setStep("model")} onFinish={onFinish} />;
}
