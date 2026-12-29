"""Task handoff and foreground completion waits on the existing host bridge."""
import json
import math
import re
import reprlib
import unicodedata
from decimal import Decimal
from pathlib import Path
from rlm import host_request, RLMSpawnHandle
from rlm.repl import current_cell_id
import harness_fork
from harness_record import Record, record
from harness_wait import wait_request


# Plus grand délai d'une minuterie Node (environ 24 jours), en secondes entières. Au-delà, attendre sans timeout.
_MAX_WAIT_SECONDS = 2_147_483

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
        raise TypeError("Expected a handle returned by task.spawn or task.fork, or a child name from task.list().")
    return selector


def _short(value, limit=160):
    text = reprlib.repr(value)
    return text if len(text) <= limit else text[:limit - 3] + '...'


def _excerpt(text, limit, field):
    """Show short text in full, or a preview with the length and field containing the full text."""
    if len(text) <= limit:
        return repr(text)
    return f'{text[:limit]!r}… [{len(text)} characters: r.{field}]'


class Remise(Record):
    """Child handoff. Transferable fields: status, artifact, checks, remaining.

    r.model, r.routing, r.name, r.error, r.answer_text and r.duration_ms describe the child. They are metadata.
    await task.finish(r) forwards only the four transferable fields. Access metadata with
    r['error'] or r.get('error') as well. The status can be done, partial or blocked (as reported
    by the child), running, error, cancelled, or unstructured for a free-form reply in r.answer_text.
    After verifying an automatically routed result, the main agent can optionally call
    await r.feedback("accepted"), await r.feedback("rework") or await r.feedback("rejected") once.
    print(r) also shows r.error when present and previews r.answer_text for a free-form reply.
    """
    # Restored handoffs created before routing have no instance fields for these values.
    model = routing = _feedback_id = _worker_id = None
    _extra_fields = ('model', 'routing', 'name', 'error', 'answer_text', 'duration_ms')
    # Une affectation r.note = … reste un attribut : elle n'ajoute jamais de champ à la remise.
    __setattr__ = object.__setattr__
    __delattr__ = object.__delattr__

    def __init__(self, row):
        status = row['status']
        result = row['result'] if status == 'done' else None
        if result is None:
            super().__init__(status='unstructured' if status == 'done' else status,
                             artifact=None, checks=[], remaining=[])
        else:
            super().__init__((field, result[field]) for field in ('status', 'artifact', 'checks', 'remaining'))
        # Métadonnées en attributs réels : elles ne voyagent pas avec task.finish(r).
        self.model = row.get("model")
        self.routing = record(row.get("routing"))
        self._feedback_id = row.get("feedback_id")
        self._worker_id = row.get("rlm_child_id")
        self._handoff_id = row.get("handoffId")
        for name, key in (('name', 'session_name'), ('error', 'error'), ('answer_text', 'answer_text'), ('duration_ms', 'duration_ms')):
            setattr(self, name, row[key])

    async def feedback(self, rating):
        """Rate a verified initial automatic handoff once. Skip when unsure."""
        if rating not in ("accepted", "rework", "rejected"):
            raise ValueError("Expected accepted, rework or rejected.")
        if not self._feedback_id:
            raise ValueError("Feedback unavailable for this handoff.")
        reply = await host_request("task.feedback", {"target": self._worker_id,
                                   "feedback_id": self._feedback_id, "rating": rating})
        self._feedback_id = None
        return record(reply)

    def __missing__(self, key):
        # r['error'] et r.get('error') lisent la métadonnée sans l'ajouter aux champs transmis.
        if key in self._extra_fields and key in vars(self):
            return vars(self)[key]
        raise KeyError(key)

    def get(self, key, default=None):
        """Read a field or metadata (model, routing, name, error, answer_text, duration_ms), falling back to default."""
        try:
            return self[key]
        except KeyError:
            return default

    def __repr__(self):
        extra = f', model={self.model!r}' if self.model else ''
        if self.error:
            extra += f', error={_excerpt(self.error, 400, "error")}'
        if self.status == 'unstructured' and self.answer_text:
            extra += f', answer_text={_excerpt(self.answer_text, 200, "answer_text")}'
        return (f'Handoff(status={self.status!r}, artifact={_short(self.artifact)}, '
                f'checks={reprlib.repr(self.checks)}, remaining={reprlib.repr(self.remaining)}{extra})')


