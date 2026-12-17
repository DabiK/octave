import { useEffect, useRef } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { ProviderUsage } from "../../protocol/frames.ts";
import { providerChip, providerView } from "../../lib/provider-usage.ts";
import type { QuotaRow } from "../../lib/provider-usage.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../hooks/use-request.ts";

/**
 * Relit l'analytique tant que `enabled` : au départ, puis à chaque changement d'activité ou de modèle ; avec `detailed` (panneau ouvert),
 * aussi à chaque nouvelle mesure du journal. Une seule lecture en vol, aucune minuterie : le moteur borne lui-même ses appels au point d'usage.
 */
export function useProviderUsage(state: AppState, client: EngineClient, enabled: boolean, detailed = true): { error: string | undefined } {
  const read = useRequest(client);
  const inFlight = useRef(false);
  const session = state.session;
  useEffect(() => {
    if (!enabled || inFlight.current) return;
    inFlight.current = true;
    void read.run({ type: "provider_usage" }).finally(() => { inFlight.current = false; });
  }, [enabled, detailed, session?.id, session?.activity, detailed ? session?.gauge?.tokens : 0, state.settings?.model]);
  return { error: read.error };
}

function QuotaRows({ windows }: { windows: QuotaRow[] }) {
  return (
    <>
      {windows.map(window => (
        <div key={window.id} class="usage-window">
          <div class="usage-line"><span>{window.label}{window.exhausted && <span class="warn-text"> · limite atteinte</span>}</span><span class="sub">{window.detail}{window.reset && ` · ${window.reset}`}</span></div>
          {window.percent !== undefined && (
            <div class="ctx-bar" role="img" aria-label={`${window.label} : ${Math.round(window.percent)} % utilisés${window.exhausted ? ", limite atteinte" : ""}`}>
              <span class="ctx-seg" style={{ width: `${window.percent}%`, minWidth: window.percent ? undefined : 0 }} />
            </div>
          )}
        </div>
      ))}
    </>
  );
}

/** Fenêtres de quota, en-têtes non reconnus et consommation d'un fournisseur. Ne montre que ce que le moteur a reçu. */
export function ProviderAnalytics({ usage, providerId, error, live }: { usage: ProviderUsage | undefined; providerId: string; error?: string; live: boolean }) {
  if (!usage) return <div class="usage"><p class="sub" role="status">{error ? `Analytique indisponible : ${error}` : live ? "Lecture de l’analytique…" : "Analytique illisible hors ligne."}</p></div>;
  const view = providerView(usage, providerId, Date.now());
  return (
    <div class="usage">
      {view.quota && (
        <>
          <div class="usage-head">{view.quota.source} · {view.quota.seen}</div>
          <QuotaRows windows={view.quota.windows} />
          {view.quota.reason && <p class="sub" role="status">{view.quota.reason}</p>}
        </>
      )}
      {(!view.quota || view.windows.length > 0 || view.other.length > 0) && (
        <div class="usage-head">Limites annoncées par le fournisseur{view.seen && ` · ${view.seen}`}{view.status !== undefined && view.status >= 400 && ` · réponse ${view.status}`}</div>
      )}
      {view.empty && <p class="sub">{view.empty}</p>}
      <QuotaRows windows={view.windows} />
      {view.other.length > 0 && (
        <>
          <div class="usage-head">En-têtes de limite reçus, non interprétés</div>
          <ul class="usage-other">{view.other.map(header => <li key={header.name}><code>{header.name}</code> : {header.value}</li>)}</ul>
        </>
      )}
      <div class="usage-head">Consommation depuis le lancement du moteur</div>
      {view.models.length ? (
        <table class="ctx-rows">
          <thead><tr><th scope="col">Modèle</th><td class="sub">Appels</td><td class="sub">Entrée</td><td class="sub">dont cache lu</td><td class="sub">Sortie</td></tr></thead>
          <tbody>
            {view.models.map(model => (
              <tr key={model.model}><th scope="row">{model.model}</th><td class="sub">{model.calls}</td><td>{model.input}</td><td class="sub">{model.cache}</td><td>{model.output}</td></tr>
            ))}
          </tbody>
        </table>
      ) : <p class="sub">Aucun appel à ce fournisseur depuis le lancement du moteur.</p>}
      {error && <p class="sub" role="status">Dernière lecture refusée : {error}</p>}
    </div>
  );
}

/** Indicateur du fournisseur du modèle sélectionné, à côté de celui du contexte. Un clic ouvre ses quotas et sa consommation. */
export function ProviderGauge({ state, client, live, shown, setShown }: { state: AppState; client: EngineClient; live: boolean; shown: boolean; setShown(shown: boolean): void }) {
  // Panneau fermé, l'indicateur suit quand même le tour : une lecture par changement d'activité ou de modèle.
  const usage = useProviderUsage(state, client, live, shown);
  useEffect(() => {
    if (!shown) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setShown(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [shown]);
  const model = state.settings?.model ?? state.session?.model ?? "";
  if (!state.session || !model.includes("/")) return null;
  const providerId = model.slice(0, model.indexOf("/"));
  const name = state.settings?.providers.find(provider => provider.id === providerId)?.name ?? providerId;
  return (
    <div class="ctx ctx-next">
      <button class={`chip ctx-toggle ${shown ? "on" : ""}`} aria-expanded={shown} title="Quotas et consommation du fournisseur"
        onClick={() => setShown(!shown)}>{providerChip(providerView(state.providerUsage, providerId, Date.now()), name)}</button>
      {shown && (
        <section class="ctx-panel" aria-label={`Fournisseur ${name}`}>
          <div class="ctx-head">
            <span class="ctx-title">{name}</span>
            <span class="grow" />
            <button class="link" onClick={() => setShown(false)}>Fermer</button>
          </div>
          <div class="ctx-body">
            <ProviderAnalytics usage={state.providerUsage} providerId={providerId} error={usage.error} live={live} />
            <p class="sub">Les limites viennent des en-têtes des réponses déjà reçues. Pour OpenCode Go, le moteur lit aussi le point d’usage du fournisseur, au plus une fois par minute.</p>
          </div>
        </section>
      )}
    </div>
  );
}
