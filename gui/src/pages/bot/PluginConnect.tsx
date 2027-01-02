// Ajouter ou rallumer un serveur : ce qui va se passer, un accord, puis ce qu'Octave peut faire. Une seule fenêtre du début à la fin.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { readiness } from "../../../../src/plugins/catalog.ts";
import { Fields, Refusal } from "../../components/bots/parts.tsx";
import { Check, Cloud, Laptop } from "../../components/content/icons.tsx";
import { Modal } from "../../components/Modal.tsx";
import { useBotAct } from "../../hooks/use-bots.ts";
import { plural } from "../../lib/format.ts";
import type { Plugin, PluginTool } from "../../protocol/bots.ts";
import type { BotsStore } from "../../store/bots.ts";
import { markOf, PluginMark, type Marked } from "./PluginMark.tsx";

/** Ce que la personne a choisi dans le catalogue, collé, ou déjà installé. */
export interface Wanted {
  name: string; kind: "url" | "program"; /** Adresse ou commande, sans valeur privée. */ detail: string; /** Dossier, variables et en-têtes réglés avec elle, par leur nom. */ also?: string;
  from: { json: string } | { preset: string } | { plugin: string };
  /** Déjà réglé, pour certaines sessions seulement : le rallumer ne l'ouvre pas aux autres. */ limited?: boolean; /** D'autres sessions que celle de la page y ont accès. */ others?: boolean; /** Demandé par la session ouverte : elle le reçoit, sans le retirer aux autres. */ joins?: boolean; /** À savoir avant d'accepter. */ note?: string;
  /** Sa fiche du catalogue, pour son logo. */ item?: Marked; needs?: "account" | "key" | "computer" | "nothing"; /** Page de l'éditeur où créer la clé. */ keyPage?: string; /** Une première demande à essayer, et les fonctions qu'elle exige. */ ask?: string; asks?: string[];
}
type Props = { bots: BotsStore; wanted: Wanted; /** Session ouverte à côté de la page, si elle peut s'en servir. */ session?: { id: string; name: string }; close(added?: string): void; /** Absent : la personne a déjà dit ce qu'elle voulait. */ ask?(text: string): void };
type Step = "consent" | "values" | "signin" | "key" | "ready";

const host = (address: string) => { try { return new URL(address).host; } catch { return address; } };
/** `npx` et ses pareils téléchargent le programme ; un chemin lance ce qui est déjà là. */
const fetched = (command: string) => /^(?:\S*\/)?(?:npx|uvx|bunx|pnpm|pipx|docker|podman)\s/.test(command);
const label = (name: string) => name.replace(/^(?:env|input):/, "").replaceAll("_", " ");