class Soumission(Record):
    """Result of await task.finish(…): the submitted fields (status, artifact, checks, remaining) and pending.

    pending=True means the handoff was accepted. It is sent at the end of the batch if every cell succeeds.
    Otherwise the handoff is cancelled and the parent receives status='error' with the reason in r.error.
    pending=False means the handoff was deferred by a team message or a completion reminder.
    Read message, then call task.finish again.
    """
    __slots__ = ()

    def __repr__(self):
        fields = [f'pending={self.pending!r}', f'status={self.status!r}', f'artifact={_short(self.artifact)}',
                  f'checks={reprlib.repr(self.checks)}', f'remaining={reprlib.repr(self.remaining)}']
        fields += [f'{key}={value!r}' for key, value in self.items() if key not in
                   ('pending', 'status', 'artifact', 'checks', 'remaining')]
        return f'Submission({", ".join(fields)})'


def _task_handle(solo):
    # Une référence copiée par dill doit redonner la façade du kernel destinataire.
    return solo_task if solo else task


def _exact_int(digits):
    # L'hôte lit un nombre en flottant et le rend, comme repr, par son écriture la plus courte : au-delà de 53 bits, le
    # parent recevrait un autre entier, sans erreur. 10**18, forme sous laquelle revient un flottant relayé, reste intact.
    # À partir de 10**21, l'hôte écrit un exposant : le parent lirait un flottant.
    value = int(digits)
    if abs(value) >= 10**21 or Decimal(repr(float(digits))) != value:
        raise ValueError('task.finish requires integers to be exact in 53 bits. Send larger ones as strings.')
    return value


class TaskLifecycle:
    """Read the request with await task.request() and submit your work with await task.finish(dict(status=…, artifact=…, checks=[…], remaining=[…]))."""

    def __repr__(self):
        return ("task: await task.request() reads the request again. At the end of a cell, await task.finish(dict(status='done', artifact=…, checks=[…], remaining=[…])) "
                "submits your work and returns a submission (r.pending). For details, use help(task.finish).")

    def __reduce__(self):
        if self is task or self is solo_task:
            return (_task_handle, (self is solo_task,))
        return super().__reduce__()

    async def finish(self, result):
        """Submit a JSON object with status (done, partial or blocked), artifact, checks and remaining.
        The object is copied immediately. The submission exposes r.status, r.artifact… and r.pending.
        The handoff is sent if the whole batch succeeds. Make this the last call in the cell.
        """
        copied = json.loads(json.dumps(result, allow_nan=False), parse_int=_exact_int)
        reply = await host_request('task.finish', {'cell': current_cell_id(), 'result': copied})
        fields = {'pending': reply['pending'], **{key: copied[key] for key in ('status', 'artifact', 'checks', 'remaining')}}
        fields.update((key, value) for key, value in reply.items() if key != 'pending')
        return Soumission(fields)

    async def request(self):
        """Read the exact request for this turn or the mission assigned to this agent."""
        return await host_request('task.request')


