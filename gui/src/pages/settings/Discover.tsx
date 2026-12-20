import type { useRequest } from "../../hooks/use-request.ts";
import type { Settings } from "../../protocol/frames.ts";

export type DiscoveryRequest = ReturnType<typeof useRequest>;

/** The same optional action is available during onboarding and in Settings. */
export function Discover({ discovery, request, live, onboarding = false }: {
  discovery: Settings["discovery"]; request: DiscoveryRequest; live: boolean; onboarding?: boolean;
}) {
  if (!discovery) return onboarding ? null : <p class="muted pad-top">This engine does not support Discover.</p>;
  const { enabled } = discovery;
  const status = request.busy ? (enabled ? "Disabling…" : "Installing…") : enabled ? "On" : "Off";
  const action = enabled ? "Disable" : request.error ? "Retry installation" : "Install and enable";
  return (
    <section class={`provider ${onboarding ? "card-like" : "row-like"}`} role="group" aria-label="Discover">
      <div class="provider-head">
        <div class="provider-name grow-wide">{onboarding ? "Discover · Optional" : "Local tool search"}</div>
        <span role="status" class={`pill ${enabled && !request.busy ? "good" : ""}`}>{status}</span>
      </div>
      <p>Let the agent find tools by describing what it wants to do. Searches run locally in Ollama using a precomputed index.</p>
      <p class="sub">Start Ollama before enabling Discover. Octave downloads EmbeddingGemma 300M (about 622 MB) if missing. Disabling Discover keeps the model on disk.</p>
      <div class="provider-head">
        <button class={`btn ${enabled || onboarding ? "" : "primary"}`} disabled={!live || request.busy}
          onClick={() => request.run({ type: "set_discovery", enabled: !enabled })}>{action}</button>
        <span class="sub grow-wide">Applies to new and resumed sessions in this installation.</span>
      </div>
      {request.error && <p class="sub bad-text" role="alert">{request.error}</p>}
    </section>
  );
}
