import { useEffect, useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { countOf, isOpaqueType, OPAQUE_TYPE, sizeOf } from "../../lib/format.ts";
import { pileWidth } from "../../particles/motion.ts";
import { useRequest } from "../../hooks/use-request.ts";
import { DetailResizer } from "../../components/layout/DetailResizer.tsx";
import type { DetailWidthControl } from "../../preferences/detail-width.ts";


const clock = (at: string) => { const date = new Date(at); return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("en-US"); };

/** Taille en points, sous le nombre qui la dit. Trois points passeraient pour un texte coupé : rien sous dix éléments. */
const Pile = ({ count = 0 }: { count?: number }) => count >= 10 ? <span class="pile" aria-hidden="true" style={{ width: `${pileWidth(count)}px` }} /> : null;

/**
 * Variables du Python d'un agent, lues par une cellule interne du moteur, sans appel au modèle : à la demande au repos,
 * et pendant un tour à la fin de chaque cellule tant que cette vue est ouverte (abonnement `watch_variables`).
 */
export function Variables({ state, client, live, agentId, onAgent, detailWidth }: {
  state: AppState; client: EngineClient; live: boolean; agentId: string; onAgent(agentId: string): void; detailWidth?: DetailWidthControl;
}) {
  const list = useRequest(client), detail = useRequest(client);
  const [copied, setCopied] = useState(false);
  const [objects, setObjects] = useState(false);
  const [watching, setWatching] = useState(false);
  const turn = state.session?.activity === "turn";
  const ready = live && !turn && state.session?.activity !== "closed";
  const snapshot = state.variables[agentId];
  const shown = state.variable?.agentId === agentId ? state.variable.value : undefined;
  const name = (id: string) => state.agents[id]?.name ?? id;
  // Relecture à l'ouverture, au changement d'agent et à chaque retour au repos.
  useEffect(() => { if (ready) void list.run({ type: "variables", agentId }); }, [agentId, ready]);
  // Abonnement tant que la vue est ouverte, repris après une reconnexion. Un moteur qui ne le connaît pas le refuse : la vue reste « au repos ».
  useEffect(() => {
    if (!live) return;
    let current = true;
    void client.request({ type: "watch_variables", agentId, on: true }).then(outcome => { if (current) setWatching(outcome.ok); });
    return () => { current = false; setWatching(false); void client.request({ type: "watch_variables", agentId, on: false }); };
  }, [agentId, live]);
  const pushed = state.liveVariables[agentId];
  const open = (variable: string, path: number[] = [], offset = 0) => detail.run({ type: "variable", agentId, name: variable, path, offset });
  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => setCopied(false));
  };
  const count = snapshot ? snapshot.variables.length + snapshot.omitted : 0;
  // Les objets (dont les outils qu'Octave place dans chaque Python) n'ont ni aperçu ni détail : repliés par défaut.
  const opaque = snapshot?.variables.filter(row => isOpaqueType(row.type)).length ?? 0;
  const rows = snapshot?.variables.filter(row => objects || !isOpaqueType(row.type)) ?? [];
  // Repères des seules lignes affichées, pendant le tour qui les a produits.
  const changed = new Set(turn && pushed ? rows.map(row => row.name).filter(name => pushed.changed.includes(name)) : []);
  return (
    <div class="cells">
      <section class="cell-list wide" aria-label="Python variables">
        <div class="chips pad-bottom">
          <label class="sub" for="python-de">Python for:</label>
          <select id="python-de" class="chip select" value={agentId} onChange={event => onAgent(event.currentTarget.value)}>
            {state.agentOrder.map(id => <option key={id} value={id}>{name(id)}</option>)}
          </select>
          <button class="chip" disabled={!ready || list.busy} onClick={() => list.run({ type: "variables", agentId })}>{list.busy ? "Loading…" : "Refresh"}</button>
          {opaque > 0 && <button class={`chip ${objects ? "on" : ""}`} aria-pressed={objects} title="The engine only reads the names of modules, functions, classes and Octave tools."
            onClick={() => setObjects(!objects)}>Objects · {opaque}</button>}
        </div>
        <div class="sub pad-bottom">
          {!live ? "Offline. Showing the last available data."
            : turn && watching && pushed && snapshot ? `Live after each cell · snapshot at ${clock(snapshot.at)} · ${count} name${count !== 1 ? "s" : ""}${changed.size ? ` · ${changed.size} new or changed` : ""}`
            : turn && watching ? `Live after each cell · waiting for the next cell${snapshot ? ". Showing an earlier snapshot" : ""}.`
            : turn ? "Inspect variables when the agent is idle after its response."
            : snapshot?.closed ? `Python closed · preview saved at shutdown · ${count} name${count !== 1 ? "s" : ""}`
            : snapshot ? `${count} name${count !== 1 ? "s" : ""} · local inspection, no model call` : ""}
        </div>
        {list.error && <div class="sub bad-text pad-bottom" role="alert">{list.error}</div>}
        {snapshot && rows.length === 0 && <div class="empty left"><div>{opaque ? "No data values in this Python kernel" : "No variables in this Python kernel"}</div>
          <div class="sub">{opaque ? `${opaque} object${opaque > 1 ? "s" : ""} (modules, functions, Octave tools) hidden. ` : ""}Names starting with “_” are not listed.</div></div>}
        {rows.length > 0 && (
          <table class="table">
            <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Size</th><th scope="col">Preview</th></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.name}-${index}`} class={shown?.name === row.name ? "on" : ""}>
                  {/* Un nom coupé par le moteur (au-delà de 80 caractères) ne désigne plus la variable : pas de détail. */}
                  <th scope="row">{changed.has(row.name) && <span class="dot run changed-mark" role="img" aria-label="New or changed" title="New or changed since the previous snapshot" />}{snapshot!.closed || isOpaqueType(row.type) || (row.name.length > 80 && row.name.endsWith("…")) ? <span class="mono">{row.name}</span>
                    : <button class="link mono" disabled={!ready || list.busy || detail.busy} onClick={() => open(row.name)}>{row.name}</button>}</th>
                  <td>{isOpaqueType(row.type) ? OPAQUE_TYPE : row.type}</td>
                  <td class="muted">{sizeOf(row.type, row.preview)}<Pile count={countOf(row.preview)} /></td>
                  <td class="mono ellipsis preview">{row.preview}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {snapshot && snapshot.omitted > 0 && <div class="sub pad-top">{snapshot.omitted} additional name{snapshot.omitted > 1 ? "s" : ""} not listed. Preview size is limited.</div>}
      </section>
      {detailWidth && <DetailResizer control={detailWidth} />}
      <section class="cell-detail side" aria-label="Variable details">
        {detail.error && <div class="sub bad-text" role="alert">{detail.error}</div>}
        {!shown ? <div class="empty"><div>No variable open</div><div class="sub">{snapshot?.closed ? "Variable details are unavailable after the Python kernel closes."
          : turn ? "Variable contents can be inspected while idle. During a turn, Python is only free long enough to preview values between cells." : "Select a name to view its contents."}</div></div> : (
          <>
            {turn && <div class="sub pad-bottom">Contents read before this turn. Refresh when idle. Only the preview updates after each cell during a turn.</div>}
            <div class="detail-head">
              <span class="detail-title mono">{shown.name}{shown.path.map(index => `[${index}]`).join("")}</span>
              <span class="chip static">{shown.type}{sizeOf(shown.type, shown.preview) ? ` · ${sizeOf(shown.type, shown.preview)}` : shown.total ? ` · ${shown.total} characters` : ""}</span>
              <div class="grow" />
              {shown.path.length > 0 && <button class="btn" disabled={!ready || detail.busy} onClick={() => open(shown.name, shown.path.slice(0, -1))}>Go up</button>}
              <button class="btn" title={shown.next !== null || shown.offset > 0 ? "Copy the visible range" : undefined} onClick={() => copy(shown.text ?? shown.preview)}>{copied ? "Copied" : "Copy"}</button>
            </div>
            {shown.text !== undefined
              ? <pre class="code">{shown.text}</pre>
              : shown.children.length === 0 ? <pre class="code">{shown.preview}</pre> : (
                <table class="table">
                  <tbody>
                    {shown.children.map(child => (
                      <tr key={child.index}>
                        <th scope="row" class="mono">{child.expandable
                          ? <button class="link mono" disabled={!ready || detail.busy} onClick={() => open(shown.name, [...shown.path, child.index])}>{child.label}</button> : child.label}</th>
                        <td>{isOpaqueType(child.type) ? OPAQUE_TYPE : child.type}</td>
                        <td class="mono ellipsis preview">{child.preview}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            <div class="chips pad-top">
              {shown.offset > 0 && <button class="chip" disabled={!ready || detail.busy} onClick={() => open(shown.name, shown.path, Math.max(0, shown.offset - (shown.text !== undefined ? 1000 : 25)))}>Previous</button>}
              {shown.next !== null && <button class="chip" disabled={!ready || detail.busy} onClick={() => open(shown.name, shown.path, shown.next!)}>Next</button>}
              {shown.omitted > 0 && <span class="sub">{shown.omitted} items beyond the read limit.</span>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
