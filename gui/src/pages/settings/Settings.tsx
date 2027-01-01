import { LogoBerth } from "../../particles/Particles.tsx";
import { navigate } from "../../app/history.ts";
import type { Section } from "../../app/route.ts";
import { Discover, type DiscoveryRequest } from "./Discover.tsx";
import { WorkerModels } from "./WorkerModels.tsx";
import { Sandbox } from "./Sandbox.tsx";
import { Servers } from "./Servers.tsx";
import { Updates } from "./Updates.tsx";
import type { ServersControl } from "../../hooks/use-servers.ts";
import type { Launcher } from "../../protocol/launcher.ts";
import type { UpdatesStore } from "../../store/updates.ts";
import { Setup } from "./Setup.tsx";
import { useEffect, useState } from "preact/hooks";
import { THEMES, THEME_LABEL } from "../../preferences/theme.ts";
import type { Theme, ThemeControl } from "../../preferences/theme.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { ProviderAccess } from "../../protocol/frames.ts";
import type { AppState } from "../../store/state.ts";
import { Search } from "../../components/content/icons.tsx";
import { BudgetControls } from "../../components/providers/BudgetControls.tsx";
import { CompactSelect } from "../../components/providers/ContextPanel.tsx";
import { EFFORT_CHOICES, EffortSelect, ModelSelect, MoreProviders, Provider, isFolded, matchesProvider, useJustDisconnected } from "../../components/providers/Providers.tsx";
import { useRequest } from "../../hooks/use-request.ts";
import { ProviderAnalytics, useProviderUsage } from "../../components/providers/ProviderUsage.tsx";

const sections = [["setup", "Setup"], ["providers", "Providers"], ["model", "Model, effort and context"], ["workers", "Worker models"], ["discovery", "Discover"], ["sandbox", "Subagent sandbox"], ["servers", "Servers"], ["appearance", "Appearance"], ["updates", "Updates"]] as const;

