"""Task handoff and foreground completion waits on the existing host bridge."""
import json
import math
import re
import reprlib
import unicodedata
from types import SimpleNamespace
from pathlib import Path
from rlm import host_request, RLMSpawnHandle
from rlm.repl import current_cell_id
import harness_fork
from harness_wait import wait_request


_NAME_STOP_WORDS = set('a au aux avec ce ces d dans de des du en et la le les l ou pour sur un une the and of to in for objectif'.split())


def _worker_name(objective):
    normalized = unicodedata.normalize('NFKD', objective).casefold().replace('œ', 'oe').replace('æ', 'ae')
    ascii_words = ''.join(char for char in normalized if not unicodedata.combining(char))
    words = [word for word in re.findall('[a-z0-9]+', ascii_words) if word not in _NAME_STOP_WORDS]
    parts = []
    for word in words[:4]:
        if parts and len('-'.join([*parts, word])) > 24:
            break
        parts.append(word[:24])
    return '-'.join(parts) or 'tache'


def _selector(target):
    selector = target if isinstance(target, str) else getattr(target, 'rlm_child_id', None)
    if not isinstance(selector, str):
        raise TypeError('Expected a child name/id or a handle with a string rlm_child_id')
    return selector


class Remise(dict):
    """The four transferable fields, with child metadata kept as attributes."""

    def __init__(self, row):
        status = row['status']
        result = row['result'] if status == 'done' else None
        if result is None:
            super().__init__(status='unstructured' if status == 'done' else status,
                             artifact=None, checks=[], remaining=[])
        else:
            super().__init__((field, result[field]) for field in ('status', 'artifact', 'checks', 'remaining'))
        self.name = row['session_name']
        self.error = row['error']
        self.answer_text = row['answer_text']
        self.duration_ms = row['duration_ms']

    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError:
            raise AttributeError(name) from None

    def __repr__(self):
        artifact = reprlib.repr(self.artifact)
        if len(artifact) > 160:
            artifact = artifact[:157] + '...'
        return (f'Remise(status={self.status!r}, artifact={artifact}, '
                f'checks={reprlib.repr(self.checks)}, remaining={reprlib.repr(self.remaining)})')


class TaskLifecycle:
    async def finish(self, result):
        """Remettre un objet JSON avec status (done, partial ou blocked), artifact, checks et remaining.
        La copie est immédiate. La remise attend la réussite de tout le lot de cellules.
        """
        copied = json.loads(json.dumps(result, allow_nan=False))
        return await host_request('task.finish', {'cell': current_cell_id(), 'result': copied})

    async def request(self):
        """Relire la demande exacte du tour ou la mission de cet agent."""
        return await host_request('task.request')


