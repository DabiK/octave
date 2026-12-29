import { useEffect, useRef } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { ProviderAccess, ProviderUsage } from "../../protocol/frames.ts";
import { providerChip, providerView } from "../../lib/provider-usage.ts";
import type { QuotaRow } from "../../lib/provider-usage.ts";
import type { AppState } from "../../store/state.ts";
import { useNow } from "../../hooks/index.ts";
import { useRequest } from "../../hooks/use-request.ts";

/**
 * Relit l'analytique tant que `enabled` : au départ, puis à chaque changement d'activité ou de modèle ; avec `detailed` (panneau ouvert),
 * aussi à chaque nouvelle mesure du journal. Si des limites ChatGPT sont affichées, vérifier aussi la connexion au retour
 * sur la page et toutes les 30 secondes : une autre session peut avoir changé de compte pendant l’inactivité.
 */
export function useProviderUsage(state: AppState, client: EngineClient, enabled: boolean, detailed = true): { error: string | undefined } {
  const read = useRequest(client);
  const inFlight = useRef(false);
  const pending = useRef<(() => void) | undefined>(undefined);
  const session = state.session;
  const connection = state.settings?.providers.find(p => p.id === "openai")?.connection;
  const chatGPT = state.providerUsage?.providers.find(p => p.id === "openai");
  const watchPlan = connection === "oauth" && !!(chatGPT?.limits || chatGPT?.planLimit);
  useEffect(() => {
    if (!enabled) return;
    // Ne pas perdre la fin d’un tour ou un changement de compte pendant une lecture lente.
    const refresh = () => {
      pending.current = undefined;
      inFlight.current = true;
      void read.run({ type: "provider_usage" }).finally(() => {
        inFlight.current = false;
        pending.current?.();
      });
    };
    const request = () => {
      if (inFlight.current) pending.current = refresh;
      else refresh();
    };
    request();
    if (watchPlan) window.addEventListener("focus", request);
    const timer = watchPlan ? window.setInterval(request, 30_000) : undefined;
    return () => {
      pending.current = undefined;
      window.removeEventListener("focus", request);
      window.clearInterval(timer);
    };
  }, [enabled, detailed, session?.id, session?.activity, detailed ? session?.gauge?.tokens : 0, state.settings?.model, connection, state.auth.openai?.state, watchPlan]);
  return { error: read.error };
}

function QuotaRows({ windows }: { windows: QuotaRow[] }) {
  return (
    <>
      {windows.map(window => (
        <div key={window.id} class="usage-window">
          <div class="usage-line"><span>{window.label}{window.exhausted && <span class="warn-text"> · limit reached</span>}</span><span class="sub">{window.detail}{window.reset && ` · ${window.reset}`}</span></div>
          {window.percent !== undefined && (
            <div class="ctx-bar" role="img" aria-label={`${window.label}: ${Math.round(window.percent)}% used${window.exhausted ? ", limit reached" : ""}`}>
              <span class="ctx-seg" style={{ width: `${window.percent}%`, minWidth: window.percent ? undefined : 0 }} />
            </div>
          )}
        </div>
      ))}
    </>
  );
}

