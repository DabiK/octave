import { useEffect, useRef } from "preact/hooks";
import { useNow } from "../../hooks/index.ts";
import type { EngineClient } from "../../protocol/client.ts";
import { ago, reminderDue } from "../../lib/format.ts";
import type { AppState } from "../../store/state.ts";
import { useRequest } from "../../hooks/use-request.ts";

const rightLabel = { read: "read", append: "append", write: "write" } as const;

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
        <button class="chip" disabled={!live || read.busy} onClick={refresh}>{read.busy ? "Loading…" : "Refresh"}</button>
        <span class="sub">{!live ? "Offline. Showing the last available data." : activity === "turn" ? "Updated every 2 s during the turn." : "Messages, progress updates and reminders last for one turn only."}</span>
      </div>
      {read.error && <div class="sub bad-text pad-bottom" role="alert">{read.error}</div>}
      {empty && (
        <div class="empty left">
          <div>No coordination in this session</div>
          <div class="sub">Lots appear when the session creates a board with <span class="mono">shared.lots</span>. Permissions appear when it grants access to a shared space.</div>
        </div>
      )}
      {view?.lots.map(table => {
        const reserved = table.lots.filter(lot => lot.state === "reserved").length;
        return (
          <section key={table.name} class="lots-section" aria-label={`Lots in ${table.name}`}>
            <h2 class="section-title">Shared lots <span class="chip static">space: {table.name}</span> <span class="sub">{reserved} reserved · {table.lots.length - reserved} available</span></h2>
            <table class="table">
              <thead><tr><th scope="col">Lot</th><th scope="col">Title</th><th scope="col">Status</th><th scope="col">Owner</th><th scope="col">Version</th></tr></thead>
              <tbody>
                {table.lots.map(lot => (
                  <tr key={lot.id}>
                    <th scope="row" class="mono">{lot.id}</th>
                    <td>{lot.title ?? <span class="muted">—</span>}</td>
                    <td><span class={`dot-label ${lot.state === "reserved" ? "strong" : "muted"}`}>{lot.state === "reserved" ? "reserved" : "available"}</span></td>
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
        <section class="lots-section" aria-label="Shared spaces">
          <h2 class="section-title">Shared spaces</h2>
          <div class="chips">{view.spaces.map(space => <span key={space.name} class="chip static"><span class="mono">{space.name}</span> · v{space.version}</span>)}</div>
          <div class="sub pad-top">Space values never leave the engine.</div>
        </section>
      )}
      {agents.length > 0 && (
        <section class="lots-section" aria-label="Space permissions">
          <h2 class="section-title">Space permissions</h2>
          <table class="table">
            <tbody>
              {agents.map(([agent, access]) => {
                const entries = Object.entries(access);
                return (
                  <tr key={agent}>
                    <th scope="row">{name(agent)}</th>
                    <td>{entries.length ? entries.map(([space, right]) => <span key={space} class="chip static"><span class="mono">{space}</span>: {rightLabel[right]}</span>) : <span class="muted">no access</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div class="sub pad-top">This session can write to all spaces.</div>
        </section>
      )}
      {(view?.messages.length || progress.length) ? (
        <section class="lots-section" aria-label="Team messages">
          <h2 class="section-title">Team messages</h2>
          {view!.messages.map(message => (
            <div key={message.seq} class="message-row">
              <div class="sub">{name(message.from)} → {name(message.to)} · {ago(message.receivedAt, now)}</div>
              <div>{message.text}</div>
            </div>
          ))}
          {progress.map(([agent, text]) => (
            <div key={agent} class="message-row">
              <div class="sub">{name(agent)} · progress</div>
              <div>{text}</div>
            </div>
          ))}
        </section>
      ) : null}
      {reminders.length > 0 && (
        <section class="lots-section" aria-label="Reminders">
          <h2 class="section-title">Reminders</h2>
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