export function PluginConnect({ bots, wanted, session, close, ask }: Props) {
  const { name, kind, detail, also, from, item, needs, keyPage, limited = false, others = false, joins = false } = wanted;
  const act = useBotAct(bots, `profile/connect/${name}`);
  const [step, setStep] = useState<Step>("consent");
  const kept = joins && session ? "joined" : undefined;
  const [scope, setScope] = useState(!limited ? "all" : others || !session ? kept : session.id);
  const [plugin, setPlugin] = useState<Plugin>();
  const [reason, setReason] = useState<string>();
  const given = useRef<Record<string, string>>({}), made = useRef<Promise<Plugin | undefined>>(Promise.resolve(undefined)), over = useRef(false), stop = useRef(new AbortController());

  const library = async () => (await bots.call({ action: "plugins", bot: "profile" })).plugins;
  const find = async (id: string) => (await library()).find(item => item.id === id);
  /** Enregistre la demande sans rien lancer ni joindre. */
  const enter = async (): Promise<Plugin | undefined> => {
    if (plugin) return find(plugin.id);
    if ("plugin" in from) return find(from.plugin);
    made.current = (async () => {
      if ("preset" in from) return await act.run("add", { action: "plugin-install", bot: "profile", plugin: from.preset }) && find(from.preset);
      const before = (await library()).map(item => item.id);
      return (await act.run("add", { action: "plugin-import", bot: "profile", json: from.json }))?.plugins.find(item => !before.includes(item.id));
    })();
    return made.current;
  };
  const proceed = async (tools?: string[]) => {
    if (act.busy) return;
    act.clear();
    const entry = await enter().catch(() => undefined);
    if (!entry?.mcp || !entry.revision || !act.here() || over.current && !tools) return;
    setPlugin(entry);
    if (entry.blocked !== undefined) return;
    if (entry.mcp.missing?.some(item => !given.current[item])) { setStep("values"); return; }
    const reply = await act.run("connect", { action: "plugin-connect", bot: "profile", plugin: entry.id, revision: entry.revision, consent: true, ...(tools ? { tools } : { bindings: given.current }), ...(scope && scope !== "joined" ? { session: scope } : {}) }, stop.current.signal);
    if (reply?.plugin.revision && reply.plugin.enabled && scope === "joined") await act.run("grant", { action: "plugin-grant", bot: "profile", plugin: entry.id, session: session!.id, enabled: true, revision: reply.plugin.revision });
    if (!act.here()) return;
    if (reply) { over.current = true; setPlugin(reply.plugin); setStep("ready"); return; }
    const now = await find(entry.id).catch(() => undefined);
    if (!now || !act.here()) return;
    setPlugin(now);
    const wait = now.mcp?.signIn;
    if (wait) { act.clear(); setReason(now.mcp!.signedIn ? now.mcp!.problem : undefined); setStep(wait.key ? "key" : "signin"); }
    // Une clé enregistrée vient d'être refusée : la redemander ici, avec la raison.
    else if (now.mcp?.missing?.length) setStep("values");
  };
  /** Une demande abandonnée en route ne laisse rien derrière elle, même si l'enregistrement ou la connexion se termine après. */
  const abandon = async () => {
    if (over.current) return;
    over.current = true;
    const entry = await made.current?.catch(() => undefined);
    for (let n = 0; entry && n < 5; n++) {
      // Une connexion en cours change la révision : la relire avant de retirer.
      const left = await find(entry.id).catch(() => undefined);
      if (!left?.revision || await bots.call({ action: "plugin-remove", bot: "profile", plugin: left.id, revision: left.revision, confirmed: true }).then(() => true, () => false)) return;
      await new Promise(next => setTimeout(next, 200));
    }
  };
  /** Sans aucune fonction allumée, le serveur n'a pas à rester lancé. */
  const rest = async ({ id, enabled }: Plugin) => {
    const now = enabled ? undefined : await find(id).catch(() => undefined);
    if (now?.revision && !now.enabled) await bots.call({ action: "plugin-toggle", bot: "profile", plugin: id, revision: now.revision, enabled: false }).catch(() => {});
  };
  const leave = () => { stop.current.abort(); void abandon(); };
  useEffect(() => leave, []);
  const cancel = () => { leave(); close(); };
  const blocked = plugin?.blocked;
  const quit = <button type="button" class="btn" onClick={cancel}>Cancel</button>, mark = <PluginMark name={name} item={item} />;

  if (step === "ready" && plugin) return <Ready key={plugin.mcp!.selected?.join()} mark={mark} plugin={plugin} name={name} example={wanted.ask} asks={wanted.asks} ask={session && ask} busy={!!act.busy} error={<Refusal act={act} />} save={tools => void proceed(tools)} done={() => { void rest(plugin); close(plugin.id); }} />;
  if (step === "signin" && plugin) return <SignIn mark={mark} bots={bots} plugin={plugin} name={name} reason={reason} cancel={cancel} needsKey={async why => { const now = await find(plugin.id).catch(() => undefined); if (!now?.mcp?.signIn) return false; setPlugin(now); if (!now.mcp.signIn.key) return false; setReason(why); setStep("key"); return true; }} done={() => { setStep("consent"); void proceed(); }} />;
  if (step === "key" && plugin) return <Key mark={mark} keyPage={keyPage} bots={bots} plugin={plugin} name={name} reason={reason} cancel={cancel} done={() => { setStep("consent"); void proceed(); }} />;
  if (step === "values" && plugin) return <Modal mark={mark} title={`${name} needs ${plugin.mcp!.missing!.length === 1 ? "a value" : "a few values"}`} onEscape={cancel} actions={<>{quit}
    <button type="submit" form="plugin-values" class="btn primary" disabled={!!act.busy}>{act.busy ? "Connecting…" : "Connect"}</button></>}>
    <form id="plugin-values" class="plugin-form" method="post" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      for (const [index, item] of plugin.mcp!.missing!.entries()) given.current[item] = String(data.get(`value${index}`));
      void proceed();
    }}>
      <p>Copy {plugin.mcp!.missing!.length === 1 ? "it" : "them"} from your account with the publisher. Octave keeps {plugin.mcp!.missing!.length === 1 ? "it" : "them"} encrypted on this computer and sends {plugin.mcp!.missing!.length === 1 ? "it" : "them"} only to {name}.</p>
      <Fields busy={!!act.busy}>{plugin.mcp!.missing!.map((item, index) => <label key={item} class="name">{label(item)}
        <input class="field" type="password" name={`value${index}`} required autoComplete="new-password" spellcheck={false} /></label>)}</Fields>
    </form>
    <Refusal act={act} />
  </Modal>;

  const action = kind === "program" ? "plugin" in from || !fetched(detail) ? "Start" : "Install" : "Connect";
  return <Modal mark={mark} title={`${kind === "program" && !("plugin" in from) ? "Add" : "Connect"} ${name}`} onEscape={cancel} actions={<>{quit}
    <button type="button" class="btn primary" disabled={!!act.busy || blocked !== undefined} onClick={() => void proceed()}>{act.busy ? kind === "program" ? "Starting…" : "Connecting…" : act.error ? "Try again" : action}</button></>}>
    <div class="plugin-what">{kind === "program" ? <Laptop /> : <Cloud />}<div>
      {kind === "program" ? <p>{fetched(detail) ? "Installs and runs" : "Runs"} a program on this computer. It can read your files and use the network, like any app you install.</p>
        : <p>Connects to <strong>{host(detail)}</strong>. Your requests and their content go to this service.</p>}
      <code>{detail}</code>{also && <p class="sub">{also}</p>}</div></div>
    {wanted.note && <p class="plugin-caution">{wanted.note}</p>}
    {needs === "account" && <p class="sub">You sign in on {item?.google ? "Google" : name}’s site. Octave never sees your password.</p>}
    {keyPage && <p class="sub">{name} needs a personal token from your account. <KeyPage at={keyPage} /></p>}
    <p>Functions that only read are turned on. Those that can change something stay off until you choose them.</p>
    {session ? <fieldset class="plugin-scope-choice" disabled={!!act.busy}><legend>Use it in</legend>
      <label><input type="radio" name="scope" checked={scope === "all"} onChange={() => setScope("all")} />Every session on this computer</label>
      {limited && others && <label><input type="radio" name="scope" checked={scope === kept} onChange={() => setScope(kept)} />{kept ? `“${session.name}” and the sessions already allowed` : "The sessions already allowed"}</label>}
      <label><input type="radio" name="scope" checked={scope === session.id} onChange={() => setScope(session.id)} />Only “{session.name}”</label>
    </fieldset> : <p class="sub">{limited ? "Only the sessions you allow can use it. Choose them in Installed." : "Every session on this computer can use it. You can change this in Installed."}</p>}
    {act.busy === "connect" && kind === "program" && fetched(detail) && <p class="sub" role="status">The first start downloads the program. This can take a minute.</p>}
    {blocked !== undefined && <p class="bad-text" role="alert">{blocked || "Octave cannot use this server."}</p>}
    <Refusal act={act} />
  </Modal>;
}

