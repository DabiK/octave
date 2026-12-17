import { useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import { pendingQuestions } from "../../store/state.ts";
import type { AppState, QuestionItem } from "../../store/state.ts";
import { ChevronRight } from "../content/icons.tsx";

interface Props {
  state: AppState;
  live: boolean;
  onAnswer: EngineClient["answer"];
}

/** Hors du défilement du fil. Chaque formulaire conserve son brouillon quand on change de question. */
export function Questions({ state, live, onAnswer }: Props) {
  const [selected, setSelected] = useState<string>();
  const { forms, questions, index } = pendingQuestions(state, selected);
  if (!forms.length) return null;
  return (
    <section class="questions" hidden={!questions.length} aria-label="Questions en attente">
      <div class="question-bar">
        <span class="dot warn" aria-hidden="true" />
        <span role="status">Question en attente{questions.length > 1 && ` · ${index + 1} sur ${questions.length}`}</span>
        {questions.length > 1 && (
          <>
            <span class="grow" />
            <button class="btn previous" aria-label="Question précédente" disabled={index === 0}
              onClick={() => setSelected(questions[index - 1]?.id)}><ChevronRight /></button>
            <button class="btn" aria-label="Question suivante" disabled={index === questions.length - 1}
              onClick={() => setSelected(questions[index + 1]?.id)}><ChevronRight /></button>
          </>
        )}
      </div>
      {forms.map(item => <Question key={item.key} item={item} active={item === questions[index]} live={live} onAnswer={onAnswer} />)}
    </section>
  );
}

function Question({ item, active, live, onAnswer }: Omit<Props, "state"> & { item: QuestionItem; active: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  if (!active) return null;
  const answer = (value: string) => {
    if (!live || busy || !value.trim()) return;
    setBusy(true);
    setRefusal("");
    void onAnswer(item.id, value.trim()).then(result => {
      setBusy(false);
      if (!result.ok) setRefusal(result.reason);
    });
  };
  return (
    <div class="question" role="group" aria-labelledby={`question-${item.id}`}>
      <p class="message" id={`question-${item.id}`}>{item.text}</p>
      {item.options.length > 0 && (
        <div class="options">
          {item.options.map((option, index) => (
            <button key={index} class="btn" disabled={!live || busy} onClick={() => answer(String(index + 1))}>{option}</button>
          ))}
        </div>
      )}
      <form class="answer" onSubmit={event => { event.preventDefault(); answer(text); }}>
        <label class="sr-only" for={`reponse-${item.id}`}>Réponse libre</label>
        <input id={`reponse-${item.id}`} class="field" autocomplete="off" value={text} placeholder={item.options.length ? "Ou réponds librement" : "Ta réponse"}
          disabled={!live || busy} onInput={event => setText(event.currentTarget.value)} />
        <button class="btn respond" type="submit" disabled={!live || busy || !text.trim()}>Répondre</button>
      </form>
      {!live && <div class="muted small">Hors ligne : tu pourras répondre une fois la connexion rétablie, si la question est encore ouverte.</div>}
      {refusal && <div class="bad-text small" role="alert">{refusal}</div>}
    </div>
  );
}