class ManagerTask(TaskLifecycle):
    """Start fresh workers and track your direct children. Use print(task) for a quick reference."""

    _workers = """  r = await task.run('mission')                start a fresh worker and wait for its handoff
  h = await task.spawn('mission')              start a fresh worker in parallel, then r = await task.wait(h)"""
    _tracking = """  await task.list()                            direct children and statuses. Read without waiting with task.collect(h)
  task.steer(h, '…'), task.follow_up(h, '…') with keep=True, task.cancel(h), task.delete(h)
Handoff fields: r.status, r.artifact, r.checks, r.remaining, r.error on failure, r.answer_text for a free-form reply.
Submit your own work at the end of a cell with await task.finish(dict(status='done', artifact=…, checks=[…], remaining=[…])).
It returns a submission (r.pending). An error in the batch cancels the handoff.
For method details, use help(task.spawn)."""

    @staticmethod
    def _advice():
        from harness_advise import advise
        return "" if advise._advisor is None else """
  advice = await advise('question')            ask your advisor, which reads your full session. See print(advise)"""

    def __repr__(self):
        return "task — delegate to leaf workers\n" + self._workers + self._advice() + "\n" + self._tracking

    async def spawn(self, objective=None, *, scope=None, deliverable=None, success=None, partial=None,
                    constraints=None, name=None, model=None, thinking=None, advisor=None, access=None, team_brief=None, cwd=None, keep=False, authorize=None):
        """Start an agent with a fresh Python environment and return its handle after admission.

        Omit objective to forward the exact request. Omit model to route or inherit. Inspect h.model, h.routing.
        thinking: off, minimal, low, medium, high, xhigh, max. Omit to inherit.
        advisor='provider/model' sets the model this worker reaches with advise, 'off' disables it. Omit to inherit yours.
        Only a worker that can delegate has advise.
        keep=True keeps the worker available for task.follow_up during this request and occupies a slot.
        cwd selects an existing directory. From a sandbox, omit cwd to reuse the same mount in a separate VM.
        Set team_brief at launch to make the mission visible to the team.
        access={'data': 'read'} grants read access within the limits of your shared.permissions.

        authorize(action) is an optional main-agent filter for spawn, run and fork.
        It requires a compatible sandbox. Only True grants permission, subject to host restrictions.
        Without a filter, a child in the Gondolin VM can modify its directory and access the public web.
        A filtered child cannot delegate or use decide, which would bypass the filter.
        The function (def or async def) is copied at launch and runs in a dedicated host-side Python
        process outside your REPL. If a decision takes over 2 seconds, the filter stops granting access.
        Use a fast, self-contained function with no side effects, secrets or calls to task.
        Files: action.type == 'filesystem'. action.path is a guest PurePosixPath using the spelling
        on disk (on macOS, .ENV arrives as .env). action.operation is exactly 'read', 'stat', 'list'
        or 'write'. Every change counts as 'write', including writes, truncations, creation, deletion,
        renames, links, directories and permissions. For links and renames, action.old_path and
        action.new_path are provided when available. HTTP: action.type == 'http', action.method,
        action.origin and action.pathname. No content, headers or query parameters.
        Example:
            def authorize(action):
                return (action.type == 'filesystem' and not action.path.name.startswith('.env')
                        and action.operation in {'read', 'stat', 'list'})
            h = await task.spawn('Analyze the project', authorize=authorize)
        """
        if objective is None:
            objective = await self.request()
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective must be nonempty text.')
        if model is not None and (not isinstance(model, str) or not model.strip()):
            raise ValueError('Omit model for default routing or supply a selector listed by task.models().')
        fields = [('Scope', scope), ('Deliverable / format', deliverable), ('Success criteria', success),
                  ('Acceptable partial or blocked result', partial), ('Constraints', constraints)]
        if any(v is not None and (not isinstance(v, str) or not v.strip()) for _, v in fields):
            raise ValueError('Omit scope, deliverable, success, partial and constraints or provide nonempty text for each.')
        additions = [f'{k}: {v}' for k, v in fields if v is not None]
        # A minimal request goes through verbatim; preserve the old labelled contract when supplied.
        prompt = '\n\n'.join([f'Objective: {objective}', *additions]) if additions else objective
        options = dict(name=name, access=access, team_brief=team_brief, model=model, thinking=thinking, advisor=advisor)
        data = {'prompt': prompt, 'kwargs': {k: v for k, v in options.items() if v is not None}, 'keep': keep}
        if authorize is not None:
            from harness_authorize import encode
            data['authorize'] = encode(authorize)
        if cwd is not None:
            data['cwd'] = str(cwd)
        if name is None:
            data['defaultName'] = _worker_name(objective)
        payload = await wait_request('task.spawn', data)
        return RLMSpawnHandle(payload['rlm_child_id'], payload['name'], Path(payload['session_dir']), payload['model'], record(payload.get('routing')))

    async def models(self, query='', limit=8):
        """Search configured models. Use model=m.selector at launch. m.usd_per_million has input and output prices, or is None if unknown."""
        payload = await host_request('task.models', {'query': query, 'limit': limit})
        return record(payload['models'])

    async def list(self):
        """List direct children with their names, models and mission statuses, excluding deliverables."""
        payload = await host_request('task.list')
        return record(payload['children'])

    async def run(self, objective=None, **options):
        """Start an agent and wait. Uses the options and permissions of spawn (help(task.spawn)) and returns the handoff from wait."""
        return await self.wait(await self.spawn(objective, **options))

    async def follow_up(self, target, text):
        """Restart a child launched with keep=True after waiting for it. Wait again with task.wait."""
        return record(await host_request('task.follow_up', {'target': _selector(target), 'text': text}))

    async def steer(self, target, text):
        """Update a running child's mission at its next decision."""
        return record(await host_request('task.steer', {'target': _selector(target), 'text': text}))

    async def cancel(self, target):
        """Stop this child and its descendants, keeping the handoff available."""
        return Remise(await host_request('task.cancel', {'target': _selector(target)}))

    async def delete(self, target):
        """Stop and remove a child, returning its last handoff before forgetting it."""
        return Remise(await host_request('task.delete', {'target': _selector(target)}))

    async def collect(self, targets=None):
        """Read available handoffs without waiting. A running child has status running."""
        return await self._remises('task.collect', targets)

    async def wait(self, targets=None, *, timeout=None):
        """Wait for the handoff. With no timeout, task.wait waits indefinitely, even for long-running workers.
        A timeout in seconds returns the current state on expiry (running if still active) without stopping the child.
        One target returns one handoff. Multiple targets or no targets return a list.
        Read r.status and r.artifact. For a free-form reply (unstructured), read r.answer_text.
        On failure, read r.error.
        A correction to your request interrupts a wait started by the current cell with RuntimeError. Workers keep running. End the cell, read it, then wait again.
        """
        if timeout is None:
            return await self._remises('task.wait', targets)
        if type(timeout) not in (int, float) or not 0 <= timeout <= _MAX_WAIT_SECONDS:
            raise ValueError(f'timeout must be between 0 and {_MAX_WAIT_SECONDS} seconds (24 days). '
                             'With no timeout, task.wait waits for the handoff however long it takes.')
        return await self._remises('task.wait', targets, timeout_ms=math.ceil(timeout * 1000))

    async def _remises(self, operation, targets, **options):
        single = targets is not None and not isinstance(targets, (list, tuple))
        selected = [targets] if single else targets
        selectors = [_selector(target) for target in selected] if selected is not None else []
        request = wait_request if operation == 'task.wait' else host_request
        payload = await request(operation, {'targets': selectors, 'cell': current_cell_id(), **options})
        results = [Remise(row) for row in payload['results']]
        return results[0] if single else results


