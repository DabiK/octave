import { useEffect, useState } from "preact/hooks";
import type { AppState, Cell } from "../../store/state.ts";
import type { EngineClient } from "../../protocol/client.ts";
import { BackgroundButton, CellCode, CellOutput, CellDuration, cellState } from "../../components/thread/CellParts.tsx";

interface Props {
  client?: EngineClient;
  state: AppState;
  agentId: string;
  selected: number | undefined;
  onAgent(agentId: string): void;
  onSelect(cell?: number): void;
}

export function Cells({ client, state, agentId, selected, onAgent, onSelect }: Props) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  // Les cellules d'amorçage ne portent aucun numéro visible. Leur sélection reste locale à la liste.
  const [host, setHost] = useState<string>();
  const [copied, setCopied] = useState(false);
  const all = state.cellOrder.map(key => state.cells[key]!).filter(Boolean);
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
      <section class="cell-list" aria-label="Cell list">
        <div class="chips pad-bottom">
          <label class="sr-only" for="filtre-agent">Agent</label>
          <select id="filtre-agent" class="chip select" value={agentId} onChange={event => onAgent(event.currentTarget.value)}>
            <option value="">All agents</option>
            {state.agentOrder.map(id => <option key={id} value={id}>{name(id)}</option>)}
          </select>
          <button class={`chip ${errorsOnly ? "on" : ""}`} aria-pressed={errorsOnly} onClick={filterErrors}>Errors · {errors}</button>
        </div>
        {shown.length === 0 && (
          <div class="empty left">
            <div>{all.length === 0 ? "No cells have run in this session" : "No cells match this filter"}</div>
            {all.length === 0 && <div class="sub">Python cells from this session and its agents will appear here.</div>}
          </div>
        )}
        {shown.map(cell => (
          <button key={cell.key} class={`cell-row ${cell.key === current?.key ? "on" : ""}`} aria-current={cell.key === current?.key ? "true" : undefined} onClick={() => select(cell)}>
            <span class="cell-number">{cell.number || "–"}</span>
            <span class="cell-name">
              <span class="ellipsis">{cell.label || (cell.host ? "host cell (bootstrap)" : "unlabeled cell")}</span>
              <span class="sub">{name(cell.agentId)}</span>
            </span>
            <span class={`cell-state ${cell.status === "error" ? "bad-text" : cell.status === "running" ? "strong" : ""}`}>{cellState(cell)}</span>
          </button>
        ))}
      </section>
      <section class="cell-detail" aria-label="Cell details">
        {!current ? <div class="empty"><div>No cell selected</div></div> : (
          <>
            <div class="detail-head">
              <span class="detail-title">{current.host ? "Host cell (bootstrap)" : `Cell ${current.number}${current.label ? ` · ${current.label}` : ""}`}</span>
              <span class="chip static">{name(current.agentId)}</span>
              <span class={`chip static ${current.status === "error" ? "bad-text" : current.status === "running" ? "strong" : ""}`}><CellDuration cell={current} /></span>
              <div class="grow" />
              <BackgroundButton key={current.key} cell={current} client={client} />
              <button class="btn" disabled={current.code === undefined} onClick={() => copy(current.code ?? "")}>{copied ? "Code copied" : "Copy code"}</button>
            </div>
            <div>
              <div class="label">Code</div>
              <CellCode cell={current} />
            </div>
            <div>
              <div class="label">Output</div>
              <CellOutput key={current.key} cell={current} />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
