import type { EngineClient } from "../../protocol/client.ts";
import { useId, useState } from "preact/hooks";
import { useNow } from "../../hooks/index.ts";
import { elapsed, formatDuration } from "../../lib/format.ts";
import type { Cell } from "../../store/state.ts";
import { Highlighted } from "../content/Code.tsx";

const channelOrder = ["stdout", "result", "stderr", "erreur"];
const channelLabel = (channel: string) => channel === "erreur" ? "error" : channel;

/**
 * Attributs d'une ligne repliable (cellule, délégation) à partir d'un identifiant unique dans la page : l'en-tête commande
 * le corps déplié, et ce corps est un groupe nommé par l'en-tête. Un lecteur d'écran sait où il commence et à quoi il appartient.
 */
export function foldAttributes(id: string, open: boolean) {
  return {
    head: { id: `${id}-tete`, "aria-expanded": open, "aria-controls": open ? `${id}-corps` : undefined },
    body: { id: `${id}-corps`, role: "group" as const, "aria-labelledby": `${id}-tete` },
  };
}

/** État court d'une cellule : durée mesurée par le journal, ou son état tant qu'elle court ou a échoué. */
export function cellState(cell: Cell, now?: number): string {
  if (cell.status === "running") {
    const running = now === undefined ? undefined : elapsed(cell.startedAt, now);
    const label = cell.background ? "background" : cell.host ? "running" : "running · foreground";
    return running === undefined ? label : `${label} · ${formatDuration(running)}`;
  }
  const duration = elapsed(cell.startedAt, cell.endedAt);
  const text = duration === undefined ? "" : formatDuration(duration);
  if (cell.status === "error") return text ? `error · ${text}` : "error";
  if (cell.status === "wait_interrupted") return text ? `wait interrupted · ${text}` : "wait interrupted";
  if (cell.status === "interrupted") return text ? `interrupted · ${text}` : "interrupted";
  return text || "finished";
}

/** Seul le compteur de la cellule active avance chaque seconde. */
export function CellDuration({ cell }: { cell: Cell }) {
  const now = useNow(cell.status === "running");
  return <>{cellState(cell, now)}</>;
}

export function BackgroundButton({ cell, client }: { cell: Cell; client?: EngineClient }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const ready = !!client && !cell.host && !cell.background && cell.status === "running";
  const now = useNow(ready);
  const id = cell.cellId;
  if (!client || !ready || !id || (elapsed(cell.executionAt ?? cell.startedAt, now) ?? 0) < 10_000) return null;
  return <>
    <button class="btn background-cell" disabled={sending} title="Let the agent continue while this cell runs"
      onClick={async () => {
        setSending(true);
        const result = await client.background(cell.agentId, id);
        setSending(false);
        setError(result.ok ? "" : result.reason);
      }}>Background</button>
    {error && <span class="bad-text" role="alert">{error}</span>}
  </>;
}

export function CellCode({ cell }: { cell: Cell }) {
  if (cell.code === undefined) return <p class="muted small">{cell.host ? "The host ran this cell outside an agent turn. Its code was not logged."
      : cell.status === "running" ? "Code is not in the log yet. It will appear live or when the cell finishes."
      : "Code was not logged for this cell."}</p>;
  return (
    <>
      <pre class="code" role="figure" aria-label="Code"><Highlighted lang="python" text={cell.code} /></pre>
      {cell.codeTruncated && <div class="muted small pad-top">Log excerpt. The complete code exceeds 4,096 units.</div>}
    </>
  );
}

export function CellOutput({ cell }: { cell: Cell }) {
  if (cell.status !== "wait_interrupted") return <OutputChannels cell={cell} />;
  return <>
    <p class="muted small">A new message interrupted this wait. The original cell was not stopped.</p>
    {(cell.output === "omitted" || Object.keys(cell.outputs).length > 0 || Object.keys(cell.received).length > 0)
      && <OutputChannels cell={cell} />}
  </>;
}

function OutputChannels({ cell }: { cell: Cell }) {
  const channels = Object.keys(cell.outputs).sort((a, b) => channelOrder.indexOf(a) - channelOrder.indexOf(b));
  const [chosen, setChosen] = useState<string>();
  // Les canaux suivent le motif des onglets : chaque onglet commande le panneau de sortie, nommé par l'onglet choisi.
  const id = useId();
  const received = Object.entries(cell.received).map(([channel, chars]) => `${channelLabel(channel)} ${chars.toLocaleString("en-US")}`).join(" · ");
  const counters = received ? <div class="muted small pad-top">Units received according to the log: {received}</div> : null;
  if (cell.output === "omitted") return (
    <div>
      <p class="muted small">Output too large to stream{cell.omittedBytes ? ` (${cell.omittedBytes.toLocaleString("en-US")} bytes)` : ""}. The engine did not send it.</p>
      {counters}
    </div>
  );
  if (cell.output === "unseen") return (
    <div>
      <p class="muted small">{cell.status === "running"
        ? "Output will appear when the cell finishes."
        : "Output unavailable. The log does not store Python output. Only cells watched live show their output."}</p>
      {counters}
    </div>
  );
  if (!channels.length) return <div><p class="muted small">No output.</p>{counters}</div>;
  const current = chosen !== undefined && channels.includes(chosen) ? chosen : channels[0]!;
  const text = cell.outputs[current] ?? "";
  return (
    <div>
      <div class="chips pad-bottom" role="tablist" aria-label="Output channels">
        {channels.map(channel => (
          <button key={channel} id={`${id}-${channel}`} role="tab" aria-selected={channel === current} aria-controls={`${id}-sortie`} class={`chip ${channel === current ? "on" : ""}`} onClick={() => setChosen(channel)}>{channelLabel(channel)}</button>
        ))}
      </div>
      <pre id={`${id}-sortie`} role="tabpanel" aria-labelledby={`${id}-${current}`} tabIndex={0}
        class={`code output ${current === "erreur" || current === "stderr" ? "bad" : ""}`}>{text}</pre>
      <div class="muted small pad-top">
        {cell.outputTruncated ? "Preview truncated by engine" : "Full preview"} · {text.length.toLocaleString("en-US")} of 4,096 units
      </div>
    </div>
  );
}
