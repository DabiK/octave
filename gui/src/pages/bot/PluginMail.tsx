import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Confirm, Fields, Pending, Refusal } from "../../components/bots/parts.tsx";
import { useBotAct, useBotData } from "../../hooks/use-bots.ts";
import type { BotsStore } from "../../store/bots.ts";

type Props = { account?: string; bots: BotsStore; bot: string; refresh(): void };

export function PluginMail({ bots, bot, refresh, account }: Props) {
  return bot === "profile" ? <ProfileAccount account={account} bots={bots} bot={bot} refresh={refresh} />
    : <BotAccount account={account} key={bot} bots={bots} bot={bot} refresh={refresh} />;
}

function ProfileAccount({ bots, bot, refresh, account: expected }: Props) {
  const { data, error, stale, again } = useBotData(bots, "profile/mail", () => bots.call({ action: "plugin-mail", bot: "profile" }));
  const act = useBotAct(bots, "profile/mail");
  const [removing, setRemoving] = useState<string>();
  if (error || !data || stale) return <Pending error={error} onRetry={again} />;
  const { connection, sources } = data;
  if (connection?.account !== expected) return <Pending error="Gmail changed. Refresh access." onRetry={refresh} />;
  const update = () => { again(); refresh(); };
  if (connection) {
    const { account, revision, available, source } = connection;
    const owner = sources.find(s => s.source === source)?.name;
    return <div>
      <p>{available ? "Connected" : "Access expired"} · {account}{owner && ` via ${owner}`}</p>
      <p class="sub">{available ? "Only sessions you allow can search. Disconnecting stops their access."
        : "The original connection or permissions changed. Disconnect here before choosing an account again."}</p>
      {removing === revision
        ? <Confirm text={source ? `Stop using ${account} in this profile? The bot keeps its connection.`
          : `Disconnect ${account}? If a bot uses the same account, or a Google plugin the same Google project, only local access will be removed.`}
          yes="Disconnect Gmail" busy={!!act.busy} onNo={() => setRemoving(undefined)} onYes={async () => {
            await act.run("remove", { action: "plugin-mail-disconnect", bot: "profile", revision, confirmed: true });
            setRemoving(undefined); update();
          }} />
        : <button type="button" class="btn" onClick={() => setRemoving(revision)}>Disconnect</button>}
      <Refusal act={act} />
    </div>;
  }
  return <div>
    {!!sources.length && <>
      <p class="sub">Reuse search only, without copying the bot’s credentials. The bot keeps its permissions. Choose which sessions can search separately.</p>
      {sources.map(({ source, name, revision, account }) => <div key={source}>
        <p>{account} · {name}</p>
        <button type="button" class="btn" disabled={!!act.busy} onClick={async () => {
          await act.run("reuse", { action: "plugin-mail-reuse", bot: "profile", source, revision });
          update();
        }}>Use {account} for search</button>
      </div>)}
    </>}
    <Refusal act={act} />
    <Connect key={bot} bots={bots} bot={bot} refresh={update} />
  </div>;
}

function BotAccount({ bots, bot, refresh, account: expected }: Props) {
  const { data, error, stale, again } = useBotData(bots, `${bot}/mail`, () => bots.call({ action: "get", bot }));
  if (error || !data || stale) return <Pending error={error} onRetry={again} />;
  const { name, gmail } = data.bot;
  if (gmail?.account !== expected) return <Pending error="Gmail changed. Refresh access." onRetry={refresh} />;
  if (!gmail) return <Connect bots={bots} bot={bot} refresh={() => { again(); refresh(); }} />;
  return <div>
    <p>{gmail.disabled ? "Disabled" : "Connected"} · {gmail.account} · {name}</p>
    <p class="sub">{!gmail.grants.includes("search")
      ? "This bot’s Google consent does not include search. To keep its permissions and drafts, connect Google separately for standard sessions in this profile."
      : gmail.disabled ? "Search is paused. Restoring the bot’s Gmail connection would resume all its existing permissions, not just search."
        : "Search is authorized. Turning off this plugin does not remove the bot’s existing Gmail permissions."}</p>
  </div>;
}

