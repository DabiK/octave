import { useEffect, useState } from "preact/hooks";
import { THEMES, THEME_LABEL } from "../theme.ts";
import type { Theme, ThemeControl } from "../theme.ts";
import type { EngineClient } from "../protocol/client.ts";
import type { AppState } from "../store/state.ts";
import { EffortSelect, ModelSelect, Provider, effortLabel, useRequest } from "./Providers.tsx";

const sections = [["providers", "Fournisseurs"], ["model", "Modèle et effort"], ["appearance", "Apparence"]] as const;
const later = ["Délégation", "Stockage", "Environnement", "Diagnostic"];

/** Réglages : chaque ligne dit où sa valeur est enregistrée. Seules les rubriques que le moteur sait servir sont ouvertes. */
export function Settings({ state, client, live, theme }: { state: AppState; client: EngineClient; live: boolean; theme?: ThemeControl }) {
  const [section, setSection] = useState<(typeof sections)[number][0]>("providers");
  const [chosen, setChosen] = useState<Theme>(theme?.get() ?? "system");
  useEffect(() => theme?.subscribe(setChosen), [theme]);
  const request = useRequest(client);
  const settings = state.settings;
  const turn = state.session?.activity === "turn";
  return (
    <div class="settings">
      <nav class="settings-nav" aria-label="Rubriques">
        {sections.map(([id, label]) => <button key={id} class={`nav-row ${section === id ? "on" : ""}`} aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}>{label}</button>)}
        {later.map(label => <button key={label} class="nav-row" disabled title={`${label} : à venir`}>{label}<span class="soon">à venir</span></button>)}
      </nav>
      <section class="settings-body">
        <h1 class="settings-title">Réglages</h1>
        <p class="sub">Chaque ligne indique où la valeur est enregistrée.</p>
        {section === "appearance" && (
          <>
            <h2 class="settings-heading">Apparence</h2>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><div class="provider-name" id="theme-label">Thème</div><div class="sub">« Système » suit le réglage clair ou sombre de l’ordinateur.</div></div>
              <span class="pill plain">Ce navigateur</span>
              <div class="segmented" role="radiogroup" aria-labelledby="theme-label">
                {THEMES.map(id => <button key={id} role="radio" aria-checked={chosen === id} class={chosen === id ? "on" : ""} disabled={!theme} onClick={() => theme?.set(id)}>{THEME_LABEL[id]}</button>)}
              </div>
            </div></div>
          </>
        )}
        {!settings && section !== "appearance" && <p class="muted pad-top">{live ? "Ce moteur ne publie pas ses réglages." : "Réglages indisponibles hors ligne."}</p>}
        {settings && section === "providers" && (
          <>
            <h2 class="settings-heading">Fournisseurs</h2>
            {settings.providers.map(provider => <Provider key={provider.id} provider={provider} step={state.auth[provider.id]} client={client} place={settings.storage} />)}
            {!settings.available && <p class="sub bad-text pad-top" role="alert">{settings.reason}</p>}
          </>
        )}
        {settings && section === "model" && (
          <>
            <h2 class="settings-heading">Modèle et effort</h2>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><label class="provider-name" for="reglage-modele">Modèle de cette session</label><div class="sub">{turn ? "Modifiable à la fin du tour." : "Les workers en héritent."}</div></div>
              <span class="pill plain">Cette session</span>
              <ModelSelect id="reglage-modele" value={settings.model} settings={settings} disabled={turn || request.busy || !live} onChange={model => request.run({ type: "configure", model })} />
            </div></div>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><label class="provider-name" for="reglage-effort">Effort de cette session</label>
                <div class="sub">{settings.effectiveEffort === settings.effort ? "Effort de raisonnement de la session." : `Ce modèle applique « ${effortLabel[settings.effectiveEffort] ?? settings.effectiveEffort} ».`}</div></div>
              <span class="pill plain">Cette session</span>
              <EffortSelect id="reglage-effort" value={settings.effort} levels={settings.efforts} disabled={turn || request.busy || !live} onChange={effort => request.run({ type: "configure", effort })} />
            </div></div>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><label class="provider-name" for="defaut-modele">Modèle par défaut</label><div class="sub">Pour les prochaines sessions, dans tous tes projets.</div></div>
              <span class="pill plain">Global · {settings.storage}</span>
              <ModelSelect id="defaut-modele" value={settings.defaults.model ?? ""} settings={settings} empty="Réglage d’origine" disabled={request.busy || !live} onChange={model => request.run({ type: "set_default", model })} />
            </div></div>
            <div class="provider row-like"><div class="provider-head">
              <div class="grow-wide"><label class="provider-name" for="defaut-effort">Effort par défaut</label><div class="sub">Pour les prochaines sessions.</div></div>
              <span class="pill plain">Global · {settings.storage}</span>
              <EffortSelect id="defaut-effort" value={settings.defaults.effort ?? ""} levels={["off", "minimal", "low", "medium", "high", "xhigh", "max"]} empty="Réglage d’origine (max)" disabled={request.busy || !live} onChange={effort => request.run({ type: "set_default", effort })} />
            </div></div>
            {request.error && <p class="sub bad-text pad-top" role="alert">{request.error}</p>}
          </>
        )}
      </section>
    </div>
  );
}