class Task(ManagerTask):
    """Delegate from Python. Use print(task) for a quick reference and help(task.spawn) for method details.

    For a fresh perspective on an independent task, task.run waits and task.spawn returns a handle.
    When the child needs your existing context, the main agent can use task.fork.
    Pass a handle or child name to wait, collect, steer, follow_up, cancel and delete.
    Read results with r.field or r['field']. Use print(r) to see their fields.
    """

    _filter = ""

    def __repr__(self):
        return "task — delegation\n" + self._workers + self._advice() + self._filter + """
  h = await task.fork('mission')               fork this conversation and your variables (main agent only)
  h = await task.fork('mission', workspace='isolated')   then task.diff(h), task.merge(h) or task.discard(h)
""" + self._tracking

    async def checkpoint(self, name):
        """Save the conversation and variables under a name for a future fork."""
        if not isinstance(name, str) or not name.strip():
            raise ValueError('name must be nonempty text.')
        snapshot = harness_fork.snapshot()
        try:
            payload = await host_request('task.checkpoint', {'name': name, 'snapshot': snapshot})
        except BaseException:
            harness_fork.shutil.rmtree(snapshot['directory'], ignore_errors=True)
            raise
        return record(payload)

    async def fork(self, objective, *, at=None, name=None, access=None, team_brief=None, workspace='shared', authorize=None):
        """Copy the main agent's conversation and Python state now or from the checkpoint specified by at.
        The fork cannot delegate. access, team_brief and authorize work as in spawn.
        See help(task.spawn). The filter does not remove data the fork has already inherited.
        workspace='isolated' copies the Git project at fork time, even with at.
        After wait, use diff and then merge or discard before the turn ends.
        The handle's skipped list names the variables that could not be copied.
        """
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError('objective must be nonempty text.')
        if workspace not in ('shared', 'isolated'):
            raise ValueError("workspace must be 'shared' or 'isolated'.")
        if at is not None and not isinstance(at, str):
            at = at.name
        if authorize is not None:
            from harness_authorize import encode
            authorize = encode(authorize)
        snapshot = harness_fork.snapshot() if at is None else None
        args = {'objective': objective, 'at': at, 'workspace': workspace, 'snapshot': snapshot, 'access': access if access is not None else {}}
        if authorize is not None:
            args['authorize'] = authorize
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
        return record(payload)

    async def diff(self, target):
        """Read the completed isolated fork's Git patch since creation."""
        return await host_request('task.diff', {'target': _selector(target)})

    async def merge(self, target):
        """Apply the patch to the parent without staging, then remove the copy. A conflict preserves the copy."""
        return record(await host_request('task.merge', {'target': _selector(target)}))

    async def discard(self, target):
        """Remove the completed isolated fork's working copy without changing the parent."""
        return record(await host_request('task.discard', {'target': _selector(target)}))


