import { useEffect, useRef, useState } from "preact/hooks";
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
import { completeCommand, findCommand, parseSlash, suggestCommands } from "../../lib/commands.ts";
import type { SlashCommand } from "../../lib/commands.ts";

/** Zone de saisie : envoie au repos, réoriente pendant un tour, met en attente hors ligne, arrête le tour et exécute les commandes « / ». */
export function Composer({ engine, state, connection, client, onSteered, takeReturnedSteers, takeDrafts }: { engine: string; state: AppState; connection: ConnectionStatus; client: EngineClient;
  onSteered?(text: string): void; takeReturnedSteers?(): string[]; takeDrafts?(): string[] }) {
  const session = state.session;
  const draft = useDraft(session?.id);
  const [waiting, setWaiting] = useState<"send" | "steer" | "queued" | "command">();
  // `raw` : texte d'une commande inconnue, que l'avis offre d'envoyer tel quel (« /tmp est plein » est un message),
  // tant que la saisie n'a pas changé.
  const [notice, setNotice] = useState<{ text: string; bad: boolean; raw?: string }>();
  const [offer, setOffer] = useState<string>();
  // Un seul panneau à la fois : contexte et fournisseur s'ouvrent au même endroit.
  const [panel, setPanel] = useState<"context" | "provider">();
  const live = connection.phase === "live", turn = session?.activity === "turn", closed = session?.activity === "closed";
  const stopped = connection.phase === "stopped";
  const settings = state.settings, changing = useRequest(client);
  const text = draft.value;
  const input = useRef<HTMLTextAreaElement>(null);
  // Saisie la plus récente, lue au retour d'une commande : ce qui a été tapé entre-temps n'est jamais mêlé à la commande.
  const latest = useRef(text);
  latest.current = text;
  // Liste des commandes : proposée pendant la saisie de leur nom, fermée par Échap jusqu'au prochain changement du texte.
  // Choix et fermeture valent pour le texte où ils ont été faits : rattachés à lui, ils tombent dès qu'il change,
  // sans effet différé qui rouvrirait la liste après un Échap rapide.
  const [chosen, setChosen] = useState({ text, index: 0 });
  const [dismissed, setDismissed] = useState<string>();
  const suggestions = closed || stopped || dismissed === text ? [] : suggestCommands(text);
  const highlighted = suggestions[Math.min(chosen.text === text ? chosen.index : 0, suggestions.length - 1)];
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

  /**
   * Exécute une commande « / » ; faux si le texte n'en est pas une et doit partir comme un message.
   * `home` : premier message venu de l'accueil, absent de la saisie ; il n'y entre que s'il faut le corriger.
   */
  const command = (message: string, home: boolean): boolean => {
    const slash = parseSlash(message);
    if (!slash) return false;
    if (!findCommand(slash.name)) {
      if (home) draft.restore(message);
      setNotice({ text: `Commande inconnue : /${slash.name}. Tape / pour voir les commandes.`, bad: true, raw: message });
      return true;
    }
    setNotice(undefined);
    if (slash.name === "help") { draft.set("/"); input.current?.focus(); return true; }
    // `/compact status` du chat du terminal : l'occupation du contexte, que le panneau donne.
    if (slash.name === "context" || (slash.name === "compact" && slash.args === "status")) {
      if (!home) draft.set("");
      setPanel("context");
      return true;
    }
    // /compact : la synthèse a lieu au prochain appel du modèle ; le fil dira ce qu'elle a donné.
    const during = turn;
    setWaiting("command");
    // Vidée ici, la saisie compte comme vide au retour, même si la page n'a pas encore été redessinée.
    if (!home) { draft.show(""); latest.current = ""; }
    void client.request({ type: "compact", ...(slash.args ? { instructions: slash.args } : {}) }).then(outcome => {
      setWaiting(undefined);
      if (outcome.ok) {
        if (!home) draft.forget();
        setNotice({ text: during ? "Compaction demandée : elle aura lieu au prochain appel du modèle."
          : "Compaction demandée : elle aura lieu avant la réponse à ton prochain message.", bad: false });
        return;
      }
      const reason = outcome.reason === CANCELLED ? "" : `${outcome.reason} `;
      // Un texte tapé pendant l'attente reste seul : rendue devant lui, la commande l'emporterait comme consigne.
      if (latest.current.trim()) { setNotice({ text: `${reason}La commande n’a pas été remise dans la saisie, qui contient déjà ton texte.`, bad: true }); return; }
      draft.restore(message);
      if (reason) setNotice({ text: outcome.reason, bad: true });
    });
    return true;
  };
  /** Choix dans la liste : complète le nom, ou exécute aussitôt une commande sans argument quand `run` est vrai. */
  const pick = (picked: SlashCommand, run: boolean) => {
    if (run && !picked.argument && !waiting && !closed && !stopped) { command(`/${picked.name}`, false); return; }
    draft.set(completeCommand(picked));
    input.current?.focus();
  };

  /** `first` : premier message de l'accueil. `raw` : envoyer la saisie telle quelle, même si elle commence par « / ». */
  const submit = (first?: string, raw = false) => {
    const message = first ?? text.trim();
    if (!message || waiting || closed || stopped) return;
    // Une commande, tapée ou venue de l'accueil, ne part jamais à l'agent : ni message, ni réorientation, ni attente hors ligne.
    if (!raw && command(message, first !== undefined)) return;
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
      {notice && (
        <div class={`notice ${notice.bad ? "bad-text" : "muted"}`} role={notice.bad ? "alert" : "status"}>
          {notice.text}
          {notice.raw !== undefined && notice.raw === text.trim() && <>{" "}<button class="link" onClick={() => submit(undefined, true)}>L’envoyer comme message</button></>}
        </div>
      )}
      {offer !== undefined && (
        <div class="notice muted" role="status">
          Un widget propose « {offer.length > 80 ? `${offer.slice(0, 80)}…` : offer} ». Ta saisie est gardée.{" "}
          <button class="link" onClick={() => { draft.set(offer); setOffer(undefined); }}>Remplacer ma saisie</button>{" · "}
          <button class="link" onClick={() => setOffer(undefined)}>Ignorer</button>
        </div>
      )}
      {highlighted && (
        <ul class="cmd-menu" id="commandes" role="listbox" aria-label="Commandes">
          {suggestions.map(item => (
            <li key={item.name} id={`commande-${item.name}`} role="option" aria-selected={item === highlighted} class={item === highlighted ? "on" : ""}
              onMouseDown={event => { event.preventDefault(); pick(item, false); }}>
              <span class="cmd-name">/{item.name}</span>
              {item.argument && <span class="cmd-arg">{item.argument}</span>}
              <span class="sub">{item.description}</span>
            </li>
          ))}
        </ul>
      )}
      <div class="composer">
        <label class="sr-only" for="message">Message</label>
        <textarea id="message" ref={input} rows={2} value={text} placeholder={placeholder} disabled={closed || stopped}
          aria-autocomplete="list" aria-controls={highlighted ? "commandes" : undefined} aria-activedescendant={highlighted ? `commande-${highlighted.name}` : undefined}
          onInput={event => { latest.current = event.currentTarget.value; setDismissed(undefined); draft.set(event.currentTarget.value); }}
          onKeyDown={event => {
            if (highlighted && !event.isComposing) {
              const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (move) {
                event.preventDefault();
                setChosen({ text, index: (suggestions.indexOf(highlighted) + move + suggestions.length) % suggestions.length });
                return;
              }
              if ((event.key === "Tab" || event.key === "Enter") && !event.shiftKey) { event.preventDefault(); pick(highlighted, event.key === "Enter"); return; }
              // Échap ferme la liste seule : les panneaux ouverts au-dessus de la saisie restent.
              if (event.key === "Escape") { event.stopPropagation(); setDismissed(text); return; }
            }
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
          {waiting && <span class="meta">{waiting === "steer" ? "Correction en cours d’envoi…" : waiting === "command" ? "Envoi de la commande…" : "Envoi…"}</span>}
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
