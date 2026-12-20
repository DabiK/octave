"""Query a decision model once, without creating an agent, transcript or separate Python kernel."""
import json
from rlm import host_request
from harness_record import Record, record
from harness_wait import wait_request

_DEFAULT_INSTRUCTIONS = "Choose the criterion that best matches the state."
# Nom de l'unique question de la forme courte (choices=…).
_QUESTION = 'decision'


def _state(state):
    """Copy the state as JSON. A string becomes {'text': string}."""
    if isinstance(state, str):
        state = {'text': state}
    elif not isinstance(state, dict):
        raise TypeError(f"state must be a JSON dictionary or string, got {type(state).__name__}. A string becomes {{'text': string}}.")
    try:
        return json.loads(json.dumps(state, allow_nan=False))
    except ValueError as error:
        raise ValueError(f"state requires finite numbers ({error}).") from None
    except TypeError as error:
        raise TypeError(f"state requires JSON values ({error}).") from None


def _criteria(choices):
    if isinstance(choices, dict):
        if len(choices) < 2 or not all(isinstance(label, str) and label.strip() and isinstance(meaning, str) and meaning.strip()
                                       for label, meaning in choices.items()):
            raise ValueError("choices requires at least two nonempty string labels, each with a nonempty description.")
        return dict(choices)
    if isinstance(choices, (list, tuple)):
        if len(choices) < 2 or not all(isinstance(label, str) and label.strip() for label in choices):
            raise ValueError("choices requires at least two nonempty string labels.")
        if len(set(choices)) != len(choices):
            raise ValueError("choices requires distinct labels.")
        return {label: label for label in choices}
    raise TypeError("choices must be a list of labels or a dictionary mapping labels to descriptions.")


class Decide:
    """Unavailable with authorize. Query a configured decision model in a single call without creating an agent. Run print(decide) for a quick reference.

    A decision model reads a JSON state and answers typed questions. A choice selects one label
    with probabilities and confidence, a score gives a rank on an ordered scale, and a bool gives a probability.
    Decision models cannot run agents. decide rejects chat models. See help(decide.__call__) for details.
    """

    # Un alias hérité retrouve les droits du kernel courant.
    _available = False

    def __repr__(self):
        if not self._available:
            return "decide unavailable (authorize blocks this host call)."
        return """decide — get a decision in one model call without an agent
  r = await decide(state, choices=['bug', 'question'], instructions='Classify the ticket.')
      r.choice, r.confidence, r.probabilities['bug'], r.model, r.usage
  r = await decide(state, questions={
      'kind': {'type': 'choice', 'instructions': '…', 'criteria': {'bug': '…', 'question': '…'}},
      'urgency': {'type': 'score', 'instructions': '…', 'criteria': ['low', 'medium', 'high']},
      'spam': {'type': 'bool', 'instructions': '…', 'criteria': {'true': '…', 'false': '…'}}})
      r.answers['kind'].choice, r.answers['urgency'].score, r.answers['spam'].probability
  await decide.models(query='', limit=8)   list available decision models, then use model='provider/id' to select one
Pass a JSON dictionary or string as state. Decision models cannot run agents. decide rejects chat models.
Use asyncio.gather for independent decisions. See help(decide.__call__) for details."""

    async def __call__(self, state, choices=None, *, questions=None, instructions=None, model=None):
        """Unavailable with authorize. Ask a decision model one or more questions in a single call without an agent.

        state is a JSON dictionary copied at call time. A string becomes {'text': string}.
        choices is a list of at least two distinct labels or a dictionary mapping labels to descriptions.
          Returns r.choice, r.confidence, r.probabilities (label to probability), r.model and r.usage.
          Optional instructions default to “Choose the criterion that best matches the state.”
        questions replaces choices with a dictionary of named questions. Each specifies its type and instructions.
          {'type': 'choice', 'instructions': '…', 'criteria': {'label': 'description', …}}  # at least two labels
          {'type': 'score', 'instructions': '…', 'criteria': ['low', 'medium', 'high']}    # ordered scale
          {'type': 'bool', 'instructions': '…', 'criteria': {'true': '…', 'false': '…'}}
          Returns r.model, r.usage and r.answers keyed by name. Each answer has choice, probabilities and
          confidence, or score and confidence, or probability, depending on the question type.
        model selects a decision model by 'provider/id' from await decide.models(). Defaults to opencode-go/jev-1.14.
          Chat models are rejected before any call.

        Model failure raises RuntimeError without partial results. The log stores neither state nor answers.
        """
        if (choices is None) == (questions is None):
            raise ValueError("decide requires exactly one of choices or questions.")
        if model is not None and (not isinstance(model, str) or not model.strip()):
            raise ValueError("Omit model to use opencode-go/jev-1.14 or pass a selector from await decide.models().")
        if questions is not None:
            if instructions is not None:
                raise ValueError("When using questions, supply instructions for each question.")
            if not isinstance(questions, dict) or not questions:
                raise ValueError("questions must be a nonempty dictionary mapping names to questions.")
            asked = json.loads(json.dumps(questions, allow_nan=False))
        else:
            if instructions is None:
                instructions = _DEFAULT_INSTRUCTIONS
            if not isinstance(instructions, str) or not instructions.strip():
                raise ValueError("instructions must be a nonempty string. Omit it to use the default.")
            asked = {_QUESTION: {'type': 'choice', 'instructions': instructions, 'criteria': _criteria(choices)}}
        payload = {'state': _state(state), 'questions': asked}
        if model is not None:
            payload['model'] = model
        # Annulable : une tâche Python annulée retire sa décision de la file, ou interrompt l'appel en vol.
        reply = await wait_request('decide.classify', payload)
        usage = record(reply.get('usage'))
        if questions is None:
            answer = reply['answers'][_QUESTION]
            return Record(choice=answer['choice'], confidence=answer['confidence'], probabilities=record(answer['probabilities']),
                          model=reply['model'], usage=usage)
        return Record(answers=Record((name, record(answer)) for name, answer in reply['answers'].items()), model=reply['model'], usage=usage)

    async def models(self, query='', limit=8):
        """List available decision models with provider, id, name, selector, contextWindow and input.
        Pass m.selector as model=. These models cannot run agents.
        """
        payload = await host_request('decide.models', {'query': query, 'limit': limit})
        return record(payload['models'])


decide = Decide()
