import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { takePending } from "../../protocol/launcher.ts";
import type { FirstMessage } from "../../protocol/launcher.ts";
import { AttachButton, AttachmentList, useAttachments } from "./Attachments.tsx";
import { CANCELLED } from "../../protocol/client.ts";
import type { ConnectionStatus, EngineClient } from "../../protocol/client.ts";
import { useDraft } from "../../hooks/index.ts";
import type { AppState } from "../../store/state.ts";
import { placeProposal } from "../../store/widget-guard.ts";
import { ContextGauge } from "../providers/ContextPanel.tsx";
import { ProviderGauge } from "../providers/ProviderUsage.tsx";
import { Send, Stop } from "../content/icons.tsx";
import { ModelPicker } from "../providers/ModelPicker.tsx";
import { EffortSelect } from "../providers/Providers.tsx";
import { useRequest } from "../../hooks/use-request.ts";
import { particles } from "../../particles/particles.ts";
import { completeCommand, findCommand, parseSlash, suggestCommands } from "../../lib/commands.ts";
import type { SlashCommand } from "../../lib/commands.ts";

/** Zone de saisie : envoie au repos, réoriente pendant un tour, met en attente hors ligne, arrête le tour et exécute les commandes « / ». */
export function Composer({ engine, host, sessionId, bot, state, connection, client, onBtw, onSteered, takeReturnedSteers, takeDrafts, place, moving }: { /** Serveur vers lequel la session part. */ moving?: string | false; /** Où tourne la session, et de quoi la déplacer. */ place?: ComponentChildren; host?: string; engine: string; /** Connue par l'adresse avant la réponse du moteur. */ sessionId?: string; /** Bot dont c'est la conversation. */ bot?: string; state: AppState; connection: ConnectionStatus; client: EngineClient;
  onBtw(): void; onSteered?(text: string): void; takeReturnedSteers?(): string[]; takeDrafts?(): string[] }) {
  const session = state.session;
  const draft = useDraft(session?.id ?? sessionId, bot, host, { from: session?.resumedFrom });
  const [waiting, setWaiting] = useState<"send" | "steer" | "queued" | "command">();
  // `raw` : texte d'une commande inconnue, que l'avis offre d'envoyer tel quel (« /tmp est plein » est un message),
  // tant que la saisie n'a pas changé.
  const [notice, setNotice] = useState<{ text: string; bad: boolean; raw?: string }>();
  const [offer, setOffer] = useState<string>();
  // Un seul panneau à la fois : contexte et fournisseur s'ouvrent au même endroit.
  const [panel, setPanel] = useState<"context" | "provider">();
  const live = connection.phase === "live", turn = session?.activity === "turn", closed = session?.activity === "closed";
  const stopped = connection.phase === "stopped";
  const owner = bot ?? session?.id;
  const attachments = useAttachments(!!waiting || closed || stopped, host && owner ? `${host}/${owner}` : owner);
  const settings = state.settings, changing = useRequest(client);
  const text = draft.value;
  const input = useRef<HTMLTextAreaElement>(null), sendButton = useRef<HTMLButtonElement>(null);
  // Saisie la plus récente, lue au retour d'une commande : ce qui a été tapé entre-temps n'est jamais mêlé à la commande.
  const latest = useRef(text);
  latest.current = text;
  // Liste des commandes : proposée pendant la saisie de leur nom, fermée par Échap jusqu'au prochain changement du texte.
  // Choix et fermeture valent pour le texte où ils ont été faits : rattachés à lui, ils tombent dès qu'il change,
  // sans effet différé qui rouvrirait la liste après un Échap rapide.
  const [chosen, setChosen] = useState({ text, index: 0 });
  const [dismissed, setDismissed] = useState<string>();
  const suggestions = closed || stopped || attachments.files.length || attachments.reading || dismissed === text ? [] : suggestCommands(text);
  const highlighted = suggestions[Math.min(chosen.text === text ? chosen.index : 0, suggestions.length - 1)];
  // Une information liée au tour ne survit pas à ce tour ; un refus reste jusqu'au prochain envoi.
  useEffect(() => { setNotice(current => current?.bad ? current : undefined); }, [session?.activity]);

  // Une réorientation acceptée que le tour a fini sans lire revient ici : elle n'est jamais perdue en silence.
  const returned = state.returnedSteers.length;
  const holdReturned = waiting === "command" || parseSlash(text)?.name === "btw";
  useEffect(() => {
    if (!returned || holdReturned) return;
    const texts = takeReturnedSteers?.() ?? [];
    if (!texts.length) return;
    draft.restore(texts.join("\n"));
    setNotice({ text: "The turn ended before the agent read your steering message. It’s back in the composer. Send it to start a new turn.", bad: true });
  }, [returned, holdReturned]);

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
    setNotice({ text: "A widget suggested this message. Review it before sending.", bad: false });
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
      setNotice({ text: `Unknown command: /${slash.name}. Type / to see commands.`, bad: true, raw: message });
      return true;
    }
    setNotice(undefined);
    if (slash.name === "help") { if (!home || !latest.current) draft.set("/"); input.current?.focus(); return true; }
    // `/compact status` du chat du terminal : l'occupation du contexte, que le panneau donne.
    if (slash.name === "context" || (slash.name === "compact" && slash.args === "status")) {
      if (!home) draft.set("");
      setPanel("context");
      return true;
    }
    const btw = slash.name === "btw", advisor = slash.name === "advisor";
    if (advisor && !slash.args) {
      if (!home) draft.set("");
      setNotice({ text: settings?.advisor ? `Current advisor: ${settings.advisor}. Change it with /advisor provider/model or turn it off with /advisor off.`
        : "This engine does not publish its advisor.", bad: false });
      return true;
    }
    // /compact : la synthèse a lieu au prochain appel du modèle ; le fil dira ce qu'elle a donné.
    const during = turn;
    setWaiting("command");
    // Vidée ici, la saisie compte comme vide au retour, même si la page n'a pas encore été redessinée.
    if (!home) { draft.show(""); latest.current = ""; }
    void client.request(btw ? { type: "btw_open", ...(slash.args ? { text: slash.args } : {}) }
      : advisor ? { type: "configure", advisor: slash.args } : { type: "compact", ...(slash.args ? { instructions: slash.args } : {}) }).then(outcome => {
      setWaiting(undefined);
      if (outcome.ok) {
        if (!home) draft.forget();
        if (btw) { onBtw(); return; }
        if (advisor) { setNotice({ text: slash.args === "off" ? "Advisor off. Workers inherit this setting." : `Advisor: ${slash.args}. Workers inherit it.`, bad: false }); return; }
        setNotice({ text: during ? "Compaction requested. It will run on the next model call."
          : "Compaction requested. It will run before the reply to your next message.", bad: false });
        return;
      }
      const reason = outcome.reason === CANCELLED ? "" : `${outcome.reason} `;
      // Un texte tapé pendant l'attente reste seul : rendue devant lui, la commande l'emporterait comme consigne.
      if (latest.current.trim()) { setNotice({ text: `${reason}The command could not be restored because the composer already contains text.`, bad: true }); return; }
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
  const submit = (first?: FirstMessage, raw = false) => {
    const message = typeof first === "object" ? first.text : first ?? text.trim();
    const files = typeof first === "object" ? first.attachments : attachments.files;
    if ((!message && !files.length) || !attachments.canSend(message, live && turn)) return;
    // Une commande, tapée ou venue de l'accueil, ne part jamais à l'agent : ni message, ni réorientation, ni attente hors ligne.
    if (!raw && command(message, first !== undefined)) return;
    const mode = live ? (turn ? "steer" : "send") : "queued";
    setNotice(undefined);
    setWaiting(mode);
    if (mode === "send" && sendButton.current) particles.depart(sendButton.current);
    if (first === undefined) draft.show("");
    // Garder les fichiers jusqu'à l'accusé de réception : un refus ou « Edit » les rend avec le texte.
    if (typeof first === "object") attachments.replace(files);
    void (mode === "steer" ? client.steer(message) : client.send(message, files)).then(outcome => {
      setWaiting(undefined);
      if (outcome.ok) {
        if (first === undefined) draft.forget();
        if (files.length) attachments.replace([]);
        if (mode === "steer") onSteered?.(message);
        return;
      }
      if (message) draft.restore(message);
      if (outcome.reason !== CANCELLED) setNotice({ text: `${outcome.reason} Your message is back in the composer.`, bad: true });
    });
  };
  // Le premier message de l'accueil suit le même traitement des refus qu'un envoi depuis le fil.
  const ready = live && session?.activity === "idle" && settings?.available === true && !waiting && !attachments.reading && !attachments.files.length;
  useEffect(() => {
    if (!ready || !session) return;
    const pending = takePending(engine, session.id);
    if (pending) submit(pending);
  }, [ready, session?.id]);

  const stop = () => {
    void client.interrupt().then(outcome => { if (!outcome.ok) setNotice({ text: outcome.reason, bad: true }); });
  };

  if (waiting === "queued") return (
    <section class="composer-wrap" aria-label="Composer">
      <div class="composer held">
        <span class="grow-wide">{attachments.files.length ? "Attachments are held in this tab until you reconnect."
          : "Your message is saved as a draft and will be sent when you reconnect."}</span>
        <button class="btn" onClick={() => client.unqueue()}>Edit</button>
        <span class="chip static warn-text">Offline</span>
      </div>
    </section>
  );
  const placeholder = moving ? `This session is moving to ${moving}`
    : closed ? "Session closed. Run npm run gui again to continue"
    : stopped ? "Engine stopped"
    : !live ? "Offline. Write a message to send when you reconnect"
    : turn ? "Steer this turn. The agent will read your message at its next decision" : "Write a message";
  return (
    <section class="composer-wrap" aria-label="Composer">
      {session?.save && <div class="notice muted" role="status">{session.save}</div>}
      {changing.error && <div class="notice bad-text" role="alert">{changing.error}</div>}
      {notice && (
        <div class={`notice ${notice.bad ? "bad-text" : "muted"}`} role={notice.bad ? "alert" : "status"}>
          {notice.text}
          {notice.raw !== undefined && notice.raw === text.trim() && <>{" "}<button class="link" onClick={() => submit(undefined, true)}>Send as a message</button></>}
        </div>
      )}
      {offer !== undefined && (
        <div class="notice muted" role="status">
          A widget suggests “{offer.length > 80 ? `${offer.slice(0, 80)}…` : offer}”. Your draft is preserved.{" "}
          <button class="link" onClick={() => { draft.set(offer); setOffer(undefined); }}>Replace my draft</button>{" · "}
          <button class="link" onClick={() => setOffer(undefined)}>Dismiss</button>
        </div>
      )}
      {highlighted && (
        <ul class="cmd-menu" id="commandes" role="listbox" aria-label="Commands">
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
      <div class={`composer${attachments.dragging ? " dropping" : ""}`} {...attachments.dropZone}>
        <AttachmentList selection={attachments} />
        <label class="sr-only" for="message">Message</label>
        <textarea id="message" ref={input} onPaste={attachments.paste} rows={2} value={text} placeholder={placeholder} disabled={closed || stopped}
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
          <AttachButton selection={attachments} />
          {place}
          {settings ? (
            <>
              <ModelPicker id="saisie-modele" label="Session model" value={settings.model} settings={settings} client={client} disabled={!live || turn || changing.busy}
                onOpen={() => setPanel(undefined)} onChange={model => changing.run({ type: "configure", model })} />
              <label class="sr-only" for="saisie-effort">Reasoning effort</label>
              <EffortSelect id="saisie-effort" value={settings.effort} levels={settings.efforts} disabled={!live || turn || changing.busy} onChange={effort => changing.run({ type: "configure", effort })} />
            </>
          ) : (
            <>
              <span class="meta" title="Session model reported by the engine">{session?.model.split("/").at(-1) || "unknown model"}</span>
              {session?.effort && <span class="meta">Effort {session.effort}</span>}
            </>
          )}
          {waiting && <span class="meta">{waiting === "steer" ? "Sending steering message…" : waiting === "command" ? "Sending command…" : "Sending…"}</span>}
          {!live && !stopped && <span class="chip static warn-text">Offline</span>}
          <ContextGauge state={state} client={client} live={live} shown={panel === "context"} setShown={shown => setPanel(shown ? "context" : undefined)} />
          <ProviderGauge state={state} client={client} live={live} shown={panel === "provider"} setShown={shown => setPanel(shown ? "provider" : undefined)} />
          <button class="round" aria-label="Stop turn" title="Stop turn" disabled={!live || !turn} onClick={stop}><Stop /></button>
          <button ref={sendButton} class="round primary" aria-label={turn && live ? "Steer" : "Send"} title={turn && live ? "Steer turn" : "Send"}
            disabled={(!text.trim() && !attachments.files.length) || attachments.locked} onClick={() => submit()}><Send /></button>
        </div>
      </div>
    </section>
  );
}