type Framed = { mark: ComponentChildren };
/** Le lien vient du catalogue, jamais d'un fichier importé ni du serveur. */
const KeyPage = ({ at }: { at: string }) => <a href={at} target="_blank" rel="noopener noreferrer">Create one on {host(at)} ↗</a>;

function Ready({ mark, plugin, name, example, asks, ask, busy, error, save, done }: Framed & { plugin: Plugin; name: string; example?: string; asks?: string[]; ask?(text: string): void; busy: boolean; error: ComponentChildren; save(tools: string[]): void; done(): void }) {
  const { tools = [], selected = [], skipped = [] } = plugin.mcp!;
  const on = tools.filter(tool => selected.includes(tool.name)), off = tools.filter(tool => !selected.includes(tool.name));
  const [picked, setPicked] = useState<string[]>([]);
  // Une demande que les fonctions allumées ne permettent pas n'est pas proposée : la fenêtre dit ce qui manque.
  const { lacking, ...ready } = readiness(tools, selected, asks), possible = example && ready.possible;
  return <Modal mark={mark} title={on.length ? `${name} is ready` : `Choose what ${name} can do`} onEscape={busy ? undefined : done} actions={picked.length || !on.length
    ? <><button type="button" class="btn" disabled={busy} onClick={done}>{on.length ? "Skip" : "Later"}</button>
      <button type="button" class="btn primary" disabled={busy || !picked.length} onClick={() => save([...selected, ...picked])}>{busy ? "Turning on…" : `Turn on ${picked.length || ""}`.trim()}</button></>
    : ask && possible ? <><button type="button" class="btn" onClick={done}>Done</button><button type="button" class="btn primary" onClick={() => ask(example!)}>Ask it now</button></>
      : <button type="button" class="btn primary" onClick={done}>Done</button>}>
    {!!on.length && possible && <div class="plugin-ask"><span class="sub">You can now ask</span><p>{example}</p></div>}
    {!!lacking.length && <div class="plugin-ask"><span class="sub">To ask this, also turn on {lacking.map(tool => tool.name.replaceAll("_", " ")).join(", ")}</span><p>{example}</p>
      <button type="button" class="link" disabled={busy} onClick={() => setPicked([...new Set([...picked, ...lacking.map(tool => tool.name)])])}>Select {lacking.length === 1 ? "it" : "them"}</button></div>}
    {!!on.length && <div class="plugin-what good"><Check size={18} /><div><p role="status">{plural(on.length, "function")} ready.{!possible && !lacking.length && " Ask for what you need in a session, Octave picks the right one."}</p>
      <p class="sub">{on.slice(0, 6).map(tool => tool.name.replaceAll("_", " ")).join(", ")}{on.length > 6 ? ` and ${on.length - 6} more` : ""}</p></div></div>}
    {!!off.length && <Choices title="Can change something" tools={off} picked={picked} pick={setPicked} busy={busy} />}
    {!!skipped.length && <p class="sub">Not supported yet: {skipped.join(", ")}.</p>}
    {error}
  </Modal>;
}

