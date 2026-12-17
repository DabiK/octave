import { useEffect, useRef } from "preact/hooks";
import { useNow } from "../../hooks/index.ts";
import type { EngineClient } from "../../protocol/client.ts";
import { ago, reminderDue } from "../../lib/format.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../components/providers/Providers.tsx";

const rightLabel = { read: "lecture", append: "ajout", write: "écriture" } as const;

/** Coordination de l'équipe : tableaux de lots, droits sur les espaces, messages, progressions et rappels du tour. */
export function Lots({ state, client, live }: { state: AppState; client: EngineClient; live: boolean }) {
  const read = useRequest(client);
  const activity = state.session?.activity;
  const view = state.coordination;
  const now = useNow(Boolean(view?.messages.length));
  // Une seule lecture en vol : un moteur lent ne voit pas s'empiler les relectures.
  const inFlight = useRef(false);
  const refresh = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    void read.run({ type: "coordination" }).finally(() => { inFlight.current = false; });
  };
  // Lecture à l'ouverture et à chaque changement d'activité ; pendant un tour, relecture régulière (état JavaScript, sans Python).
  useEffect(() => {
    if (!live) return;
    refresh();
    if (activity !== "turn") return;
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, [live, activity]);
  const name = (id: string) => id === "main" ? "session" : state.agents[id]?.name ?? id;
  const agents = Object.entries(view?.access ?? {});
  const reminders = Object.entries(view?.reminders ?? {});
  const progress = Object.entries(view?.progress ?? {});
  const empty = view && !view.lots.length && !view.spaces.length && !agents.length && !view.messages.length && !progress.length && !reminders.length;
  return (
    <div class="lots">
      <div class="chips pad-bottom">
        <button class="chip" disabled={!live || read.busy} onClick={refresh}>{read.busy ? "Lecture…" : "Relire"}</button>
        <span class="sub">{!live ? "Hors ligne : la dernière lecture reste affichée." : activity === "turn" ? "Relu toutes les 2 s pendant le tour." : "Messages, progressions et rappels ne vivent que le temps d’un tour."}</span>
      </div>
      {read.error && <div class="sub bad-text pad-bottom" role="alert">{read.error}</div>}
      {empty && (
        <div class="empty left">
          <div>Aucune coordination dans cette session</div>
          <div class="sub">Les lots apparaissent quand la session crée un tableau avec <span class="mono">shared.lots</span>, les droits quand elle délègue un accès à un espace partagé.</div>
        </div>
      )}
      {view?.lots.map(table => {
        const reserved = table.lots.filter(lot => lot.state === "reserved").length;
        return (
          <section key={table.name} class="lots-section" aria-label={`Lots de ${table.name}`}>
            <h2 class="section-title">Lots partagés <span class="chip static">espace : {table.name}</span> <span class="sub">{reserved} réservé{reserved > 1 ? "s" : ""} · {table.lots.length - reserved} libre{table.lots.length - reserved > 1 ? "s" : ""}</span></h2>
            <table class="table">
              <thead><tr><th scope="col">Lot</th><th scope="col">Titre</th><th scope="col">État</th><th scope="col">Propriétaire</th><th scope="col">Version</th></tr></thead>
              <tbody>
                {table.lots.map(lot => (
                  <tr key={lot.id}>
                    <th scope="row" class="mono">{lot.id}</th>
                    <td>{lot.title ?? <span class="muted">—</span>}</td>
                    <td><span class={`dot-label ${lot.state === "reserved" ? "strong" : "muted"}`}>{lot.state === "reserved" ? "réservé" : "libre"}</span></td>
                    <td>{lot.owner ? name(lot.owner) : <span class="muted">—</span>}</td>
                    <td class="mono">v{lot.version}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      {view && view.spaces.length > 0 && (
        <section class="lots-section" aria-label="Espaces partagés">
          <h2 class="section-title">Espaces partagés</h2>
          <div class="chips">{view.spaces.map(space => <span key={space.name} class="chip static"><span class="mono">{space.name}</span> · v{space.version}</span>)}</div>
          <div class="sub pad-top">Les valeurs des espaces ne quittent pas le moteur.</div>
        </section>
      )}
      {agents.length > 0 && (
        <section class="lots-section" aria-label="Droits sur les espaces">
          <h2 class="section-title">Droits sur les espaces</h2>
          <table class="table">
            <tbody>
              {agents.map(([agent, access]) => {
                const entries = Object.entries(access);
                return (
                  <tr key={agent}>
                    <th scope="row">{name(agent)}</th>
                    <td>{entries.length ? entries.map(([space, right]) => <span key={space} class="chip static"><span class="mono">{space}</span> : {rightLabel[right]}</span>) : <span class="muted">aucun accès</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div class="sub pad-top">La session écrit dans tous les espaces.</div>
        </section>
      )}
      {(view?.messages.length || progress.length) ? (
        <section class="lots-section" aria-label="Messages de l'équipe">
          <h2 class="section-title">Messages de l’équipe</h2>
          {view!.messages.map(message => (
            <div key={message.seq} class="message-row">
              <div class="sub">{name(message.from)} → {name(message.to)} · {ago(message.receivedAt, now)}</div>
              <div>{message.text}</div>
            </div>
          ))}
          {progress.map(([agent, text]) => (
            <div key={agent} class="message-row">
              <div class="sub">{name(agent)} · progression</div>
              <div>{text}</div>
            </div>
          ))}
        </section>
      ) : null}
      {reminders.length > 0 && (
        <section class="lots-section" aria-label="Rappels">
          <h2 class="section-title">Rappels</h2>
          {reminders.flatMap(([agent, entries]) => entries.map(reminder => (
            <div key={`${agent}-${reminder.id}`} class="message-row">
              <div>{reminder.message}</div>
              <div class="sub">{name(agent)} · {reminderDue(reminder)}</div>
            </div>
          )))}
        </section>
      )}
    </div>
  );
}
