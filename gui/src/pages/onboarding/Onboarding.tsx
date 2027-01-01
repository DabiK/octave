import { useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { Connect } from "./Connect.tsx";
import { Welcome } from "./Welcome.tsx";

export type OnboardingStep = "welcome" | "connect";

export function Onboarding({ start, state, client, live, onLater, onFinish, onIntroduction }: {
  start: OnboardingStep; state: AppState; client: EngineClient; live: boolean;
  onLater(): void; onFinish(): void; onIntroduction(): void;
}) {
  const [step, setStep] = useState(start);
  if (step === "welcome") return <Welcome onStart={() => setStep("connect")} onIntroduction={onIntroduction} />;
  if (!state.settings) return <main class="onboarding"><p class="muted onboarding-wait">Waiting for engine settings…</p></main>;
  return <Connect state={state} client={client} live={live}
    onLater={onLater} onFinish={onFinish} />;
}