/** Des cases, une par fonction : son nom lisible, puis ce que l'éditeur en dit. */
function Choices({ title, tools, picked, pick, busy }: { title: string; tools: PluginTool[]; picked: string[]; pick(names: string[]): void; busy: boolean }) {
  const names = tools.map(tool => tool.name), all = names.every(name => picked.includes(name));
  return <fieldset class="plugin-choices" disabled={busy}><legend>{title}</legend>
    {tools.length > 3 && <button type="button" class="link" onClick={() => pick(all ? picked.filter(name => !names.includes(name)) : [...new Set([...picked, ...names])])}>{all ? "Clear all" : `Select all ${tools.length}`}</button>}
    {tools.map(tool => <label class="plugin-check" key={tool.name}>
      <input type="checkbox" aria-label={tool.name} checked={picked.includes(tool.name)} onChange={event => pick(event.currentTarget.checked ? [...picked, tool.name] : picked.filter(name => name !== tool.name))} />
      <span><strong>{tool.name.replaceAll("_", " ")}</strong><br /><span class="sub">{tool.description}</span></span>
    </label>)}
  </fieldset>;
}

function SignIn({ mark, bots, plugin, name, reason, cancel, needsKey, done }: Framed & { bots: BotsStore; plugin: Plugin; name: string; reason?: string; cancel(): void; /** Relit où se connecter : une autre page, ou une clé si le service refuse les applications. */ needsKey(why: string): Promise<boolean>; done(): void }) {
  const act = useBotAct(bots, `profile/signin/${plugin.id}`), { host: site, server } = plugin.mcp!.signIn!, google = markOf(plugin)?.google;
  const [attempt, setAttempt] = useState<string>(), [launch, setLaunch] = useState<string>(), [opened, setOpened] = useState(false), [error, setError] = useState(reason);
  const base = { action: "plugin-signin", bot: "profile", plugin: plugin.id } as const;
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => {
    if (!attempt) return;
    let timer: number | undefined, over = false;
    const poll = async () => {
      try {
        const reply = await bots.call({ ...base, operation: "poll", attempt });
        if (over) return;
        if (reply.done) { over = true; done(); return; }
        setLaunch(reply.launch); timer = window.setTimeout(poll, 700);
      } catch (cause) {
        if (over) return;
        over = true;
        const why = cause instanceof Error ? cause.message : "Sign-in failed. Start again.";
        if (await needsKey(why) || !alive.current) return;
        setError(why); setAttempt(undefined); setLaunch(undefined); setOpened(false);
      }
    };
    void poll();
    return () => { clearTimeout(timer); if (!over) void bots.call({ ...base, operation: "cancel", attempt }).catch(() => {}); over = true; };
  }, [attempt]);
  const start = async () => {
    setError(undefined);
    const now = (await bots.call({ action: "plugins", bot: "profile" }).catch(() => undefined))?.plugins.find(item => item.id === plugin.id);
    const reply = now?.revision && await act.run("start", { ...base, operation: "start", revision: now.revision, consent: true, host: site });
    if (reply && reply.attempt) { if (alive.current) setAttempt(reply.attempt); else void bots.call({ ...base, operation: "cancel", attempt: reply.attempt }).catch(() => {}); }
  };
  const safe = launch && /^http:\/\/127\.0\.0\.1:\d+\/start\/[\w-]{43}$/.test(launch);
  return <Modal mark={mark} title={opened ? "Finish in your browser" : `Sign in to ${name}`} onEscape={cancel} actions={<><button type="button" class="btn" onClick={cancel}>Cancel</button>
    {safe ? <a href={launch} class={`btn ${opened ? "" : "primary"}`} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(true)}>{opened ? "Open the page again" : `Open ${site} ↗`}</a>
      : <button type="button" class="btn primary" disabled={!!act.busy || !!attempt} onClick={() => void start()}>{attempt || act.busy ? "Preparing…" : error ? "Start again" : "Continue"}</button>}</>}>
    {opened ? <p role="status">Waiting for your approval on {site}. Octave continues on its own, there is nothing to copy back.</p>
      : <p>{name} asks for your account. You sign in on <strong>{site}</strong>, in this computer’s browser. Octave never sees your password.</p>}
    {server && <p class="plugin-caution">{server} is on another site than {site}. It will get the access you approve. Continue only if you trust both.</p>}
    {google && <p>{google} What it reads in a session goes to the AI model you use there.</p>}
    <p class="sub">Only {site} should ask you to approve Octave. If another site does, cancel. Your access is kept encrypted on this computer, and removing the plugin {google ? "deletes it here. To end it at Google too, remove Octave from your Google Account" : "ends it"}.</p>
    {error && <p class="bad-text" role="alert">{error}</p>}
    <Refusal act={act} />
  </Modal>;
}

