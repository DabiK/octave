import { useEffect, useState } from "preact/hooks";
import { useNow } from "../../hooks/index.ts";
import type { AppState, Cell } from "../../store/state.ts";
import { CellCode, CellOutput, cellState } from "../../components/thread/CellParts.tsx";

interface Props {
  state: AppState;
  agentId: string;
  selected: number | undefined;
  onAgent(agentId: string): void;
  onSelect(cell?: number): void;
}

export function Cells({ state, agentId, selected, onAgent, onSelect }: Props) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  // Les cellules d'amorçage ne portent aucun numéro visible. Leur sélection reste locale à la liste.
  const [host, setHost] = useState<string>();
  const [copied, setCopied] = useState(false);
  const all = state.cellOrder.map(key => state.cells[key]!).filter(Boolean);
  const now = useNow(all.some(cell => cell.status === "running"));
  const ofAgent = agentId ? all.filter(cell => cell.agentId === agentId) : all;
  const errors = ofAgent.filter(cell => cell.status === "error").length;
  const shown = (errorsOnly ? ofAgent.filter(cell => cell.status === "error") : ofAgent).toReversed();
  const numbered = selected === undefined ? undefined : ofAgent.find(cell => cell.number === selected);
  const current: Cell | undefined = selected !== undefined ? numbered : shown.find(cell => cell.key === host) ?? shown[0];
  useEffect(() => {
    // Précédent peut rouvrir une cellule masquée par le filtre.
    if (numbered && numbered.status !== "error") setErrorsOnly(false);
    if (selected !== undefined) setHost(undefined);
  }, [selected, numbered?.status]);
  const filterErrors = () => {
    if (!errorsOnly && numbered && numbered.status !== "error") onSelect();
    setErrorsOnly(!errorsOnly);
  };
  const select = (cell: Cell) => {
    setHost(cell.host ? cell.key : undefined);
    onSelect(cell.host ? undefined : cell.number);
  };
  const name = (id: string) => state.agents[id]?.name ?? id;
  const copy = (code: string) => {
    void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => setCopied(false));
  };
  return (
    <div class="cells">
      <section class="cell-list" aria-label="Liste des cellules">
        <div class="chips pad-bottom">
          <label class="sr-only" for="filtre-agent">Agent</label>
          <select id="filtre-agent" class="chip select" value={agentId} onChange={event => onAgent(event.currentTarget.value)}>
            <option value="">Tous les agents</option>
            {state.agentOrder.map(id => <option key={id} value={id}>{name(id)}</option>)}
          </select>
          <button class={`chip ${errorsOnly ? "on" : ""}`} aria-pressed={errorsOnly} onClick={filterErrors}>Erreurs · {errors}</button>
        </div>
        {shown.length === 0 && (
          <div class="empty left">
            <div>{all.length === 0 ? "Aucune cellule exécutée dans cette session" : "Aucune cellule pour ce filtre"}</div>
            {all.length === 0 && <div class="sub">Les cellules Python de la session et de ses agents apparaîtront ici.</div>}
          </div>
        )}
        {shown.map(cell => (
          <button key={cell.key} class={`cell-row ${cell.key === current?.key ? "on" : ""}`} aria-current={cell.key === current?.key ? "true" : undefined} onClick={() => select(cell)}>
            <span class="cell-number">{cell.number || "–"}</span>
            <span class="cell-name">
              <span class="ellipsis">{cell.label || (cell.host ? "cellule de l’hôte (amorçage)" : "cellule sans étiquette")}</span>
              <span class="sub">{name(cell.agentId)}</span>
            </span>
            <span class={`cell-state ${cell.status === "error" ? "bad-text" : cell.status === "running" ? "strong" : ""}`}>{cellState(cell)}</span>
          </button>
        ))}
      </section>
      <section class="cell-detail" aria-label="Détail de la cellule">
        {!current ? <div class="empty"><div>Aucune cellule sélectionnée</div></div> : (
          <>
            <div class="detail-head">
              <span class="detail-title">{current.host ? "Cellule de l’hôte (amorçage)" : `Cellule ${current.number}${current.label ? ` · ${current.label}` : ""}`}</span>
              <span class="chip static">{name(current.agentId)}</span>
              <span class={`chip static ${current.status === "error" ? "bad-text" : current.status === "running" ? "strong" : ""}`}>{cellState(current, now)}</span>
              <div class="grow" />
              <button class="btn" disabled={current.code === undefined} onClick={() => copy(current.code ?? "")}>{copied ? "Code copié" : "Copier le code"}</button>
            </div>
            <div>
              <div class="label">Code</div>
              <CellCode cell={current} />
            </div>
            <div>
              <div class="label">Sortie</div>
              <CellOutput key={current.key} cell={current} />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
