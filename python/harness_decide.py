"""Décider sans agent : un appel à un modèle de décision, sans transcript ni Python séparé."""
import json
from rlm import host_request
from harness_record import Record, record
from harness_wait import wait_request

_DEFAULT_INSTRUCTIONS = "Choisis le critère qui correspond le mieux à l'état."
# Nom de l'unique question de la forme courte (choices=…).
_QUESTION = 'decision'


def _state(state):
    """Copie JSON de l'état : un texte devient {'text': texte}."""
    if isinstance(state, str):
        state = {'text': state}
    elif not isinstance(state, dict):
        raise TypeError(f"state : dictionnaire JSON ou texte requis, pas {type(state).__name__} (un texte devient {{'text': texte}}).")
    try:
        return json.loads(json.dumps(state, allow_nan=False))
    except ValueError as error:
        raise ValueError(f"state : nombres finis requis ({error}).") from None
    except TypeError as error:
        raise TypeError(f"state : valeurs JSON requises ({error}).") from None


def _criteria(choices):
    if isinstance(choices, dict):
        if len(choices) < 2 or not all(isinstance(label, str) and label.strip() and isinstance(meaning, str) and meaning.strip()
                                       for label, meaning in choices.items()):
            raise ValueError("choices : au moins deux libellés texte non vides, chacun avec une description texte non vide.")
        return dict(choices)
    if isinstance(choices, (list, tuple)):
        if len(choices) < 2 or not all(isinstance(label, str) and label.strip() for label in choices):
            raise ValueError("choices : au moins deux libellés texte non vides.")
        if len(set(choices)) != len(choices):
            raise ValueError("choices : libellés distincts requis.")
        return {label: label for label in choices}
    raise TypeError("choices : liste de libellés ou dictionnaire libellé → description requis.")


class Decide:
    """Indisponible sous authorize. Interroger un modèle de décision configuré en un seul appel, sans créer d'agent. print(decide) donne l'aide-mémoire.

    Un modèle de décision lit un état JSON et répond à des questions typées : choice (un libellé parmi
    plusieurs, avec probabilités et confiance), score (un rang sur une échelle ordonnée) ou bool (une probabilité).
    Il ne conduit jamais un agent, et decide refuse un modèle de chat. help(decide.__call__) détaille l'appel.
    """

    # Un alias hérité retrouve les droits du kernel courant.
    _available = False

    def __repr__(self):
        if not self._available:
            return "decide indisponible (appel hôte interdit avec authorize)."
        return """decide — un modèle de décision répond en un seul appel, sans agent :
  r = await decide(état, choices=['bug', 'question'], instructions='Classe le ticket.')
      r.choice, r.confidence, r.probabilities['bug'], r.model, r.usage
  r = await decide(état, questions={
      'nature': {'type': 'choice', 'instructions': '…', 'criteria': {'bug': '…', 'question': '…'}},
      'urgence': {'type': 'score', 'instructions': '…', 'criteria': ['faible', 'moyenne', 'haute']},
      'spam': {'type': 'bool', 'instructions': '…', 'criteria': {'true': '…', 'false': '…'}}})
      r.answers['nature'].choice, r.answers['urgence'].score, r.answers['spam'].probability
  await decide.models(query='', limit=8)   modèles de décision disponibles ; model='provider/id' pour en choisir un
État : dictionnaire JSON ou texte. Ces modèles ne conduisent pas d'agent ; decide refuse un modèle de chat.
Plusieurs décisions indépendantes : asyncio.gather. Détail : help(decide.__call__)."""

    async def __call__(self, state, choices=None, *, questions=None, instructions=None, model=None):
        """Indisponible sous authorize. Poser une ou plusieurs questions à un modèle de décision, en un seul appel et sans agent.

        state : dictionnaire JSON, copié à l'appel ; un texte devient {'text': texte}.
        choices : liste d'au moins deux libellés distincts, ou dictionnaire libellé → description.
          Rend r.choice, r.confidence, r.probabilities (libellé → probabilité), r.model et r.usage.
          instructions est facultatif (par défaut : « Choisis le critère qui correspond le mieux à l'état. »).
        questions : dictionnaire nom → question, à la place de choices. Chaque question donne son type et ses instructions :
          {'type': 'choice', 'instructions': '…', 'criteria': {'libellé': 'description', …}}  au moins deux libellés
          {'type': 'score', 'instructions': '…', 'criteria': ['bas', 'moyen', 'haut']}       échelle ordonnée
          {'type': 'bool', 'instructions': '…', 'criteria': {'true': '…', 'false': '…'}}
          Rend r.answers (nom → réponse : choice, probabilities, confidence ; score, confidence ; probability), r.model et r.usage.
        model : sélecteur 'provider/id' d'un modèle de décision (await decide.models()) ; par défaut opencode-go/jev-1.14.
          Un modèle de chat est refusé avant tout appel.

        Un échec du modèle lève RuntimeError ; aucun résultat partiel. Le journal ne garde ni l'état ni les réponses.
        """
        if (choices is None) == (questions is None):
            raise ValueError("decide : donner choices ou questions, exactement l'un des deux.")
        if model is not None and (not isinstance(model, str) or not model.strip()):
            raise ValueError("model : omettre pour opencode-go/jev-1.14, ou donner un sélecteur listé par await decide.models().")
        if questions is not None:
            if instructions is not None:
                raise ValueError("instructions : avec questions, les instructions vont dans chaque question.")
            if not isinstance(questions, dict) or not questions:
                raise ValueError("questions : dictionnaire non vide, nom → question.")
            asked = json.loads(json.dumps(questions, allow_nan=False))
        else:
            if instructions is None:
                instructions = _DEFAULT_INSTRUCTIONS
            if not isinstance(instructions, str) or not instructions.strip():
                raise ValueError("instructions : texte non vide requis, ou omettre pour la consigne par défaut.")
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
        """Lister les modèles de décision réellement disponibles : provider, id, name, selector, contextWindow, input.
        Passer m.selector à model=. Ces modèles ne peuvent pas conduire un agent.
        """
        payload = await host_request('decide.models', {'query': query, 'limit': limit})
        return record(payload['models'])


decide = Decide()
