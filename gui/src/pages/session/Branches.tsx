import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { parsePatch } from "../../lib/format.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../components/providers/Providers.tsx";

/** Branches isolées des workers : diff avec le point de départ, puis intégration au projet ou abandon. */
export function Branches({ state, client, live }: { state: AppState; client: EngineClient; live: boolean }) {
  const list = useRequest(client), diff = useRequest(client), settle = useRequest(client);
  const [selected, setSelected] = useState<string>();
  const [file, setFile] = useState<string>();
  const [confirm, setConfirm] = useState<"merge" | "discard">();
  const activity = state.session?.activity;
  const branches = state.branches ?? [];
  const branch = branches.find(item => item.id === selected) ?? branches[0];
  const shown = state.diff?.agentId === branch?.id ? state.diff : undefined;
  const files = useMemo(() => shown ? parsePatch(shown.patch) : [], [shown?.patch]);
  const current = files.find(item => item.path === file) ?? files[0];
  const info = branch ? state.agents[branch.id] : undefined;
  // Les branches n'existent que pendant un tour : relecture à l'ouverture, à chaque changement d'activité, et toutes les 2 s pendant le tour.
  const inFlight = useRef(false);
  const refresh = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    void list.run({ type: "branches" }).finally(() => { inFlight.current = false; });
  };
  useEffect(() => {
    if (!live) return;
    refresh();
    if (activity !== "turn") return;
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [live, activity]);
  const readDiff = () => { if (branch) void diff.run({ type: "branch_diff", agentId: branch.id }); };
  // Le diff d'une branche qui travaille occupe la file des copies de l'agent : il ne se lit qu'à la demande.
  useEffect(() => { setConfirm(undefined); if (live && branch && !branch.running) readDiff(); }, [live, branch?.id, branch?.running]);
  const act = async (action: "merge" | "discard") => {
    if (!branch) return;
    setConfirm(undefined);
    await settle.run({ type: "branch_settle", agentId: branch.id, action });
    void list.run({ type: "branches" });
  };
  const added = files.reduce((sum, item) => sum + item.added, 0), removed = files.reduce((sum, item) => sum + item.removed, 0);
  if (!branches.length) return (
    <div class="empty">
      <div>Aucune branche isolée ouverte</div>
      <div class="sub">Une branche apparaît quand un agent lance un worker avec <span class="mono">workspace="isolated"</span>. Elle disparaît à la fin du tour, intégrée ou non.</div>
      {list.error && <div class="sub bad-text" role="alert">{list.error}</div>}
    </div>
  );
  return (
    <div class="cells">
      <section class="cell-list" aria-label="Branches et fichiers">
        {branches.length > 1 && (
          <div class="chips pad-bottom">
            {branches.map(item => <button key={item.id} class={`chip ${item.id === branch?.id ? "on" : ""}`} aria-pressed={item.id === branch?.id} onClick={() => { setSelected(item.id); setFile(undefined); }}>{item.name}</button>)}
          </div>
        )}
        <div class="sub pad-bottom">Fichiers modifiés</div>
        {diff.busy && <div class="sub">Lecture du diff…</div>}
        {branch?.running && <button class="chip" disabled={!live || diff.busy} onClick={readDiff}>{shown ? "Relire le diff provisoire" : "Lire le diff provisoire"}</button>}
        {shown && !files.length && <div class="sub">Aucun changement dans cette branche.</div>}
        {files.map(item => (
          <button key={item.path} class={`cell-row ${item.path === current?.path ? "on" : ""}`} aria-current={item.path === current?.path ? "true" : undefined} onClick={() => setFile(item.path)}>
            <span class="cell-name"><span class="ellipsis mono">{item.path}</span></span>
            <span class="cell-state">{item.binary ? "binaire" : <><span class="good-text">+{item.added}</span> <span class="bad-text">−{item.removed}</span></>}</span>
          </button>
        ))}
        {(info?.checks?.length || info?.remaining) ? (
          <div class="pad-top">
            {info?.checks?.length ? <><div class="sub pad-bottom">Vérifications de la branche</div>{info.checks.map(check => <div key={check} class="sub">✓ {check}</div>)}</> : null}
            {info?.remaining && <><div class="sub pad-top pad-bottom">Reste à faire selon la branche</div>{info.remaining.length ? info.remaining.map(item => <div key={item} class="sub">· {item}</div>) : <div class="sub">Aucun point ouvert.</div>}</>}
          </div>
        ) : null}
      </section>
      <section class="cell-detail" aria-label="Diff de la branche">
        <div class="detail-head">
          <span class="detail-title">Branche {branch!.name}</span>
          <span class="chip static">copie isolée</span>
          {shown && <span class="sub"><span class="good-text">+{added}</span> <span class="bad-text">−{removed}</span></span>}
          <div class="grow" />
          {branch!.running ? <span class="sub">La branche travaille encore : diff provisoire.</span> : confirm ? (
            <>
              <span class="sub">{confirm === "merge" ? "Appliquer ces changements au projet ?" : "Supprimer la copie et ses changements ?"}</span>
              <button class="btn" onClick={() => setConfirm(undefined)}>Annuler</button>
              <button class={`btn ${confirm === "merge" ? "primary" : "danger"}`} disabled={!live || settle.busy} onClick={() => act(confirm)}>{confirm === "merge" ? "Intégrer" : "Abandonner"}</button>
            </>
          ) : (
            <>
              <button class="btn" disabled={!live || settle.busy} onClick={() => setConfirm("discard")}>Abandonner</button>
              <button class="btn primary" disabled={!live || settle.busy || !files.length} onClick={() => setConfirm("merge")}>Intégrer au projet</button>
            </>
          )}
        </div>
        {settle.error && <div class="sub bad-text" role="alert">{settle.error}</div>}
        {diff.error && <div class="sub bad-text" role="alert">{diff.error}</div>}
        {shown?.truncated && <div class="sub">Diff coupé à 256 Kio : la suite n’est pas affichée, mais l’intégration porte sur tout.</div>}
        {current && (current.binary ? <div class="sub">Fichier binaire : pas d’aperçu.</div> : (
          <pre class="code diff" aria-label={`Diff de ${current.path}`}>
            {current.lines.map((line, index) => <div key={index} class={`diff-${line.kind}`}>{line.kind === "add" ? "+ " : line.kind === "remove" ? "− " : line.kind === "hunk" ? "" : "  "}{line.text}</div>)}
          </pre>
        ))}
      </section>
    </div>
  );
}
