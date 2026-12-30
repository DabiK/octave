import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { BotModel } from "../../components/bots/BotModel.tsx";
import { Refusal } from "../../components/bots/parts.tsx";
import { useStore } from "../../hooks/index.ts";
import { useBotAct } from "../../hooks/use-bots.ts";
import { dust } from "../../particles/memory.ts";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";
import type { EngineClient } from "../../protocol/client.ts";
import type { BotsStore } from "../../store/bots.ts";
import type { Store } from "../../store/store.ts";

const ROLES = [
  ["Follow a project", "Follow this project. Keep its decisions, and warn me when something is stuck."],
  ["Watch a subject", "Read what is new on this subject. Once a day, tell me what matters."],
  ["Answer requests", "Sort the requests that come in and prepare an answer. I read it before it leaves."],
] as const;

/** Un nom suffit. La pieuvre se rassemble à mesure qu'on décrit le bot. */
export function NewBot({ bots, store, client, defaults, onCreated }: { bots: BotsStore; store: Store; client: EngineClient; defaults?: { model: string; effort: string }; onCreated(bot: string): void }) {
  useStore(store.page);
  const act = useBotAct(bots, "new");
  const [name, setName] = useState("");
  const [soul, setSoul] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => dust.scatter(0.12), []);
  useEffect(() => input.current?.focus(), []);
  const written = Math.min(name.trim().length, 6) * 0.09 + Math.min(soul.trim().length, 60) / 60 * 0.42;
  useEffect(() => dust.gather(act.busy ? 1 : Math.min(1, 0.12 + written)), [written, act.busy]);
  const ready = !!name.trim() && act.busy === undefined;
  const create = async () => {
    if (!ready) return;
    const reply = await act.run("create", { action: "create", settings: { name: name.trim(), ...(soul.trim() ? { soul: soul.trim() } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) } });
    if (reply && act.here()) onCreated(reply.bot.id);
  };
  return (
    <section class="birth" aria-label="New bot">
      <Passage id="new-bot" />
      <form onSubmit={event => { event.preventDefault(); void create(); }}>
        <h1>Give it a name. <span>The rest can wait.</span></h1>
        <label class="sr-only" for="bot-name">Name</label>
        <input id="bot-name" ref={input} class="field" value={name} maxLength={60} placeholder="Name" autocomplete="off" spellcheck={false} onInput={event => setName(event.currentTarget.value)} />
        <label for="bot-role">What is it for? <span class="muted">You can say it later.</span></label>
        <textarea id="bot-role" value={soul} maxLength={8000} placeholder="In a sentence or two." onInput={event => setSoul(event.currentTarget.value)} />
        <div class="chips" role="group" aria-label="Examples">{ROLES.map(([label, text]) => <button type="button" key={label} class="chip" aria-pressed={soul === text} onClick={() => setSoul(text)}>{label}</button>)}</div>
        <div class="birth-model" role="group" aria-label="What it runs on"><span>Runs on</span><BotModel id="new-bot" settings={store.state.settings} client={client} defaults={defaults} model={model} effort={effort} disabled={act.busy !== undefined} onModel={setModel} onEffort={setEffort} /></div>
        <Refusal act={act} />
        <div class="birth-foot"><button type="submit" class="btn primary large" disabled={!ready}>{act.busy ? "Creating…" : "Create"}</button><p>It gets its own folder, tidies its memory at 03:00, and asks before it sends anything. All of this can change later.</p></div>
      </form>
      <div class="birth-octo" aria-hidden="true"><LogoBerth role="hero" id="new-bot" layer={dust.layer} /></div>
    </section>
  );
}
