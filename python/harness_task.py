"""Task handoff and foreground completion waits on the existing host bridge."""
import json
import re
import reprlib
import unicodedata
from types import SimpleNamespace
from pathlib import Path
from rlm import host_request, rlm, RLMSpawnHandle
from rlm.repl import current_cell_id
import harness_fork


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
        # Strict JSON snapshot now, not a later lookup in the mutable namespace.
        copied = json.loads(json.dumps(result, allow_nan=False))
        return await host_request('task.finish', {'cell': current_cell_id(), 'result': copied})

    async def request(self):
        """Exact user prompt of this run, before task's optional contract labels."""
        return await host_request('task.request')


class Task(TaskLifecycle):
    async def spawn(self, objective=None, *, scope=None, deliverable=None, success=None, partial=None,
                    constraints=None, name=None, model=None, thinking=None, access=None, team_brief=None):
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
        if name is None or access is not None or team_brief is not None:
            kwargs = {'name': name} if name is not None else {}
            if access is not None:
                kwargs['access'] = access
            if team_brief is not None:
                kwargs['team_brief'] = team_brief
            if model is not None:
                kwargs['model'] = model
            if thinking is not None:
                kwargs['thinking'] = thinking
            data = {'prompt': prompt, 'kwargs': kwargs}
            if name is None:
                data['defaultName'] = _worker_name(objective)
            payload = await host_request('rlm.run', data)
            return RLMSpawnHandle(payload['rlm_child_id'], payload['name'], Path(payload['session_dir']), payload['model'])
        return await rlm.spawn(prompt, name=name, model=model, thinking=thinking)

    async def run(self, objective=None, **options):
        """Spawn, wait through cleanup, and return a Remise with the child outcome."""
        return await self.wait(await self.spawn(objective, **options))

    async def checkpoint(self, name):
        """Freeze this conversation and a copy of the Python variables under a name."""
        if not isinstance(name, str) or not name.strip():
            raise ValueError('name: non-empty text required')
        snapshot = harness_fork.snapshot()
        try:
            payload = await host_request('task.checkpoint', {'name': name, 'snapshot': snapshot})
        except BaseException:
            harness_fork.shutil.rmtree(snapshot['directory'], ignore_errors=True)
            raise
        return SimpleNamespace(**payload)

    async def fork(self, objective, *, at=None, name=None, access=None, team_brief=None):
        """Branch this conversation: same context and a copy of the variables, new task.

        at=None forks from now; at='name' forks from a task.checkpoint. Returns a
        handle for task.wait/collect, like spawn. The branch cannot delegate.
        """
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective: non-empty text required')
        if at is not None and not isinstance(at, str):
            at = at.name
        snapshot = harness_fork.snapshot() if at is None else None
        args = {'objective': objective, 'at': at, 'snapshot': snapshot, 'access': access if access is not None else {}}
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

    async def collect(self, targets=None):
        """Snapshot without waiting. Return one Remise for a single target, or a list."""
        return await self._remises('task.collect', targets)

    async def wait(self, targets=None):
        """Wait through cleanup. Return one Remise for a single target, or a list."""
        return await self._remises('task.wait', targets)

    async def _remises(self, operation, targets):
        single = targets is not None and not isinstance(targets, (list, tuple))
        selected = [targets] if single else targets
        selectors = [_selector(target) for target in selected] if selected is not None else []
        payload = await host_request(operation, {'targets': selectors})
        results = [Remise(row) for row in payload['results']]
        return results[0] if single else results


class Team:
    __slots__ = ()

    async def roster(self):
        return await host_request('team.roster')

    async def report(self, text):
        return await host_request('team.report', {'text': text})

    async def send(self, target, text):
        return await host_request('team.send', {'to': _selector(target), 'text': text})

    async def messages(self, peer=None, *, after=0, unread=False):
        return await host_request('team.messages', {
            'peer': _selector(peer) if peer is not None else None, 'after': after, 'unread': unread,
        })


team = Team()
solo_task = TaskLifecycle()
task = Task()
