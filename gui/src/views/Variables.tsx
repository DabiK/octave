import { useEffect, useState } from "preact/hooks";
import type { EngineClient } from "../protocol/client.ts";
import type { AppState } from "../store/state.ts";
import { OPAQUE_TYPE, sizeOf } from "../format.ts";
import { useRequest } from "./Providers.tsx";


/** Variables du Python d'un agent, lues au repos par une cellule interne du moteur, sans appel au modèle. */
export function Variables({ state, client, live, agentId, onAgent }: {
  state: AppState; client: EngineClient; live: boolean; agentId: string; onAgent(agentId: string): void;
}) {
  const list = useRequest(client), detail = useRequest(client);
  const [copied, setCopied] = useState(false);
  const [objects, setObjects] = useState(false);
  const turn = state.session?.activity === "turn";
  const ready = live && !turn && state.session?.activity !== "closed";
  const snapshot = state.variables[agentId];
  const shown = state.variable?.agentId === agentId ? state.variable.value : undefined;
  const name = (id: string) => state.agents[id]?.name ?? id;
  // Relecture à l'ouverture, au changement d'agent et à chaque retour au repos.
  useEffect(() => { if (ready) void list.run({ type: "variables", agentId }); }, [agentId, ready]);
  const open = (variable: string, path: number[] = [], offset = 0) => detail.run({ type: "variable", agentId, name: variable, path, offset });
  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => setCopied(false));
  };
  const count = snapshot ? snapshot.variables.length + snapshot.omitted : 0;
  // Les objets (dont les outils qu'Octave place dans chaque Python) n'ont ni aperçu ni détail : repliés par défaut.
  const opaque = snapshot?.variables.filter(row => row.type === OPAQUE_TYPE).length ?? 0;
  const rows = snapshot?.variables.filter(row => objects || row.type !== OPAQUE_TYPE) ?? [];
  return (
    <div class="cells">
      <section class="cell-list wide" aria-label="Variables Python">
        <div class="chips pad-bottom">
          <label class="sub" for="python-de">Python de :</label>
          <select id="python-de" class="chip select" value={agentId} onChange={event => onAgent(event.currentTarget.value)}>
            {state.agentOrder.map(id => <option key={id} value={id}>{name(id)}</option>)}
          </select>
          <button class="chip" disabled={!ready || list.busy} onClick={() => list.run({ type: "variables", agentId })}>{list.busy ? "Lecture…" : "Relire"}</button>
          {opaque > 0 && <button class={`chip ${objects ? "on" : ""}`} aria-pressed={objects} title="Modules, fonctions, classes et outils d’Octave : le moteur n’en lit que le nom."
            onClick={() => setObjects(!objects)}>Objets · {opaque}</button>}
        </div>
        <div class="sub pad-bottom">
          {!live ? "Hors ligne : la dernière lecture reste affichée."
            : turn ? "Inspection disponible au repos, après la réponse."
            : snapshot?.closed ? `Python fermé · aperçu enregistré à sa fermeture · ${count} nom${count > 1 ? "s" : ""}`
            : snapshot ? `${count} nom${count > 1 ? "s" : ""} · inspection locale, sans appel au modèle` : ""}
        </div>
        {list.error && <div class="sub bad-text pad-bottom" role="alert">{list.error}</div>}
        {snapshot && rows.length === 0 && <div class="empty left"><div>{opaque ? "Aucune valeur de données dans ce Python" : "Aucune variable dans ce Python"}</div>
          <div class="sub">{opaque ? `${opaque} objet${opaque > 1 ? "s" : ""} (modules, fonctions, outils d’Octave) masqué${opaque > 1 ? "s" : ""}. ` : ""}Les noms qui commencent par « _ » ne sont pas listés.</div></div>}
        {rows.length > 0 && (
          <table class="table">
            <thead><tr><th scope="col">Nom</th><th scope="col">Type</th><th scope="col">Taille</th><th scope="col">Aperçu</th></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.name}-${index}`} class={shown?.name === row.name ? "on" : ""}>
                  {/* Un nom coupé par le moteur (au-delà de 80 caractères) ne désigne plus la variable : pas de détail. */}
                  <th scope="row">{snapshot!.closed || row.type === OPAQUE_TYPE || (row.name.length > 80 && row.name.endsWith("…")) ? <span class="mono">{row.name}</span>
                    : <button class="link mono" disabled={!ready || list.busy || detail.busy} onClick={() => open(row.name)}>{row.name}</button>}</th>
                  <td>{row.type}</td>
                  <td class="muted">{sizeOf(row.type, row.preview)}</td>
                  <td class="mono ellipsis preview">{row.preview}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {snapshot && snapshot.omitted > 0 && <div class="sub pad-top">{snapshot.omitted} autre{snapshot.omitted > 1 ? "s" : ""} nom{snapshot.omitted > 1 ? "s" : ""} non listé{snapshot.omitted > 1 ? "s" : ""} : l’aperçu est borné.</div>}
      </section>
      <section class="cell-detail" aria-label="Détail de la variable">
        {detail.error && <div class="sub bad-text" role="alert">{detail.error}</div>}
        {!shown ? <div class="empty"><div>Aucune variable ouverte</div><div class="sub">{snapshot?.closed ? "Le détail n’est plus lisible une fois le Python fermé." : "Choisis un nom pour lire son contenu."}</div></div> : (
          <>
            <div class="detail-head">
              <span class="detail-title mono">{shown.name}{shown.path.map(index => `[${index}]`).join("")}</span>
              <span class="chip static">{shown.type}{sizeOf(shown.type, shown.preview) ? ` · ${sizeOf(shown.type, shown.preview)}` : shown.total ? ` · ${shown.total} caractères` : ""}</span>
              <div class="grow" />
              {shown.path.length > 0 && <button class="btn" disabled={!ready || detail.busy} onClick={() => open(shown.name, shown.path.slice(0, -1))}>Remonter</button>}
              <button class="btn" title={shown.next !== null || shown.offset > 0 ? "Copie la tranche affichée" : undefined} onClick={() => copy(shown.text ?? shown.preview)}>{copied ? "Copié" : "Copier"}</button>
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
                        <td>{child.type}</td>
                        <td class="mono ellipsis preview">{child.preview}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            <div class="chips pad-top">
              {shown.offset > 0 && <button class="chip" disabled={!ready || detail.busy} onClick={() => open(shown.name, shown.path, Math.max(0, shown.offset - (shown.text !== undefined ? 1000 : 25)))}>Précédent</button>}
              {shown.next !== null && <button class="chip" disabled={!ready || detail.busy} onClick={() => open(shown.name, shown.path, shown.next!)}>Suite</button>}
              {shown.omitted > 0 && <span class="sub">{shown.omitted} éléments au-delà de la limite de lecture.</span>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