/** Fenêtres de quota, en-têtes non reconnus et consommation d'un fournisseur. Ne montre que ce que le moteur a reçu. */
export function ProviderAnalytics({ usage, providerId, connection, error, live }: { usage: ProviderUsage | undefined; providerId: string; connection?: ProviderAccess["connection"]; error?: string; live: boolean }) {
  useNow(live && !!usage?.providers.find(p => p.id === providerId)?.limits);
  const view = providerView(usage, providerId, Date.now(), connection);
  const plan = view.plan && (
    <>
      <div class="usage-line">
        <strong>Using ChatGPT plan</strong>
        <span class="sub"><a class="link" href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">Manage usage</a></span>
      </div>
      {view.plan.limit && <p class="warn-text" role="status">{view.plan.limit === "workspace"
        ? "Workspace limit reached. Contact your workspace admin." : "ChatGPT reported a plan or app limit. Check usage for details."}</p>}
      {view.plan.windows.length ? <>
        <div class="usage-head">Reported quotas · {view.seen}</div>
        <QuotaRows windows={view.plan.windows} />
      </> : <p class="sub">Check ChatGPT for weekly and 5-hour limits where applicable.</p>}
    </>
  );
  if (!usage) return <div class="usage">{plan}<p class="sub" role="status">{error ? `Analytics unavailable: ${error}` : live ? "Loading analytics…" : "Analytics unavailable offline."}</p></div>;
  return (
    <div class="usage">
      {plan}
      {view.quota && (
        <>
          <div class="usage-head">{view.quota.source} · {view.quota.seen}</div>
          <QuotaRows windows={view.quota.windows} />
          {view.quota.reason && <p class="sub" role="status">{view.quota.reason}</p>}
        </>
      )}
      {((!view.quota && !view.plan) || view.windows.length > 0 || view.other.length > 0) && (
        <div class="usage-head">Provider limits{view.seen && ` · ${view.seen}`}{view.status !== undefined && view.status >= 400 && ` · response ${view.status}`}</div>
      )}
      {view.empty && <p class="sub">{view.empty}</p>}
      <QuotaRows windows={view.windows} />
      {view.other.length > 0 && (
        <>
          <div class="usage-head">Unrecognized rate limit headers</div>
          <ul class="usage-other">{view.other.map(header => <li key={header.name}><code>{header.name}</code> : {header.value}</li>)}</ul>
        </>
      )}
      <div class="usage-head">Usage since engine startup</div>
      {view.models.length ? (
        <table class="ctx-rows">
          <thead><tr><th scope="col">Model</th><td class="sub">Calls</td><td class="sub">Input</td><td class="sub">Cached input</td><td class="sub">Output</td></tr></thead>
          <tbody>
            {view.models.map(model => (
              <tr key={model.model}><th scope="row">{model.model}</th><td class="sub">{model.calls}</td><td>{model.input}</td><td class="sub">{model.cache}</td><td>{model.output}</td></tr>
            ))}
          </tbody>
        </table>
      ) : <p class="sub">No calls to this provider since engine startup.</p>}
      {error && <p class="sub" role="status">Last read denied: {error}</p>}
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
  // Actualise les échéances locales, sans relancer la lecture du fournisseur.
  const timed = state.providerUsage?.providers.find(p => p.id === "openai")?.limits?.windows.some(w => w.resetsAt);
  useNow(live && model.startsWith("openai/") && !!timed);
  if (!state.session || !model.includes("/")) return null;
  const providerId = model.slice(0, model.indexOf("/"));
  const provider = state.settings?.providers.find(provider => provider.id === providerId);
  const name = provider?.name ?? providerId;
  return (
    <div class="ctx ctx-next">
      <button class={`chip ctx-toggle ${shown ? "on" : ""}`} aria-expanded={shown} title="Provider quotas and usage"
        onClick={() => setShown(!shown)}>{providerChip(providerView(state.providerUsage, providerId, Date.now(), provider?.connection), name)}</button>
      {shown && (
        <section class="ctx-panel" aria-label={`Provider ${name}`}>
          <div class="ctx-head">
            <span class="ctx-title">{name}</span>
            <span class="grow" />
            <button class="link" onClick={() => setShown(false)}>Close</button>
          </div>
          <div class="ctx-body">
            <ProviderAnalytics usage={state.providerUsage} providerId={providerId} connection={provider?.connection} error={usage.error} live={live} />
            <p class="sub">Limits come from previous response headers.{providerId === "opencode-go" && " The engine also checks the provider’s usage endpoint at most once per minute."}</p>
          </div>
        </section>
      )}
    </div>
  );
}
