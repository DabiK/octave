import { useState } from "preact/hooks";
import type { EngineClient } from "../../protocol/client.ts";
import { pendingQuestions } from "../../store/state.ts";
import type { AppState, QuestionItem } from "../../store/state.ts";
import { ChevronRight } from "../content/icons.tsx";
import type { BotsStore } from "../../store/bots.ts";
import { Proposal, useProposals } from "./Proposal.tsx";

interface Props {
  state: AppState;
  live: boolean;
  onAnswer: EngineClient["answer"];
  /** Absent quand cette page ne gère pas les plugins de la session. */ bots?: BotsStore;
}

/** Hors du défilement du fil. Chaque formulaire conserve son brouillon quand on change de question. */
export function Questions({ state, live, onAnswer, bots }: Props) {
  const [selected, setSelected] = useState<string>();
  const { connect, connecting } = useProposals(bots, state.session?.id, onAnswer);
  const { forms, questions, index } = pendingQuestions(state, selected);
  // La fenêtre d'ajout survit à la question : l'agent peut finir son tour pendant que la personne se connecte.
  if (!forms.length) return connecting;
  return (<>
    {connecting}
    <section class="questions" hidden={!questions.length} aria-label="Pending questions">
      <div class="question-bar">
        <span class="dot warn" aria-hidden="true" />
        <span role="status">Pending question{questions.length > 1 && ` · ${index + 1} of ${questions.length}`}</span>
        {questions.length > 1 && (
          <>
            <span class="grow" />
            <button class="btn previous" aria-label="Previous question" disabled={index === 0}
              onClick={() => setSelected(questions[index - 1]?.id)}><ChevronRight /></button>
            <button class="btn" aria-label="Next question" disabled={index === questions.length - 1}
              onClick={() => setSelected(questions[index + 1]?.id)}><ChevronRight /></button>
          </>
        )}
      </div>
      {forms.map(item => <Question key={item.key} item={item} active={item === questions[index]} live={live} onAnswer={onAnswer} connect={connect} />)}
    </section>
  </>);
}

type Asked = Pick<Props, "live" | "onAnswer"> & { item: QuestionItem; active: boolean; connect?(item: QuestionItem): Promise<string | undefined> };
function Question({ item, active, live, onAnswer, connect }: Asked) {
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
  const begin = connect && (() => {
    setBusy(true);
    setRefusal("");
    void connect(item).then(problem => { setBusy(false); setRefusal(problem ?? ""); });
  });
  return (
    <div class="question" role="group" aria-labelledby={`question-${item.id}`}>
      {item.plugin ? <Proposal id={`question-${item.id}`} plugin={item.plugin} disabled={!live || busy} connect={begin} answer={answer} /> : <p class="message" id={`question-${item.id}`}>{item.text}</p>}
      {!item.plugin && item.options.length > 0 && (
        <div class="options">
          {item.options.map((option, index) => (
            <button key={index} class="btn" disabled={!live || busy} onClick={() => answer(String(index + 1))}>{option}</button>
          ))}
        </div>
      )}
      <form class="answer" onSubmit={event => { event.preventDefault(); answer(text); }}>
        <label class="sr-only" for={`reponse-${item.id}`}>Free-form answer</label>
        <input id={`reponse-${item.id}`} class="field" autocomplete="off" value={text} placeholder={item.plugin || item.options.length ? "Or write your own answer" : "Your answer"}
          disabled={!live || busy} onInput={event => setText(event.currentTarget.value)} />
        <button class="btn respond" type="submit" disabled={!live || busy || !text.trim()}>Answer</button>
      </form>
      {!live && <div class="muted small">Offline. You can answer when you reconnect if the question is still open.</div>}
      {refusal && <div class="bad-text small" role="alert">{refusal}</div>}
    </div>
  );
}
