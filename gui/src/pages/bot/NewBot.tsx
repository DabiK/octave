import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { BotPanel } from "../../app/route.ts";
import { BotModel } from "../../components/bots/BotModel.tsx";
import { Fields, Pending, Refusal, Row, SendingRule } from "../../components/bots/parts.tsx";
import { useNow, useStore } from "../../hooks/index.ts";
import { useBotAct } from "../../hooks/use-bots.ts";
import { useFolderPick } from "../../hooks/use-folder-pick.ts";
import { useKept } from "../../hooks/use-kept.ts";
import { dust } from "../../particles/memory.ts";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";
import type { BotSettings } from "../../protocol/bots.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { BotsStore } from "../../store/bots.ts";
import type { Store } from "../../store/store.ts";
import { ChannelList } from "./Connections.tsx";

const ROLES = [
  ["Follow a project", "Follow this project. Keep its decisions, and warn me when something is stuck."],
  ["Watch a subject", "Read what is new on this subject. Once a day, tell me what matters."],
  ["Answer requests", "Sort the requests that come in and prepare an answer. I read it before it leaves."],
] as const;
const STEPS = [["Identity"], ["Work"], ["Channel", "optional"]] as const;

/** Ce qui est saisi avant que le bot existe. `typing` : la fenêtre de choix ne s'ouvre pas, le dossier se tape. */
interface Draft { step: 0 | 1; name: string; soul: string; model: string; effort: string; folder: string; typing: boolean; outbox: BotSettings["outbox"] }
const EMPTY: Draft = { step: 0, name: "", soul: "", model: "", effort: "", folder: "", typing: false, outbox: "ask" };

interface Props { bots: BotsStore; launcher: Launcher; store: Store; client: EngineClient; defaults?: { model: string; effort: string }; onCreated(bot: string): void }

/**
 * Un nom suffit ; chaque étape se passe sans rien y toucher. Relier un canal demande un bot qui existe : il naît à la fin de la deuxième
 * étape, et `bot` le nomme pendant la troisième. La pieuvre se rassemble à mesure.
 */
export function NewBot({ bot, onDone, ...props }: Props & { bot?: string; /** Ouvre le bot, sur un panneau précis au besoin. */ onDone(bot: string, panel?: BotPanel): void }) {
  useLayoutEffect(() => dust.scatter(0.12), []);
  return (
    <section class="birth" aria-label="New bot">
      <div class="birth-form">{bot ? <Reach key={bot} bots={props.bots} id={bot} onDone={onDone} /> : <Describe {...props} />}</div>
      <div class="birth-octo" aria-hidden="true"><LogoBerth role="hero" id="new-bot" layer={dust.layer} /></div>
    </section>
  );
}

const Steps = ({ at }: { at: number }) => <>
  <Passage id={`new-bot/${at}`} />
  <ol class="birth-steps" aria-label="Steps">{STEPS.map(([label, note], index) =>
    <li key={label} class={index < at ? "done" : ""} aria-current={index === at ? "step" : undefined}>{label}{note && <span>· {note}</span>}</li>)}</ol>
</>;