function Key({ mark, keyPage, bots, plugin, name, reason, cancel, done }: Framed & { keyPage?: string; bots: BotsStore; plugin: Plugin; name: string; reason?: string; cancel(): void; done(): void }) {
  const act = useBotAct(bots, `profile/key/${plugin.id}`), site = plugin.mcp!.signIn!.host;
  return <Modal mark={mark} title={`${name} needs a key`} onEscape={cancel} actions={<><button type="button" class="btn" onClick={cancel}>Cancel</button>
    <button type="submit" form="plugin-key" class="btn primary" disabled={!!act.busy}>{act.busy ? "Saving…" : "Connect"}</button></>}>
    <form id="plugin-key" class="plugin-form" method="post" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      const key = String(new FormData(event.currentTarget).get("key"));
      void (async () => {
        const now = (await bots.call({ action: "plugins", bot: "profile" }).catch(() => undefined))?.plugins.find(item => item.id === plugin.id);
        if (now?.revision && await act.run("key", { action: "plugin-signin", bot: "profile", plugin: plugin.id, operation: "key", revision: now.revision, key }) && act.here()) done();
      })();
    }}>
      {reason && <p class="bad-text" role="alert">{reason}</p>}
      <p>{keyPage ? <>{name} does not let apps sign in on their own. Create a personal token, then paste it here. <KeyPage at={keyPage} /></>
        : markOf(plugin)?.google ? "Octave opens Google’s sign-in page only with its own Google app, and google-client.json is not in its settings folder. Add it, then start again. If you already have an access token for this service, paste it here."
        : `${site} does not let apps sign in on their own. Create a key or a personal token in your account there, then paste it here.`}</p>
      <Fields busy={!!act.busy}><label class="name">Key or token<input class="field" type="password" name="key" required autoComplete="new-password" spellcheck={false} /></label></Fields>
      <p class="sub">Octave keeps it encrypted on this computer and sends it only to {site}.</p>
    </form>
    <Refusal act={act} />
  </Modal>;
}
