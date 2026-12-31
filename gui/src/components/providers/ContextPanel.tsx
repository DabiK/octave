import { useEffect, useRef } from "preact/hooks";
import { PART_UNIT, compactionChoices, contextRows, formatPercent, formatTokens, gaugeLabel } from "../../lib/context.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { BudgetControls } from "./BudgetControls.tsx";
import { useRequest } from "../../hooks/use-request.ts";

/** Choix du seuil de compactage automatique : le seuil d'origine, puis des paliers sous lui. */
export function CompactSelect({ id, value, automatic, origin, disabled, onChange }: {
  id: string; value: number | undefined; automatic: number; origin: string; disabled?: boolean; onChange(compactAt: number): void;
}) {
  return (
    <select id={id} class="chip select" value={String(value ?? 0)} disabled={disabled} onChange={event => onChange(Number(event.currentTarget.value))}>
      <option value="0">{origin}</option>
      {compactionChoices(automatic, value).map(step => (
        <option key={step} value={String(step)}>{formatTokens(step)}{step > automatic ? ` (capped at ${formatTokens(automatic)})` : ""}</option>
      ))}
    </select>
  );
}

const RING = 18;
/** Contexte occupé, sur un anneau de dix-huit points. */
function Ring({ percent }: { percent: number | undefined }) {
  if (percent === undefined) return null;
  const lit = Math.min(RING, Math.ceil(percent / 100 * RING)), dots = (count: number) => `${"0 1 ".repeat(count)}0 ${RING - count}`;
  return (
    <svg class="ctx-ring" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="7.6" pathLength={RING} stroke-dasharray="0 1" />
      {lit > 0 && <circle cx="10" cy="10" r="7.6" pathLength={RING} stroke-dasharray={dots(lit)} transform="rotate(-90 10 10)" />}
    </svg>
  );
}

/** Indicateur de contexte de la zone de saisie. Un clic ouvre la répartition du contexte du principal et le seuil du compactage automatique. */
export function ContextGauge({ state, client, live, shown, setShown }: { state: AppState; client: EngineClient; live: boolean; shown: boolean; setShown(shown: boolean): void }) {
  const read = useRequest(client), change = useRequest(client);
  const session = state.session, budget = state.settings?.budget, policy = state.settings?.compaction;
  const gauge = session?.gauge, context = state.context;
  const turn = session?.activity === "turn";
  // Une seule lecture en vol. Relue à l'ouverture, puis à chaque nouvelle mesure du journal et à chaque changement d'activité.
  const inFlight = useRef(false);
  useEffect(() => {
    if (!shown || !live || inFlight.current) return;
    inFlight.current = true;
    void read.run({ type: "context" }).finally(() => { inFlight.current = false; });
  }, [shown, live, gauge?.tokens, session?.id, session?.activity, budget?.model, budget?.window, budget?.compactAt, policy?.compactAt]);
  useEffect(() => {
    if (!shown) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setShown(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [shown]);
  if (!session) return <span class="meta push" />;
  const total = context ?? gauge, view = context && contextRows(context);
  const threshold = budget ? (budget.enabled ? budget.compactAt : undefined) : context?.compaction.compactAt ?? policy?.compactAt;
  return (
    <div class="ctx">
      <button class={`chip ctx-toggle ${shown ? "on" : ""}`} aria-expanded={shown} title="Context sent to the model" onClick={() => setShown(!shown)}><Ring percent={gauge?.percent ?? session.contextPercent} />{gaugeLabel({ gauge, contextPercent: session.contextPercent })}</button>
      {shown && (
        <section class="ctx-panel" aria-label="Main agent context">
          <div class="ctx-head">
            <span class="ctx-title">Context</span>
            <span class="grow" />
            <button class="link" onClick={() => setShown(false)}>Close</button>
          </div>
          <div class="ctx-body">
            {total ? (
              <div class="ctx-total">
                <span>{formatTokens(total.tokens)} / {formatTokens(total.window)} tokens · {formatPercent(total.percent)}</span>
                <span class="sub">{total.source === "usage" ? "measured by provider" : "estimated"}</span>
              </div>
            ) : <div class="sub">{read.error ? "" : live ? "Loading context…" : "Context unavailable offline."}</div>}
            {view && context && (
              <>
                <div class="ctx-bar" role="img" aria-label={`${formatPercent(context.percent)} of the context window used`}>
                  {view.rows.map(row => <span key={row.id} class={`ctx-seg ctx-${row.id}`} style={{ width: `${Math.min(100, row.tokens / context.window * 100)}%` }} />)}
                  {threshold !== undefined && threshold < context.window && <span class="ctx-mark" style={{ left: `${threshold / context.window * 100}%` }} title={`Auto-compact at ${formatTokens(threshold)}`} />}
                </div>
                <table class="ctx-rows">
                  <tbody>
                    {view.rows.map(row => (
                      <tr key={row.id}>
                        <th scope="row"><span class={`ctx-swatch ctx-${row.id}`} aria-hidden="true" />{row.label}</th>
                        <td class="sub">{row.id === "system" ? "" : `${row.count.toLocaleString("en-US")} ${PART_UNIT[row.id][row.count !== 1 ? 1 : 0]}`}</td>
                        <td>≈ {formatTokens(row.tokens)}</td>
                        <td class="sub">{formatPercent(row.percent)}</td>
                      </tr>
                    ))}
                    <tr>
                      <th scope="row"><span class="ctx-swatch ctx-free" aria-hidden="true" />Free space</th>
                      <td />
                      <td>{formatTokens(view.free)}</td>
                      <td class="sub">{formatPercent(view.freePercent)}</td>
                    </tr>
                  </tbody>
                </table>
                <p class="sub">{view.note} Items added by the host at each call (environment, notices) are not shown separately.</p>
                {Boolean(context.compaction.compacted) && <p class="sub">{context.compaction.compacted!.toLocaleString("en-US")} {context.compaction.compacted! > 1 ? "earlier messages are replaced" : "earlier message is replaced"} by the compaction summary.</p>}
              </>
            )}
            {read.error && <p class="sub" role="status">Breakdown unavailable: {read.error}</p>}
            {budget && (
              <>
                <div class="sub">For this session only. Change the default in Settings.{turn && " Editable when the turn ends."}</div>
                <BudgetControls key={`${session.id}:${budget.model}:${budget.source}`} budget={budget} disabled={!live || turn || change.busy}
                  save={choice => change.run({ type: "configure", ...choice })} />
              </>
            )}
          </div>
          {!budget && <div class="ctx-foot">
            {policy?.enabled && policy.automatic !== undefined ? (
              <>
                <label class="grow-wide" for="contexte-seuil">Auto-compact at</label>
                <CompactSelect id="contexte-seuil" value={policy.chosen} automatic={policy.automatic} origin={`Original threshold · ${formatTokens(policy.automatic)}`}
                  disabled={!live || turn || change.busy} onChange={compactAt => change.run({ type: "configure", compactAt })} />
                <span class="sub ctx-wide">{turn ? "Editable when the turn ends." : "For this session only. Change the default in Settings."}</span>
              </>
            ) : policy || context ? (
              <span class="sub">{(policy ?? context!.compaction).enabled ? "This engine does not support adjusting the auto-compaction threshold."
                : "Compaction is off for this session (--compaction off). There is no automatic threshold to set."}</span>
            ) : <span class="sub">This engine does not report its auto-compaction setting.</span>}
          </div>}
          {change.error && <div class="ctx-foot sub bad-text" role="alert">{change.error}</div>}
        </section>
      )}
    </div>
  );
}
