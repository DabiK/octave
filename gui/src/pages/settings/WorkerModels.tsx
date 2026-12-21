import { useState } from "preact/hooks";
import { useRequest } from "../../hooks/use-request.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { Settings } from "../../protocol/frames.ts";

type Filter = Pick<NonNullable<Settings["workerFilter"]>, "allow" | "crossProvider">;
type Props = { settings: Settings; client: EngineClient; live: boolean };
const key = (f: Filter) => JSON.stringify([f.allow && [...f.allow].sort(), f.crossProvider]);

export function WorkerModels({ settings, client, live }: Props) {
  const request = useRequest(client);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Filter & { expected: Filter }>();
  const [saved, setSaved] = useState<string>();
  const filter = settings.workerFilter;
  if (!filter) return <p class="sub pad-top">Worker model settings are unavailable on this engine.</p>;
  const current = draft ?? filter;
  const disabled = request.busy || !live;
  const changed = key(current) !== key(filter);
  const conflict = changed && !!draft && key(draft.expected) !== key(filter);
  const models = new Map(settings.models.map((m) => [m.id, m]));
  const available = new Set(filter.available);
  const selected = new Set(current.allow ?? available);
  const options = [...new Set([...available, ...(filter.allow ?? []), ...selected])];
  const groups = new Map<string, string[]>();
  const search = query.trim().toLowerCase();
  for (const id of options.sort()) {
    const provider = id.split("/")[0]!;
    const name = settings.providers.find((p) => p.id === provider)?.name ?? provider;
    if (!`${id} ${name} ${models.get(id)?.name ?? ""}`.toLowerCase().includes(search)) continue;
    const ids = groups.get(name) ?? [];
    ids.push(id);
    groups.set(name, ids);
  }
  function change(patch: Partial<Filter>) {
    setSaved(undefined);
    const expected = draft?.expected ?? { allow: current.allow, crossProvider: current.crossProvider };
    const next = { allow: current.allow, crossProvider: current.crossProvider, ...patch };
    setDraft(key(next) === key(expected) ? undefined : { ...next, expected });
  }
  function toggle(ids: string[], include: boolean) {
    const next = new Set(selected);
    for (const id of ids) include ? next.add(id) : next.delete(id);
    change({ allow: [...next] });
  }
  async function save() {
    if (!draft || conflict) return;
    if (
      await request.run({
        type: "set_worker_filter",
        expected: draft.expected,
        allow: current.allow,
        crossProvider: current.crossProvider,
      })
    ) {
      setSaved(key(current));
      setDraft(undefined);
    }
  }
  const count = filter.available.filter((id) => selected.has(id)).length;
  return (
    <section class="worker-settings" aria-label="Automatic worker selection">
      <div class="provider-head">
        <h2 class="grow-wide">Worker models</h2>
        <span class="pill plain">Global · All projects</span>
      </div>
      <p class="sub">
        Choose which models Octave can pick automatically. Explicit model requests still take priority. If no model
        qualifies, the worker inherits the parent.
      </p>
      <label class="worker-consent">
        <input
          type="checkbox"
          checked={current.crossProvider}
          disabled={disabled}
          onChange={(e) => change({ crossProvider: e.currentTarget.checked })}
        />
        <span>
          Allow other providers
          <span class="sub">
            The classifier can receive the mission and a worker can receive its context through a different connected
            provider.
          </span>
        </span>
      </label>
      {!current.crossProvider && <p class="sub">Only the parent’s provider is used. JEV requires OpenCode Go.</p>}
      <div class="worker-toolbar">
        <input
          type="search"
          class="worker-search"
          placeholder="Search models or providers"
          aria-label="Search worker models"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <button class="btn" disabled={disabled} onClick={() => change({ allow: null })}>
          Allow all
        </button>
        <button class="btn" disabled={disabled} onClick={() => change({ allow: [] })}>
          Clear all
        </button>
      </div>
      <div class="worker-list">
        {Array.from(groups, ([provider, ids]) => {
          const all = ids.every((id) => selected.has(id));
          return (
            <div role="group" aria-label={provider} key={provider}>
              <div class="worker-group">
                <strong>{provider}</strong>
                <span class="sub">
                  {ids.filter((id) => selected.has(id)).length} / {ids.length}
                </span>
                <button class="worker-link" disabled={disabled} onClick={() => toggle(ids, !all)}>
                  {all ? "Clear" : "Select"}
                  {search ? " matches" : " group"}
                </button>
              </div>
              {ids.map((id) => (
                <label key={id} class="worker-model">
                  <input
                    type="checkbox"
                    aria-label={id}
                    checked={selected.has(id)}
                    disabled={disabled}
                    onChange={(e) => toggle([id], e.currentTarget.checked)}
                  />
                  <span>{models.get(id)?.name || id}</span>
                  {!available.has(id) && <span class="pill plain">Unavailable</span>}
                  <code>{id}</code>
                </label>
              ))}
            </div>
          );
        })}
        {!groups.size && (
          <p class="sub">{search ? "No matching models." : "Connect a provider to see available worker models."}</p>
        )}
      </div>
      <div class="worker-save">
        <div class="grow-wide">
          <strong>
            {count} of {available.size} selected
          </strong>
          <div class="sub" role="status">
            {!live
              ? "Offline"
              : request.busy
                ? "Saving…"
                : conflict
                  ? "Worker settings changed elsewhere. Discard your edits and try again."
                  : changed
                    ? "Unsaved changes"
                    : saved === key(filter)
                      ? "Saved globally"
                      : current.allow === null
                        ? "Includes new models automatically"
                        : "Only selected models are allowed"}
          </div>
        </div>
        {changed && (
          <button
            class="btn"
            disabled={disabled}
            onClick={() => {
              setDraft(undefined);
              setSaved(undefined);
            }}
          >
            Discard
          </button>
        )}
        <button class="btn primary" disabled={disabled || !changed || conflict} onClick={save}>
          Save globally
        </button>
      </div>
      {current.allow !== null && (
        <p class="sub">
          {count === 0
            ? "No available model selected. Workers will inherit the parent."
            : "New models stay excluded until you select them."}
        </p>
      )}
      {request.error && (
        <p class="sub bad-text" role="alert">
          {request.error}
        </p>
      )}
    </section>
  );
}