class Team:
    """Communication between visible agents in the session. Use print(team) for a quick reference."""
    _report = False

    def _configure(self, report):
        Team._report = report

    def __repr__(self):
        return ("team: await team.roster() lists peers (id field), await team.send(id, 'text') writes to an active peer, "
                "await team.messages(unread=True) reads your inbox. "
                + ("await team.report('progress') shares your progress." if self._report else "team.report unavailable."))

    async def roster(self):
        """List visible agents and their progress. Use the id field to message a peer."""
        return record(await host_request('team.roster'))

    async def report(self, text):
        """Share progress if the mission was launched with team_brief."""
        return record(await host_request('team.report', {'text': text}))

    async def send(self, target, text):
        """Message an active, visible agent by ID or handle."""
        return record(await host_request('team.send', {'to': _selector(target), 'text': text}))

    async def messages(self, peer=None, *, after=0, unread=False):
        """Read messages, optionally filtering by peer, sequence or unread status."""
        return record(await host_request('team.messages', {
            'peer': _selector(peer) if peer is not None else None, 'after': after, 'unread': unread,
        }))


_spawn_doc = ManagerTask.spawn.__doc__
_fork_doc = Task.fork.__doc__


def bind_task(role, authorize, sandbox):
    """One role per kernel. Adapt documentation without changing the host protocol."""
    global task
    if role == 'solo':
        task = solo_task
    else:
        facade = {'main': Task, 'manager': ManagerTask, 'leaf': TaskLifecycle}[role]
        if type(task) is not facade:
            task = facade()
    # Les signatures restent celles du protocole, y compris en cas de refus.
    Task.fork.__doc__ = _fork_doc
    if authorize:
        Task._filter = "\n  authorize=callback on spawn, run and fork    optional main-agent filter, see help(task.spawn)"
        ManagerTask.spawn.__doc__ = _spawn_doc
    else:
        Task._filter = ""
        reason = "main agent only" if role != 'main' else "launcher does not support filters"
        ManagerTask.spawn.__doc__ = _spawn_doc.partition("        authorize(action)")[0] + f"        authorize unavailable ({reason})."
        Task.fork.__doc__ = _fork_doc + f"\n        authorize unavailable ({reason})."
    if sandbox:
        ManagerTask.spawn.__doc__ += "\n        cwd must stay inside the project."
    return task


team = Team()
solo_task = TaskLifecycle()
task = Task()
