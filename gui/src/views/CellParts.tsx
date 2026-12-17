import { useId, useState } from "preact/hooks";
import { elapsed, formatDuration } from "../format.ts";
import type { Cell } from "../store/state.ts";

const channelOrder = ["stdout", "result", "stderr", "erreur"];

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
    return running === undefined ? "en cours" : `en cours · ${formatDuration(running)}`;
  }
  const duration = elapsed(cell.startedAt, cell.endedAt);
  const text = duration === undefined ? "" : formatDuration(duration);
  if (cell.status === "error") return text ? `erreur · ${text}` : "erreur";
  if (cell.status === "interrupted") return text ? `interrompue · ${text}` : "interrompue";
  return text || "terminée";
}

export function CellCode({ cell }: { cell: Cell }) {
  if (cell.code === undefined) return <p class="muted small">{cell.host ? "Cellule lancée par l’hôte, hors du tour d’un agent : son code n’est pas journalisé."
      : cell.status === "running" ? "Code pas encore journalisé : il arrive en direct ou à la fin de la cellule."
      : "Code non journalisé pour cette cellule."}</p>;
  return (
    <>
      <pre class="code" role="figure" aria-label="Code">{cell.code.split("\n").map((line, index) => (
        <span key={index} class={line.trimStart().startsWith("#") ? "comment" : undefined}>{line}{"\n"}</span>
      ))}</pre>
      {cell.codeTruncated && <div class="muted small pad-top">Extrait du journal : le code complet dépasse 4 096 unités.</div>}
    </>
  );
}

export function CellOutput({ cell }: { cell: Cell }) {
  const channels = Object.keys(cell.outputs).sort((a, b) => channelOrder.indexOf(a) - channelOrder.indexOf(b));
  const [chosen, setChosen] = useState<string>();
  // Les canaux suivent le motif des onglets : chaque onglet commande le panneau de sortie, nommé par l'onglet choisi.
  const id = useId();
  const received = Object.entries(cell.received).map(([channel, chars]) => `${channel} ${chars.toLocaleString("fr-FR")}`).join(" · ");
  const counters = received ? <div class="muted small pad-top">Unités reçues d’après le journal : {received}</div> : null;
  if (cell.output === "omitted") return (
    <div>
      <p class="muted small">Sortie trop volumineuse pour le direct{cell.omittedBytes ? ` (${cell.omittedBytes.toLocaleString("fr-FR")} octets)` : ""} : le moteur ne l’a pas transmise.</p>
      {counters}
    </div>
  );
  if (cell.output === "unseen") return (
    <div>
      <p class="muted small">{cell.status === "running"
        ? "La sortie s’affichera à la fin de la cellule."
        : "Sortie non observée : le journal ne garde pas les sorties Python, seules les cellules suivies en direct affichent la leur."}</p>
      {counters}
    </div>
  );
  if (!channels.length) return <div><p class="muted small">Aucune sortie.</p>{counters}</div>;
  const current = chosen !== undefined && channels.includes(chosen) ? chosen : channels[0]!;
  const text = cell.outputs[current] ?? "";
  return (
    <div>
      <div class="chips pad-bottom" role="tablist" aria-label="Canaux de sortie">
        {channels.map(channel => (
          <button key={channel} id={`${id}-${channel}`} role="tab" aria-selected={channel === current} aria-controls={`${id}-sortie`} class={`chip ${channel === current ? "on" : ""}`} onClick={() => setChosen(channel)}>{channel}</button>
        ))}
      </div>
      <pre id={`${id}-sortie`} role="tabpanel" aria-labelledby={`${id}-${current}`} tabIndex={0}
        class={`code output ${current === "erreur" || current === "stderr" ? "bad" : ""}`}>{text}</pre>
      <div class="muted small pad-top">
        {cell.outputTruncated ? "Aperçu tronqué par le moteur" : "Aperçu complet"} · {text.length.toLocaleString("fr-FR")} unités sur 4 096
      </div>
    </div>
  );
}