class Task(TaskLifecycle):
    async def spawn(self, objective=None, *, scope=None, deliverable=None, success=None, partial=None,
                    constraints=None, name=None, model=None, thinking=None, access=None, team_brief=None, cwd=None, keep=False):
        """Démarrer un agent avec un Python neuf et rendre sa poignée sans attendre.

        Sans objectif, transmettre la demande exacte. Modèle et effort hérités par défaut.
        keep=True conserve le worker pour task.follow_up pendant la demande et occupe une place.
        cwd choisit un dossier existant, relatif au dossier initial du parent ou absolu.
        Choisir team_brief dès le lancement pour rendre la mission visible à l’équipe.
        access={'donnees': 'read'} accorde la lecture d’un espace partagé.
        """
        if objective is None:
            objective = await self.request()
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective: non-empty text required')
        if model is not None and (not isinstance(model, str) or not model.strip()):
            raise ValueError('model: omit to inherit, or supply a non-empty selector')
        fields = [('Périmètre', scope), ('Livrable / format', deliverable), ('Critères de réussite', success),
                  ('Retour partiel ou bloqué légitime', partial), ('Contraintes', constraints)]
        if any(v is not None and (not isinstance(v, str) or not v.strip()) for _, v in fields):
            raise ValueError('optional contract fields: omit or supply non-empty text')
        additions = [f'{k}: {v}' for k, v in fields if v is not None]
        # A minimal request goes through verbatim; preserve the old labelled contract when supplied.
        prompt = '\n\n'.join([f'Objectif: {objective}', *additions]) if additions else objective
        options = dict(name=name, access=access, team_brief=team_brief, model=model, thinking=thinking)
        data = {'prompt': prompt, 'kwargs': {k: v for k, v in options.items() if v is not None}, 'keep': keep}
        if cwd is not None:
            data['cwd'] = str(cwd)
        if name is None:
            data['defaultName'] = _worker_name(objective)
        payload = await host_request('task.spawn', data)
        return RLMSpawnHandle(payload['rlm_child_id'], payload['name'], Path(payload['session_dir']), payload['model'])

    async def models(self, query='', limit=8):
        """Chercher les modèles configurés. Utiliser model=m.selector au lancement."""
        payload = await host_request('task.models', {'query': query, 'limit': limit})
        return [SimpleNamespace(**model) for model in payload['models']]

    async def list(self):
        """Lister les enfants directs avec leur nom, modèle et statut de mission, sans leurs livrables."""
        payload = await host_request('task.list')
        return [SimpleNamespace(**child) for child in payload['children']]

    async def run(self, objective=None, **options):
        """Lancer puis attendre un agent. Même signature que spawn, même remise que wait."""
        return await self.wait(await self.spawn(objective, **options))

    async def checkpoint(self, name):
        """Figer la conversation et les variables sous un nom pour un prochain fork."""
        if not isinstance(name, str) or not name.strip():
            raise ValueError('name: non-empty text required')
        snapshot = harness_fork.snapshot()
        try:
            payload = await host_request('task.checkpoint', {'name': name, 'snapshot': snapshot})
        except BaseException:
            harness_fork.shutil.rmtree(snapshot['directory'], ignore_errors=True)
            raise
        return SimpleNamespace(**payload)

    async def fork(self, objective, *, at=None, name=None, access=None, team_brief=None, workspace='shared'):
        """Copier la conversation et le Python du principal, maintenant ou au checkpoint at.
        La branche ne délègue pas. access et team_brief ont le même sens que pour spawn.
        workspace='isolated' copie le projet Git au moment du fork, même avec at.
        Après wait, utiliser diff puis merge ou discard avant la fin du tour.
        Les noms non copiés figurent dans la liste skipped de la poignée.
        """
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective: non-empty text required')
        if workspace not in ('shared', 'isolated'):
            raise ValueError("workspace doit valoir 'shared' ou 'isolated'")
        if at is not None and not isinstance(at, str):
            at = at.name
        snapshot = harness_fork.snapshot() if at is None else None
        args = {'objective': objective, 'at': at, 'workspace': workspace, 'snapshot': snapshot, 'access': access if access is not None else {}}
        if name is None:
            args['defaultName'] = _worker_name(objective)
        else:
            args['name'] = name
        if team_brief is not None:
            args['team_brief'] = team_brief
        try:
            payload = await host_request('task.fork', args)
        except BaseException:
            if snapshot:
                harness_fork.shutil.rmtree(snapshot['directory'], ignore_errors=True)
            raise
        return SimpleNamespace(**payload)

    async def diff(self, target):
        """Lire le patch Git de la branche isolée terminée, depuis sa création."""
        return await host_request('task.diff', {'target': _selector(target)})

    async def merge(self, target):
        """Appliquer le patch au parent sans indexer, puis retirer la copie. Un conflit la conserve."""
        return await host_request('task.merge', {'target': _selector(target)})

    async def discard(self, target):
        """Supprimer la copie de travail de la branche isolée terminée sans toucher au parent."""
        return await host_request('task.discard', {'target': _selector(target)})

    async def follow_up(self, target, text):
        """Relancer un enfant déjà attendu avec keep=True. Attendre à nouveau avec task.wait."""
        return await host_request('task.follow_up', {'target': _selector(target), 'text': text})

    async def steer(self, target, text):
        """Corriger la mission d'un enfant actif à sa prochaine décision."""
        return await host_request('task.steer', {'target': _selector(target), 'text': text})

    async def cancel(self, target):
        """Arrêter cet enfant et ses descendants, garder la remise consultable."""
        return Remise(await host_request('task.cancel', {'target': _selector(target)}))

    async def delete(self, target):
        """Arrêter et retirer un enfant. Rendre sa dernière remise avant de l’oublier."""
        return Remise(await host_request('task.delete', {'target': _selector(target)}))

    async def collect(self, targets=None):
        """Lire les remises disponibles sans attendre. Un enfant actif a le statut running."""
        return await self._remises('task.collect', targets)

    async def wait(self, targets=None, *, timeout=None):
        """Attendre la remise. timeout (0 à 30 secondes) rend l’état courant sans arrêter les enfants.
        Une cible donne une Remise, plusieurs ou aucune donnent une liste.
        Lire r.status et r.artifact. Pour une réponse libre (unstructured), lire r.answer_text.
        En cas d’échec, lire r.error.
        """
        if timeout is None:
            return await self._remises('task.wait', targets)
        if type(timeout) not in (int, float) or not 0 <= timeout <= 30:
            raise ValueError('timeout doit être compris entre 0 et 30 secondes')
        return await self._remises('task.wait', targets, timeout_ms=math.ceil(timeout * 1000))

    async def _remises(self, operation, targets, **options):
        single = targets is not None and not isinstance(targets, (list, tuple))
        selected = [targets] if single else targets
        selectors = [_selector(target) for target in selected] if selected is not None else []
        request = wait_request if operation == 'task.wait' else host_request
        payload = await request(operation, {'targets': selectors, **options})
        results = [Remise(row) for row in payload['results']]
        return results[0] if single else results


class Team:
    __slots__ = ()

    async def roster(self):
        """Lister les agents visibles et leur progression. Utiliser le champ id pour écrire à un pair."""
        return await host_request('team.roster')

    async def report(self, text):
        """Publier sa progression si la mission a été lancée avec team_brief."""
        return await host_request('team.report', {'text': text})

    async def send(self, target, text):
        """Écrire à un agent visible et actif par identifiant ou poignée."""
        return await host_request('team.send', {'to': _selector(target), 'text': text})

    async def messages(self, peer=None, *, after=0, unread=False):
        """Lire les échanges, éventuellement avec un pair, après une séquence ou non lus."""
        return await host_request('team.messages', {
            'peer': _selector(peer) if peer is not None else None, 'after': after, 'unread': unread,
        })


team = Team()
solo_task = TaskLifecycle()
task = Task()