// Ne jamais stocker le fichier dans le store ni utiliser les URL qu’il contient.
async function desktop(file?: File) {
  if (!file || file.size > 64 * 1024) throw Error();
  const { installed } = JSON.parse(await file.text());
  const clientId: unknown = installed?.client_id, clientSecret: unknown = installed?.client_secret;
  if (typeof clientId !== "string" || typeof clientSecret !== "string" || !clientId.trim() || !clientSecret.trim() ||
      clientId.length > 512 || clientSecret.length > 512) throw Error();
  return { clientId, clientSecret };
}

function poll({ bots, bot }: Props, id: string, cancel = false) {
  return bot === "profile" ? bots.call({ action: "plugin-mail-authorization", bot, id, cancel })
    : bots.call({ action: "authorization", bot, id, cancel });
}

function Connect(props: Props) {
  const { bots, bot } = props;
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const alive = useRef(true);
  useLayoutEffect(() => () => { alive.current = false; }, []);
  const start = async (file?: File) => {
    setBusy(true); setError(undefined);
    try {
      const client = await desktop(file).catch(() => undefined);
      if (!alive.current) return;
      if (!client) { setError("Choose a Google Desktop app client JSON file (up to 64 KB)."); return; }
      const { id } = bot === "profile" ? await bots.call({ action: "plugin-mail-authorize", bot, ...client })
        : await bots.call({ action: "authorize", bot, type: "gmail", grants: ["search"], ...client });
      if (!alive.current) { await poll(props, id, true); return; }
      setAttempt(id);
    } catch { setError("Could not start Google sign-in. Check the client file and finish any other connection attempt."); }
    finally { setBusy(false); }
  };
  if (!open) return <button type="button" class="btn" onClick={() => setOpen(true)}>Connect Google</button>;
  if (attempt) return <SignIn {...props} id={attempt} close={() => { setAttempt(undefined); setOpen(false); props.refresh(); }} />;
  return <form method="post" autoComplete="off" onSubmit={event => {
    event.preventDefault();
    const file = event.currentTarget.querySelector("input")?.files?.[0];
    event.currentTarget.reset();
    void start(file);
  }}>
    <p>Octave has no bundled Google client. In <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener noreferrer">Google Cloud</a>, enable the Gmail API, configure consent and download a Desktop app OAuth client as JSON.</p>
    <p class="sub">Google requires read-only Gmail access. Octave will only search for message IDs. {bot === "profile"
      ? "Connecting does not give any session access." : "This also authorizes the bot’s native Gmail search, independently of the plugin."}</p>
    <p class="sub">Use a trusted computer. Credentials are saved in private files on the service host, accessible to programs running as the same user.</p>
    <Fields busy={busy}>
      <label class="name">Desktop client JSON<input class="field" type="file" accept=".json,application/json" required /></label>
      <div class="sheet-foot">
        <button class="btn primary" type="submit">Continue with Google</button>
        <button class="btn" type="button" onClick={() => { setError(undefined); setOpen(false); }}>Cancel</button>
      </div>
    </Fields>
    {error && <p role="alert" class="bad-text">{error}</p>}
  </form>;
}

function SignIn(props: Props & { id: string; close(): void }) {
  const { bots, bot, id, close } = props;
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const ended = useRef(false);
  useEffect(() => {
    let timer: number | undefined;
    const check = async () => {
      try {
        const state = await poll(props, id);
        if (ended.current) return;
        if (state.done) { ended.current = true; close(); return; }
        setUrl(state.url);
        timer = window.setTimeout(check, 1200);
      } catch { setError("Google sign-in did not finish. Check your client, Gmail API and Google consent, then try again."); }
    };
    void check();
    return () => {
      clearTimeout(timer);
      if (!ended.current) void poll(props, id, true).catch(() => {});
      ended.current = true;
    };
  }, [bots, bot, id]);
  return <div>
    {error ? <p role="alert" class="bad-text">{error}</p> : <>
      <p role="status">Sign in on this computer to allow Gmail search. Keep this page open.</p>
      {url?.startsWith("https://accounts.google.com/") && <a class="btn primary" href={url} target="_blank" rel="noopener noreferrer">Open Google</a>}
    </>}
    <button type="button" class="btn" onClick={close}>{error ? "Back" : "Cancel"}</button>
  </div>;
}
