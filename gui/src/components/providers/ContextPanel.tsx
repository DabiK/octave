import { useEffect, useRef } from "preact/hooks";
import { PART_UNIT, compactionChoices, contextRows, formatPercent, formatTokens, gaugeLabel } from "../../lib/context.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../hooks/use-request.ts";

/** Choix du seuil de compactage automatique : le seuil d'origine, puis des paliers sous lui. */
export function CompactSelect({ id, value, automatic, origin, disabled, onChange }: {
  id: string; value: number | undefined; automatic: number; origin: string; disabled?: boolean; onChange(compactAt: number): void;
}) {
  return (
    <select id={id} class="chip select" value={String(value ?? 0)} disabled={disabled} onChange={event => onChange(Number(event.currentTarget.value))}>
      <option value="0">{origin}</option>
      {compactionChoices(automatic, value).map(step => (
        <option key={step} value={String(step)}>{formatTokens(step)}{step > automatic ? ` (borné à ${formatTokens(automatic)})` : ""}</option>
      ))}
    </select>
  );
}

/** Indicateur de contexte de la zone de saisie. Un clic ouvre la répartition du contexte du principal et le seuil du compactage automatique. */
export function ContextGauge({ state, client, live, shown, setShown }: { state: AppState; client: EngineClient; live: boolean; shown: boolean; setShown(shown: boolean): void }) {
  const read = useRequest(client), change = useRequest(client);
  const session = state.session, gauge = session?.gauge, context = state.context, policy = state.settings?.compaction;
  const turn = session?.activity === "turn";
  // Une seule lecture en vol. Relue à l'ouverture, puis à chaque nouvelle mesure du journal et à chaque changement d'activité.
  const inFlight = useRef(false);
  useEffect(() => {
    if (!shown || !live || inFlight.current) return;
    inFlight.current = true;
    void read.run({ type: "context" }).finally(() => { inFlight.current = false; });
  }, [shown, live, gauge?.tokens, session?.activity, policy?.compactAt]);
  useEffect(() => {
    if (!shown) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setShown(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [shown]);
  if (!session) return <span class="meta push" />;
  const total = context ?? gauge, view = context && contextRows(context);
  const threshold = context?.compaction.compactAt ?? policy?.compactAt;
  return (
    <div class="ctx">
      <button class={`chip ctx-toggle ${shown ? "on" : ""}`} aria-expanded={shown} title="Contexte envoyé au modèle" onClick={() => setShown(!shown)}>{gaugeLabel(session)}</button>
      {shown && (
        <section class="ctx-panel" aria-label="Contexte du principal">
          <div class="ctx-head">
            <span class="ctx-title">Contexte</span>
            <span class="grow" />
            <button class="link" onClick={() => setShown(false)}>Fermer</button>
          </div>
          <div class="ctx-body">
            {total ? (
              <div class="ctx-total">
                <span>{formatTokens(total.tokens)} / {formatTokens(total.window)} jetons · {formatPercent(total.percent)}</span>
                <span class="sub">{total.source === "usage" ? "mesuré par le fournisseur" : "estimé"}</span>
              </div>
            ) : <div class="sub">{read.error ? "" : live ? "Lecture du contexte…" : "Contexte illisible hors ligne."}</div>}
            {view && context && (
              <>
                <div class="ctx-bar" role="img" aria-label={`${formatPercent(context.percent)} de la fenêtre utilisés`}>
                  {view.rows.map(row => <span key={row.id} class={`ctx-seg ctx-${row.id}`} style={{ width: `${Math.min(100, row.tokens / context.window * 100)}%` }} />)}
                  {threshold !== undefined && threshold < context.window && <span class="ctx-mark" style={{ left: `${threshold / context.window * 100}%` }} title={`Compactage automatique à ${formatTokens(threshold)}`} />}
                </div>
                <table class="ctx-rows">
                  <tbody>
                    {view.rows.map(row => (
                      <tr key={row.id}>
                        <th scope="row"><span class={`ctx-swatch ctx-${row.id}`} aria-hidden="true" />{row.label}</th>
                        <td class="sub">{row.id === "system" ? "" : `${row.count.toLocaleString("fr-FR")} ${PART_UNIT[row.id][row.count > 1 ? 1 : 0]}`}</td>
                        <td>≈ {formatTokens(row.tokens)}</td>
                        <td class="sub">{formatPercent(row.percent)}</td>
                      </tr>
                    ))}
                    <tr>
                      <th scope="row"><span class="ctx-swatch ctx-free" aria-hidden="true" />Espace libre</th>
                      <td />
                      <td>{formatTokens(view.free)}</td>
                      <td class="sub">{formatPercent(view.freePercent)}</td>
                    </tr>
                  </tbody>
                </table>
                <p class="sub">{view.note} Ce que l’hôte ajoute à chaque appel (environnement, avis) n’est pas détaillé.</p>
                {Boolean(context.compaction.compacted) && <p class="sub">{context.compaction.compacted!.toLocaleString("fr-FR")} {context.compaction.compacted! > 1 ? "anciens messages sont remplacés" : "ancien message est remplacé"} par le résumé de compaction.</p>}
              </>
            )}
            {read.error && <p class="sub" role="status">Répartition indisponible : {read.error}</p>}
          </div>
          <div class="ctx-foot">
            {policy?.enabled && policy.automatic !== undefined ? (
              <>
                <label class="grow-wide" for="contexte-seuil">Compactage automatique à</label>
                <CompactSelect id="contexte-seuil" value={policy.chosen} automatic={policy.automatic} origin={`Seuil d’origine · ${formatTokens(policy.automatic)}`}
                  disabled={!live || turn || change.busy} onChange={compactAt => change.run({ type: "configure", compactAt })} />
                <span class="sub ctx-wide">{turn ? "Modifiable à la fin du tour." : "Pour cette session. Le réglage par défaut est dans les réglages."}</span>
              </>
            ) : policy || context ? (
              <span class="sub">{(policy ?? context!.compaction).enabled ? "Ce moteur ne permet pas de régler le seuil du compactage automatique."
                : "Compaction désactivée pour cette session (--compaction off) : le contexte n’est jamais compacté automatiquement, il n’y a pas de seuil à régler."}</span>
            ) : <span class="sub">Ce moteur ne publie pas le réglage du compactage automatique.</span>}
            {change.error && <span class="sub bad-text ctx-wide" role="alert">{change.error}</span>}
          </div>
        </section>
      )}
    </div>
  );
}
