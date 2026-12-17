import { navigate } from "../../app/history.ts";
import type { Section } from "../../app/route.ts";
import { Sandbox } from "./Sandbox.tsx";
import { useEffect, useState } from "preact/hooks";
import { THEMES, THEME_LABEL } from "../../preferences/theme.ts";
import type { Theme, ThemeControl } from "../../preferences/theme.ts";
import type { EngineClient } from "../../protocol/client.ts";
import type { AppState } from "../../store/state.ts";
import { formatTokens } from "../../lib/context.ts";
import { CompactSelect } from "../../components/providers/ContextPanel.tsx";
import { EFFORT_CHOICES, EffortSelect, ModelSelect, Provider, effortLabel } from "../../components/providers/Providers.tsx";
import { useRequest } from "../../hooks/use-request.ts";
import { ProviderAnalytics, useProviderUsage } from "../../components/providers/ProviderUsage.tsx";

const sections = [["providers", "Fournisseurs"], ["model", "Modèle, effort et contexte"], ["sandbox", "Sandbox des sous-agents"], ["appearance", "Apparence"]] as const;

/** Réglages : chaque ligne dit où sa valeur est enregistrée. */
export function Settings({ state, client, live, theme, section = "providers" }: { section?: Section; state: AppState; client: EngineClient; live: boolean; theme?: ThemeControl }) {
  const [chosen, setChosen] = useState<Theme>(theme?.get() ?? "system");
  useEffect(() => theme?.subscribe(setChosen), [theme]);
  const request = useRequest(client);
  const settings = state.settings, compaction = settings?.compaction;
  const turn = state.session?.activity === "turn";
  const usage = useProviderUsage(state, client, live && section === "providers");
  return (
    <div class="settings">
      <nav class="settings-nav" aria-label="Rubriques">
        {sections.map(([id, label]) => <button key={id} class={`nav-row ${section === id ? "on" : ""}`} aria-current={section === id ? "page" : undefined} onClick={() => navigate({ page: "settings", section: id }, { replace: id === section })}>{label}</button>)}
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
        {settings && section === "sandbox" && <Sandbox state={state} client={client} live={live} />}
        {settings && section === "providers" && (
          <>
            <h2 class="settings-heading">Fournisseurs</h2>
            {settings.providers.map(provider => (
              <div key={provider.id}>
                <Provider provider={provider} step={state.auth[provider.id]} client={client} place={settings.storage} />
                {provider.connection !== "none" && (
                  <details class="usage-fold">
                    <summary class="sub">Quotas et consommation de {provider.name}</summary>
                    <ProviderAnalytics usage={state.providerUsage} providerId={provider.id} error={usage.error} live={live} />
                  </details>
                )}
              </div>
            ))}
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
              <EffortSelect id="defaut-effort" value={settings.defaults.effort ?? ""} levels={EFFORT_CHOICES} empty="Réglage d’origine (max)" disabled={request.busy || !live} onChange={effort => request.run({ type: "set_default", effort })} />
            </div></div>
            <h2 class="settings-heading">Compactage automatique</h2>
            {!compaction && <p class="sub pad-top">Ce moteur ne publie pas le réglage du compactage automatique.</p>}
            {compaction && (compaction.enabled && compaction.automatic !== undefined ? (
              <div class="provider row-like"><div class="provider-head">
                <div class="grow-wide"><label class="provider-name" for="reglage-seuil">Seuil de cette session</label>
                  <div class="sub">{turn ? "Modifiable à la fin du tour." : `Le contexte est résumé dès ${formatTokens(compaction.compactAt ?? compaction.automatic)} jetons, sur une fenêtre de ${formatTokens(compaction.window)}.`}</div></div>
                <span class="pill plain">Cette session</span>
                <CompactSelect id="reglage-seuil" value={compaction.chosen} automatic={compaction.automatic} origin={`Seuil d’origine · ${formatTokens(compaction.automatic)}`}
                  disabled={turn || request.busy || !live} onChange={compactAt => request.run({ type: "configure", compactAt })} />
              </div></div>
            ) : (
              <p class="sub pad-top">Compaction désactivée pour cette session (--compaction off) : il n’y a pas de seuil à régler ici.</p>
            ))}
            {compaction && (
              <div class="provider row-like"><div class="provider-head">
                <div class="grow-wide"><label class="provider-name" for="defaut-seuil">Seuil par défaut</label><div class="sub">Pour les prochaines sessions ; la fenêtre de leur modèle le borne.</div></div>
                <span class="pill plain">Global · {settings.storage}</span>
                <CompactSelect id="defaut-seuil" value={settings.defaults.compactAt} automatic={compaction.automatic ?? compaction.window} origin="Seuil d’origine du modèle"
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
