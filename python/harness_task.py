"""Task handoff and foreground completion waits on the existing host bridge."""
import json
from uuid import uuid4
from types import SimpleNamespace
from rlm import host_request, rlm
from rlm.repl import current_cell_id


def _selectors(targets):
    if targets is None:
        return []
    if not isinstance(targets, (list, tuple)):
        targets = [targets]
    return [t if isinstance(t, str) else t.rlm_child_id for t in targets]


class TaskRunError(RuntimeError):
    """No declared envelope: inspect kind, handle and optional answer_text."""
    def __init__(self, kind, handle, message, answer_text=None):
        super().__init__(message)
        self.kind, self.handle, self.answer_text = kind, handle, answer_text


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
                    constraints=None, name=None, model=None, thinking=None):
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
        if name is None:
            name = 'worker-' + uuid4().hex[:12]
        return await rlm.spawn(prompt, name=name, model=model, thinking=thinking)

    async def run(self, objective=None, **options):
        """Spawn, wait through cleanup, return the declared envelope directly.

        No polling or model turn while waiting. Partial/blocked pass through unchanged.
        Technical failure/cancellation/unstructured text raises TaskRunError; a plain
        answer is available as e.answer_text, never promoted to done. Outer cell/run
        cancellation propagates; normal session teardown closes the children.
        """
        handle = await self.spawn(objective, **options)
        row, = await self.wait(handle)
        if row.status != 'done':
            raise TaskRunError(row.status, handle, row.error or 'Child cancelled')
        if row.result is None:
            raise TaskRunError('unstructured', handle, 'Child returned text without task.finish; inspect e.answer_text', row.answer_text)
        return row.result

    async def collect(self, targets=None):
        """One snapshot; prefer wait when no independent work remains."""
        payload = await host_request('task.collect', {'targets': _selectors(targets)})
        return [SimpleNamespace(**row) for row in payload['results']]

    async def wait(self, targets=None):
        """Wait for all selected runs including cleanup, cancelled with the cell/run.

        No timeout/poll loop or model notification. Existing outer deadlines apply.
        row.result is a dict with status/artifact/checks/remaining, or None.
        """
        payload = await host_request('task.wait', {'targets': _selectors(targets)})
        return [SimpleNamespace(**row) for row in payload['results']]


solo_task = TaskLifecycle()
task = Task()
