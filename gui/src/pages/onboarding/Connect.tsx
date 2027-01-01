import { useEffect, useRef, useState } from "preact/hooks";
import { Provider } from "../../components/providers/Providers.tsx";
import { LogoBerth, Passage } from "../../particles/Particles.tsx";
import type { EngineClient } from "../../protocol/client.ts";
import type { ProviderAccess } from "../../protocol/frames.ts";
import type { AppState, AuthProgress } from "../../store/state.ts";

// La redirection OAuth peut recharger l’onglet. Ne retenir que la tuile choisie pour ce moteur, jamais de clé ni de lien.
const intent = (session: string) => `octave:connecting:${session}`;
export function pendingProvider(session?: string) {
  try { return session && sessionStorage.getItem(intent(session)) || undefined; } catch { return undefined; }
}

export function Connect({ state, client, live, onLater, onFinish }: {
  state: AppState; client: EngineClient; live: boolean; onLater(): void; onFinish(): void;
}) {
  const settings = state.settings!, session = state.session?.id, auth = state.auth;
  const heading = useRef<HTMLHeadingElement>(null), alert = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState(() => pendingProvider(session));
  const [failure, setFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState<string>();
  const active = settings.providers.find(item => item.id === pending);
  // Un nouvel essai peut commencer alors que la dernière erreur figure encore dans le store.
  const previous = useRef<AuthProgress | undefined>(undefined);
  const progress = pending ? auth[pending] : undefined;
  const step = progress === previous.current ? undefined : progress?.state;
  const remember = (id?: string) => {
    previous.current = id ? auth[id] : undefined;
    setPending(id);
    setFailure(undefined);
    try {
      if (session) { if (id) sessionStorage.setItem(intent(session), id); else sessionStorage.removeItem(intent(session)); }
    } catch { /* La connexion continue en mémoire. */ }
  };
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { if (failure) alert.current?.focus(); }, [failure]);
  const confirm = (provider: ProviderAccess) => {
    // Le moteur publie avant son accusé. Lire le store déjà réduit, pas la capture du rendu précédent.
    const latest = state.settings;
    remember();
    if (latest?.defaults.onboarded && latest.available && latest.model.startsWith(`${provider.id}/`)
        && latest.providers.some(item => item.id === provider.id && item.connection === provider.connection)) onFinish();
    else { setFailure("Connection changed. Choose a provider again."); setSaving(false); }
  };
  const finish = async (provider: ProviderAccess) => {
    if (provider.connection === "none") return;
    setSaving(true);
    const result = await client.request({ type: "onboard", provider: provider.id, connection: provider.connection });
    if (result.ok) confirm(provider);
    else { remember(); setFailure(result.reason); setSaving(false); }
  };
  // Les réglages et l’accusé arrivent séparément. Ne pas partir sur l’ancienne valeur, ni sur une autre connexion.
  useEffect(() => {
    if (!live) return;
    if (saving || !active) return;
    if (step === "failed") { remember(); return; }
    if (active.connection !== "none" && (!step || step === "done")) {
      if (active.connection === active.method) void finish(active);
      else { remember(); setFailure("Connection changed. Choose a provider again."); }
    }
  }, [live, active, step, saving, settings]);
  const later = async () => {
    setSaving(true);
    remember();
    if (step && step !== "done" && step !== "failed") await client.request({ type: "login_cancel" });
    const result = await client.request({ type: "onboard", later: true });
    if (!result.ok && session) {
      try { sessionStorage.setItem(`octave:later:${session}`, "1"); } catch { /* Profil en lecture seule : laisser sortir malgré tout. */ }
    }
    onLater();
  };
  return (
    <main class="onboarding">
      <LogoBerth role="back" id="wizard" />
      <Passage id="connect" />
      <div class="wizard-pane">
        <div class="wizard-top"><span class="brand-small">Octave</span><button class="btn" disabled={!!verifying || saving || !live} onClick={later}>Later</button></div>
        <div class="wizard-body">
          <div>
            <h1 class="wizard-title" ref={heading} tabIndex={-1}>Connect a model provider</h1>
            <p class="wizard-lead">Choose one to start. You can change the model before sending.</p>
          </div>
          {failure && <p ref={alert} tabIndex={-1} class="bad-text" role="alert">{failure}</p>}
          {saving && <p role="status">Saving your choice…</p>}
          {([["oauth", "Sign in with a subscription you have"], ["key", "Or use an API key"], ["local", "Or run models on your computer"]] as const)
            .filter(([method]) => settings.providers.some(provider => provider.method === method)).map(([method, title]) => (
            <section key={method} aria-label={title}>
              <h2 class="wizard-label">{title}</h2>
              <div class="provider-grid">
                {settings.providers.filter(provider => provider.method === method).map(provider => (
                  <fieldset key={provider.id} disabled={!live || saving || (!!verifying && verifying !== provider.id) || (!!pending && pending !== provider.id)}>
                    <Provider card provider={provider} step={auth[provider.id]} client={client}
                      onAttempt={started => remember(started ? provider.id : undefined)} onUse={() => void finish(provider)}
                      onVerify={status => {
                        setVerifying(status === "busy" ? provider.id : undefined);
                        // Ne jamais utiliser la clé d’environnement pendant la vérification d’une nouvelle clé.
                        if (status === "saved") confirm({ ...provider, connection: "key" });
                      }} />
                  </fieldset>
                ))}
              </div>
            </section>
          ))}
          <p class="sub">Octave stores its own credentials in {settings.storage || "its settings folder"}. It does not read Pi or Codex credentials. If sign-in fails, Octave never switches to another provider or a paid key automatically.</p>
        </div>
      </div>
    </main>
  );
}