/** Réglages : chaque ligne dit où sa valeur est enregistrée. */
export function Settings({ state, client, live, theme, discoveryRequest, section: chosenSection, servers, launcher, updates, onIntroduction }: { servers: ServersControl; updates: UpdatesStore; launcher?: Launcher; onIntroduction(): void; discoveryRequest: DiscoveryRequest; section?: Section; state: AppState; client: EngineClient; live: boolean; theme?: ThemeControl }) {
  const [switchError, setSwitchError] = useState<string>();
  const section = chosenSection ?? "setup";
  const [chosen, setChosen] = useState<Theme>(theme?.get() ?? "system");
  useEffect(() => theme?.subscribe(setChosen), [theme]);
  // Another engine or the CLI can change this installation's opt-in, and a local model can be installed meanwhile.
  useEffect(() => {
    if (!live || (section !== "setup" && section !== "discovery" && section !== "workers" && section !== "model")) return;
    const refresh = () => { void client.request({ type: "settings" }); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [client, live, section]);
  const request = useRequest(client);
  const settings = state.settings, compaction = settings?.compaction, budget = settings?.defaultBudget;
  const originalAdvisor = settings?.originalAdvisor && (settings.models.find(model => model.id === settings.originalAdvisor)?.name || settings.originalAdvisor);
  const usage = useProviderUsage(state, client, live && section === "providers");
  // Le même ordre qu'au premier lancement : les abonnements, les clés, puis les modèles locaux.
  const providers = (["oauth", "key", "local"] as const).flatMap(method => settings?.providers.filter(provider => provider.method === method) ?? []);
  const connectedProviders = providers.filter(provider => provider.connection !== "none"), otherProviders = providers.filter(provider => provider.connection === "none");
  // La recherche ne porte que sur les fournisseurs à ajouter, repliés compris : ceux qui servent déjà restent en tête.
  const [allProviders, setAllProviders] = useState(false), [providerQuery, setProviderQuery] = useState("");
  const left = useJustDisconnected(providers), searching = otherProviders.length > 0 && providerQuery.trim() !== "";
  const folded = otherProviders.filter(provider => isFolded(provider) && !left.has(provider.id)), matches = otherProviders.filter(provider => matchesProvider(provider, providerQuery));
  const shown = (provider: ProviderAccess) => left.has(provider.id) || (searching ? matches.includes(provider) : allProviders || !folded.includes(provider));
  const visible = otherProviders.filter(shown).length;
  return (
    <div class="settings">
      <LogoBerth role="back" id="settings" plain />
      <nav class="settings-nav" aria-label="Sections">
        {/* /settings n'est qu'une entrée : y choisir une rubrique la remplace, et Précédent rend la page d'avant les réglages. */}
        {sections.map(([id, label]) => <button key={id} class={`nav-row ${section === id ? "on" : ""}`} aria-current={section === id ? "page" : undefined} onClick={() => navigate({ page: "settings", section: id }, { replace: !chosenSection || id === section })}>{label}</button>)}
      </nav>
      <section class="settings-body">
        <h1 class="settings-title">Settings</h1>
        {launcher?.host && <div class="access neutral"><span class="grow-wide">{section === "appearance" || section === "updates" || section === "servers" ? "This app · Local" : `Settings on ${launcher.host}`}</span>
          <button class="btn" onClick={() => void launcher.at!("").attach!().catch(error => setSwitchError(error.message))}>Local settings</button></div>}
        {switchError && <p role="alert" class="bad-text">{switchError}</p>}
        {section === "providers" ? <p class="sub">Keys and sign-ins are saved in {settings?.storage || "the Octave settings folder"}, for every project.</p>
          : section !== "setup" && section !== "updates" && section !== "servers" && <p class="sub">Each row shows where the setting is saved.</p>}
        {section === "updates" && <Updates updates={updates} launcher={launcher} />}
        {section === "servers" && <Servers servers={servers} launcher={launcher} />}
        {section === "appearance" && (
          <>
            <h2 class="settings-heading">Appearance</h2>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><div class="provider-name" id="theme-label">Theme</div><div class="sub">“System” follows your computer’s light or dark mode.</div></div>
              <span class="pill plain">This app</span>
              <div class="segmented" role="radiogroup" aria-labelledby="theme-label">
                {THEMES.map(id => <button key={id} role="radio" aria-checked={chosen === id} class={chosen === id ? "on" : ""} disabled={!theme} onClick={() => theme?.set(id)}>{THEME_LABEL[id]}</button>)}
              </div>
            </div></div>
          </>
        )}
        {!settings && section !== "appearance" && section !== "updates" && section !== "servers" && <p class="muted pad-top">{live ? "This engine does not report its settings." : "Settings unavailable offline."}</p>}
        {settings && section === "setup" && <Setup state={state} settings={settings} client={client} live={live} discoveryRequest={discoveryRequest} onIntroduction={onIntroduction} />}
        {settings && section === "discovery" && (
          <>
            <h2 class="settings-heading">Discover</h2>
            <Discover discovery={settings.discovery} request={discoveryRequest} live={live} />
          </>
        )}
        {settings && section === "workers" && <WorkerModels settings={settings} client={client} live={live} />}
        {settings && section === "sandbox" && <Sandbox state={state} client={client} live={live} />}
        {settings && section === "providers" && (
          <>
            <h2 class="settings-heading">Providers</h2>
            {/* Un seul tableau : les clés ne valent que dans leur tableau, et un fournisseur qui se connecte doit changer de place sans être recréé. */}
            <div class="provider-grid">{[
              connectedProviders.length > 0 && <h3 key="connected" class="provider-heading">Connected</h3>,
              ...connectedProviders.map(provider => (
                <div key={provider.id} class="provider-wide">
                  <Provider provider={provider} step={state.auth[provider.id]} client={client} place={settings.storage} />
                  <details class="usage-fold">
                    <summary class="sub">Quotas and usage for {provider.name}</summary>
                    <ProviderAnalytics usage={state.providerUsage} providerId={provider.id} connection={provider.connection} error={usage.error} live={live} />
                  </details>
                </div>
              )),
              otherProviders.length > 0 && <h3 key="others" class="provider-heading">Add a provider</h3>,
              otherProviders.length > 0 && (
                <div key="search" class="provider-wide provider-search">
                  <Search />
                  <input type="search" aria-label="Search providers" placeholder="Search providers" value={providerQuery} autocomplete="off" spellcheck={false}
                    onInput={event => { left.clear(); setProviderQuery(event.currentTarget.value); }} />
                </div>
              ),
              // Le compte s'annonce sans se montrer ; l'absence de résultat se lit aussi.
              <p key="found" role="status" class={searching && !matches.length ? "sub provider-wide provider-none" : "sr-only"}>
                {!searching ? "" : matches.length ? `${visible} ${visible === 1 ? "provider" : "providers"}` : `No provider to add matches “${providerQuery.trim()}”.`}
              </p>,
              // Une tuile écartée reste dans la page, seulement cachée : la clé qu'on y tapait est encore là au retour.
              ...otherProviders.map(provider => <div key={provider.id} hidden={!shown(provider)}><Provider card provider={provider} step={state.auth[provider.id]} client={client} /></div>),
              !searching && folded.length > 0 && <MoreProviders key="more" count={folded.length} open={allProviders} onToggle={() => { left.clear(); setAllProviders(!allProviders); }} />,
            ]}</div>
            {!settings.available && <p class="sub bad-text pad-top" role="alert">{settings.reason}</p>}
          </>
        )}
        {settings && section === "model" && (
          <>
            <h2 class="settings-heading">Model and effort</h2>
            <p class="sub">Change this session’s model, effort{budget && ", context window"} and compaction threshold in the composer and its Context panel.</p>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><label class="provider-name" for="defaut-modele">Default model</label><div class="sub">For future sessions in all projects.</div></div>
              <span class="pill plain">Global · {settings.storage}</span>
              <ModelSelect id="defaut-modele" value={settings.defaults.model ?? ""} settings={settings} empty="Original setting" disabled={request.busy || !live} onChange={model => request.run({ type: "set_default", model })} />
            </div></div>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><label class="provider-name" for="defaut-effort">Default effort</label><div class="sub">For future sessions.</div></div>
              <span class="pill plain">Global · {settings.storage}</span>
              <EffortSelect id="defaut-effort" value={settings.defaults.effort ?? ""} levels={EFFORT_CHOICES} empty="Original setting (medium)" disabled={request.busy || !live} onChange={effort => request.run({ type: "set_default", effort })} />
            </div></div>
            {/* Un moteur plus ancien ne publie pas cet advisor et refuserait de l'enregistrer. */}
            {originalAdvisor && (
              <div class="provider row-like"><div class="provider-head">
                <div class="grow-wide"><label class="provider-name" for="defaut-advisor">Default advisor</label><div class="sub">Gives agents a second opinion in future sessions. For this one, use <code>/advisor</code>.</div></div>
                <span class="pill plain">Global · {settings.storage}</span>
                <ModelSelect id="defaut-advisor" value={settings.defaults.advisor ?? ""} settings={settings} empty={`Original setting (${originalAdvisor})`} off="Off" disabled={request.busy || !live} onChange={advisor => request.run({ type: "set_default", advisor })} />
              </div></div>
            )}
            <h2 class="settings-heading">{budget ? "Context for future sessions" : "Auto-compaction"}</h2>
            {budget && (
              <div class="provider row-like">
                <div class="sub">Global · {settings.storage} · These choices apply to future sessions in all projects, including automatically selected models.</div>
                <BudgetControls key={`${budget.model}:${budget.source}`} budget={budget} future disabled={!live || request.busy}
                  save={choice => request.run({ type: "set_default", ...choice })} />
              </div>
            )}
            {!budget && !compaction && <p class="sub pad-top">This engine does not report its auto-compaction setting.</p>}
            {!budget && compaction && (
              <div class="provider row-like"><div class="provider-head">
                <div class="grow-wide"><label class="provider-name" for="defaut-seuil">Default threshold</label><div class="sub">For future sessions, up to the model’s context window.</div></div>
                <span class="pill plain">Global · {settings.storage}</span>
                <CompactSelect id="defaut-seuil" value={settings.defaults.compactAt} automatic={compaction.automatic ?? compaction.window} origin="Model’s original threshold"
                  disabled={request.busy || !live} onChange={compactAt => request.run({ type: "set_default", compactAt })} />
              </div></div>
            )}
            {request.error && <p class="sub bad-text pad-top" role="alert">{request.error}</p>}
          </>
        )}
      </section>
    </div>
  );
}