/** Les deux premières étapes : qui il est, puis comment il travaille. */
function Describe({ bots, launcher, store, client, defaults, onCreated }: Props) {
  useStore(store.page);
  const act = useBotAct(bots, "new");
  // Aller voir une session au milieu de la saisie ne la perd pas.
  const [draft, setDraft] = useKept<Draft>("new/draft", EMPTY);
  const { step, name, soul, model, effort, folder, typing, outbox } = draft, title = name.trim();
  const change = (next: Partial<Draft>) => setDraft(now => ({ ...now, ...next }));
  const [taken, setTaken] = useState<string>();
  const input = useRef<HTMLInputElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const picker = useFolderPick(signal => launcher.pickFolder(signal), chosen => change({ folder: chosen }), () => change({ typing: true }));
  // Le bouton cliqué disparaît avec son étape : le clavier et le lecteur d'écran repartent du début de la nouvelle.
  useEffect(() => { (step ? heading : input).current?.focus(); }, [step]);
  const written = Math.min(title.length, 6) * 0.05 + Math.min(soul.trim().length, 60) / 60 * 0.28;
  useEffect(() => dust.gather(act.busy ? 1 : step ? 0.8 : 0.12 + written), [written, step, act.busy]);
  // Créer pendant que la fenêtre de choix est ouverte perdrait le dossier que la personne est en train de choisir.
  const ready = !!title && act.busy === undefined && !picker.open;
  const go = (next: Draft["step"]) => { act.clear(); picker.cancel(); change({ step: next }); };
  const create = async () => {
    const reply = await act.run("create", { action: "create", settings: { name: title, outbox, ...(soul.trim() ? { soul: soul.trim() } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(folder.trim() ? { folder: folder.trim() } : {}) } });
    if (!reply) return;
    setDraft(undefined);
    if (act.here()) onCreated(reply.bot.id);
  };
  const submit = () => {
    if (!ready) return;
    if (step) void create();
    // Le service refuserait ce nom à la création, une étape trop tard. Il compare de la même façon, et garde le dernier mot.
    else if (bots.state.bots.some(bot => bot.name.localeCompare(title, undefined, { sensitivity: "accent" }) === 0)) setTaken(title);
    else go(1);
  };
  return (
    <form onSubmit={event => { event.preventDefault(); submit(); }}>
      <Steps at={step} />
      {step === 0 ? <div class="birth-step" key="identity">
        <h1>Give it a name. <span>The rest can wait.</span></h1>
        <label class="sr-only" for="bot-name">Name</label>
        <input id="bot-name" ref={input} class="field" value={name} maxLength={60} placeholder="Name" autocomplete="off" spellcheck={false} aria-invalid={!!taken} onInput={event => { setTaken(undefined); change({ name: event.currentTarget.value }); }} />
        {taken && <p class="bot-refusal bad-text" role="alert">A bot is already named {taken}.</p>}
        <label for="bot-role">What is it for? <span class="muted">You can say it later.</span></label>
        <textarea id="bot-role" value={soul} maxLength={8000} placeholder="In a sentence or two." onInput={event => change({ soul: event.currentTarget.value })} />
        <div class="chips" role="group" aria-label="Examples">{ROLES.map(([label, text]) => <button type="button" key={label} class="chip" aria-pressed={soul === text} onClick={() => change({ soul: text })}>{label}</button>)}</div>
        <div class="birth-foot"><button type="submit" class="btn primary large" disabled={!ready}>Continue</button></div>
      </div> : <div class="birth-step" key="work">
        <h1 ref={heading} tabIndex={-1}>Set how {title} works. <span>Or keep what is here.</span></h1>
        <Fields busy={act.busy !== undefined}>
          <Row name="Runs on" sub="Its model, and how hard it thinks."><BotModel id="new-bot" settings={store.state.settings} client={client} defaults={defaults} model={model} effort={effort} onModel={model => change({ model })} onEffort={effort => change({ effort })} /></Row>
          <Row name="Works in" sub="Give it a project to follow, or leave it its own folder.">
            {typing ? <input class="field" aria-label="Folder path" value={folder} spellcheck={false} placeholder="/path/to/project or ~/project" onInput={event => change({ folder: event.currentTarget.value })} />
              : <span class="folder-path" title={folder}>{folder || "Its own folder"}</span>}
            {picker.open ? <button type="button" class="btn" onClick={picker.cancel}>Cancel</button> : !typing && <button type="button" class="btn" onClick={() => void picker.choose()}>Choose a folder</button>}
            {folder && !typing && !picker.open && <button type="button" class="link" onClick={() => change({ folder: "" })}>Use its own folder</button>}
          </Row>
          {picker.error && <p class="bot-refusal bad-text" role="alert">{picker.error}</p>}
          <Row name="Before a message leaves" sub={outbox === "ask" ? "Each one waits for you." : "They leave on their own."}><SendingRule value={outbox} onChange={outbox => change({ outbox })} /></Row>
          <Refusal act={act} />
          <div class="birth-foot">
            <button type="submit" class="btn primary large" disabled={!ready}>{act.busy ? "Creating…" : "Create bot"}</button>
            <button type="button" class="btn large" onClick={() => go(0)}>Back</button>
            <p>It tidies its memory at 03:00. All of this can change later in its settings.</p>
          </div>
        </Fields>
      </div>}
    </form>
  );
}

/** La dernière étape : le bot existe, et la personne peut lui ouvrir un canal. La passer ne perd rien. */
function Reach({ bots, id, onDone }: { bots: BotsStore; id: string; onDone(bot: string, panel?: BotPanel): void }) {
  const now = useNow(true, 30_000), bot = bots.state.details[id], heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => bots.follow(id), [bots, id]);
  useEffect(() => dust.gather(1), []);
  useEffect(() => heading.current?.focus(), [!bot]);
  if (!bot) return <Pending error={bots.state.failures[id]} onRetry={() => void bots.refresh(id)} />;
  const linked = bot.links.length > 0 || !!bot.gmail;
  // Le code n'est montré qu'une fois : tant qu'il attend, le bot s'ouvre sur la vue qui le garde.
  const open = () => onDone(id, bot.links.some(link => link.pairing) ? { view: "connections" } : undefined);
  return (
    <>
      <Steps at={2} />
      <div class="birth-step">
        <h1 ref={heading} tabIndex={-1}>{bot.name} is created. <span>Add a channel?</span></h1>
        <p class="lead">Write to it from another app too. You can also do this later, from its settings.</p>
        <div class="channels connections"><ChannelList brief desk={{ bots, bot, now, zone: bot.settings.timezone }} /></div>
        <p class="sub">Use a dedicated account. Its access stays on this computer, where programs running under your account can read it.</p>
        <div class="birth-foot"><button type="button" class={`btn large ${linked ? "primary" : ""}`} onClick={open}>{linked ? `Open ${bot.name}` : "Skip for now"}</button></div>
      </div>
    </>
  );
}
