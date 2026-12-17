import { useEffect, useState } from "preact/hooks";
import { takePending } from "../../protocol/launcher.ts";
import { CANCELLED } from "../../protocol/client.ts";
import type { ConnectionStatus, EngineClient } from "../../protocol/client.ts";
import { useDraft } from "../../hooks/index.ts";
import type { AppState } from "../../store/state.ts";
import { placeProposal } from "../../store/widget-guard.ts";
import { ContextGauge } from "../providers/ContextPanel.tsx";
import { ProviderGauge } from "../providers/ProviderUsage.tsx";
import { Send, Stop } from "../content/icons.tsx";
import { EffortSelect, ModelSelect } from "../providers/Providers.tsx";
import { useRequest } from "../../hooks/use-request.ts";

/** Zone de saisie : envoie au repos, réoriente pendant un tour, met en attente hors ligne, et arrête le tour. */
export function Composer({ engine, state, connection, client, onSteered, takeReturnedSteers, takeDrafts }: { engine: string; state: AppState; connection: ConnectionStatus; client: EngineClient;
  onSteered?(text: string): void; takeReturnedSteers?(): string[]; takeDrafts?(): string[] }) {
  const session = state.session;
  const draft = useDraft(session?.id);
  const [waiting, setWaiting] = useState<"send" | "steer" | "queued">();
  const [notice, setNotice] = useState<{ text: string; bad: boolean }>();
  const [offer, setOffer] = useState<string>();
  // Un seul panneau à la fois : contexte et fournisseur s'ouvrent au même endroit.
  const [panel, setPanel] = useState<"context" | "provider">();
  const live = connection.phase === "live", turn = session?.activity === "turn", closed = session?.activity === "closed";
  const stopped = connection.phase === "stopped";
  const settings = state.settings, changing = useRequest(client);
  const text = draft.value;
  // Une information liée au tour ne survit pas à ce tour ; un refus reste jusqu'au prochain envoi.
  useEffect(() => { setNotice(current => current?.bad ? current : undefined); }, [session?.activity]);

  // Une réorientation acceptée que le tour a fini sans lire revient ici : elle n'est jamais perdue en silence.
  const returned = state.returnedSteers.length;
  useEffect(() => {
    if (!returned) return;
    const texts = takeReturnedSteers?.() ?? [];
    if (!texts.length) return;
    draft.restore(texts.join("\n"));
    setNotice({ text: "Le tour s’est terminé avant de lire ta réorientation. Elle est revenue dans la zone de saisie : envoie-la pour lancer un nouveau tour.", bad: true });
  }, [returned]);

  // Un widget propose un message : il arrive dans la zone de saisie, la personne décide de l'envoyer.
  const proposed = state.drafts.length;
  useEffect(() => {
    if (!proposed) return;
    const texts = takeDrafts?.() ?? [];
    if (!texts.length) return;
    // Une saisie en cours n'est jamais écrasée ni complétée : la proposition attend que la personne la reprenne.
    const place = placeProposal(text, texts.at(-1)!);
    if ("offer" in place) { setOffer(place.offer); setNotice(undefined); return; }
    setOffer(undefined);
    draft.set(place.fill);
    setNotice({ text: "Un widget propose ce message. Relis-le, puis envoie-le si tu es d’accord.", bad: false });
  }, [proposed]);

  const submit = (first?: string) => {
    const message = first ?? text.trim();
    if (!message || waiting || closed || stopped) return;
    const mode = live ? (turn ? "steer" : "send") : "queued";
    setNotice(undefined);
    setWaiting(mode);
    if (!first) draft.show("");
    void (mode === "steer" ? client.steer(message) : client.send(message)).then(outcome => {
      setWaiting(undefined);
      if (outcome.ok) {
        if (!first) draft.forget();
        if (mode === "steer") onSteered?.(message);
        return;
      }
      draft.restore(message);
      if (outcome.reason !== CANCELLED) setNotice({ text: `${outcome.reason} Ton message est revenu dans la zone de saisie.`, bad: true });
    });
  };
  // Le premier message de l'accueil suit le même traitement des refus qu'un envoi depuis le fil.
  const ready = live && session?.activity === "idle" && settings?.available === true && !waiting;
  useEffect(() => {
    if (!ready || !session) return;
    const pending = takePending(engine, session.id);
    if (pending) submit(pending);
  }, [ready, session?.id]);

  const stop = () => {
    void client.interrupt().then(outcome => { if (!outcome.ok) setNotice({ text: outcome.reason, bad: true }); });
  };

  if (waiting === "queued") return (
    <section class="composer-wrap" aria-label="Zone de saisie">
      <div class="composer held">
        <span class="grow-wide">Ton message est gardé en brouillon et partira à la reconnexion.</span>
        <button class="btn" onClick={() => client.unqueue()}>Modifier</button>
        <span class="chip static warn-text">Hors ligne</span>
      </div>
    </section>
  );
  const placeholder = closed ? "Session fermée : relance npm run gui pour continuer"
    : stopped ? "Moteur arrêté"
    : !live ? "Hors ligne : écris ton message, il partira à la reconnexion"
    : turn ? "Réoriente le tour en cours : l’agent lira ton message à sa prochaine décision" : "Écris un message";
  return (
    <section class="composer-wrap" aria-label="Zone de saisie">
      {session?.save && <div class="notice muted" role="status">{session.save}</div>}
      {changing.error && <div class="notice bad-text" role="alert">{changing.error}</div>}
      {notice && <div class={`notice ${notice.bad ? "bad-text" : "muted"}`} role={notice.bad ? "alert" : "status"}>{notice.text}</div>}
      {offer !== undefined && (
        <div class="notice muted" role="status">
          Un widget propose « {offer.length > 80 ? `${offer.slice(0, 80)}…` : offer} ». Ta saisie est gardée.{" "}
          <button class="link" onClick={() => { draft.set(offer); setOffer(undefined); }}>Remplacer ma saisie</button>{" · "}
          <button class="link" onClick={() => setOffer(undefined)}>Ignorer</button>
        </div>
      )}
      <div class="composer">
        <label class="sr-only" for="message">Message</label>
        <textarea id="message" rows={2} value={text} placeholder={placeholder} disabled={closed || stopped}
          onInput={event => draft.set(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); }
          }} />
        <div class="composer-bar">
          {settings ? (
            <>
              <label class="sr-only" for="saisie-modele">Modèle de la session</label>
              <ModelSelect id="saisie-modele" value={settings.model} settings={settings} disabled={!live || turn || changing.busy} onChange={model => changing.run({ type: "configure", model })} />
              <label class="sr-only" for="saisie-effort">Effort de raisonnement</label>
              <EffortSelect id="saisie-effort" value={settings.effort} levels={settings.efforts} disabled={!live || turn || changing.busy} onChange={effort => changing.run({ type: "configure", effort })} />
            </>
          ) : (
            <>
              <span class="meta" title="Modèle de la session, annoncé par le moteur">{session?.model.split("/").at(-1) || "modèle inconnu"}</span>
              {session?.effort && <span class="meta">Effort {session.effort}</span>}
            </>
          )}
          {waiting && <span class="meta">{waiting === "steer" ? "Correction en cours d’envoi…" : "Envoi…"}</span>}
          {!live && !stopped && <span class="chip static warn-text">Hors ligne</span>}
          <ContextGauge state={state} client={client} live={live} shown={panel === "context"} setShown={shown => setPanel(shown ? "context" : undefined)} />
          <ProviderGauge state={state} client={client} live={live} shown={panel === "provider"} setShown={shown => setPanel(shown ? "provider" : undefined)} />
          <button class="round" aria-label="Arrêter le tour" title="Arrêter le tour" disabled={!live || !turn} onClick={stop}><Stop /></button>
          <button class="round primary" aria-label={turn && live ? "Réorienter" : "Envoyer"} title={turn && live ? "Réorienter le tour" : "Envoyer"}
            disabled={!text.trim() || Boolean(waiting) || closed || stopped} onClick={() => submit()}><Send /></button>
        </div>
      </div>
    </section>
  );
}
