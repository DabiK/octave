"""Shared session data through ordinary Python containers and an async commit boundary."""
import json
import math
import reprlib
from rlm import host_request
from rlm.repl import current_cell_id
from harness_record import Record, record

_identity = 'main'
_permissions = {'*': 'write'}


class SharedConflict(RuntimeError):
    def __init__(self, message, spaces=(), details=()):
        super().__init__(message)
        self.spaces = tuple(spaces)
        self.details = tuple(details)


class SharedPermissionError(PermissionError):
    pass


class SharedValueError(ValueError):
    pass


async def _request(operation, **payload):
    if operation in ('commit', 'lots.commit'):
        payload['cellId'] = current_cell_id()
    reply = await host_request('shared.' + operation, payload)
    if not reply.get('ok'):
        error = reply.get('error', {})
        message = error.get('message', 'The shared block failed.')
        if error.get('kind') == 'conflict':
            raise SharedConflict(message, error.get('spaces', ()), error.get('details', ()))
        if error.get('kind') == 'permission':
            raise SharedPermissionError(message)
        raise SharedValueError(message)
    return reply


def _copy(value, depth=0):
    if depth > 40:
        raise SharedValueError('The shared value is nested too deeply.')
    kind = type(value)
    if value is None or kind in (str, bool):
        return value
    if kind is int and abs(value) <= 9007199254740991:
        return value
    if kind is float and math.isfinite(value):
        return value
    if kind is list:
        return [_copy(item, depth + 1) for item in value]
    if kind in (dict, Record) and all(type(key) is str for key in value):
        return {key: _copy(item, depth + 1) for key, item in value.items()}
    raise SharedValueError('shared requires lists, dictionaries with string keys and finite JSON scalars (integers must be exact in 53 bits).')


class _Environment:
    __slots__ = ('_values', '_names')

    def __init__(self, values, names):
        object.__setattr__(self, '_values', values)
        object.__setattr__(self, '_names', frozenset(names))

    def __getattr__(self, name):
        try:
            return object.__getattribute__(self, '_values')[name]
        except KeyError:
            pass
        if not name.startswith('__') and name not in object.__getattribute__(self, '_names'):
            raise AttributeError(self._unselected(name, write=False)) from None
        raise AttributeError(f'Missing shared space: {name}. Initialize its value in a block with the required permissions.') from None

    def __setattr__(self, name, value):
        if name not in self._names:
            raise SharedValueError(self._unselected(name, write=True))
        self._values[name] = value

    def _unselected(self, name, write):
        """An unselected name may be a field of an open space. Show the syntax that works."""
        spaces = sorted(self._names)
        target = next((space for space in spaces if isinstance(self._values.get(space), dict)), spaces[0])
        ref = f'env.{target}' if target.isidentifier() else f'env[{target!r}]'
        if isinstance(self._values.get(target), dict):
            form = f'{ref}[{name!r}]' + (' = …' if write else '')
        elif target not in self._values:
            form = f'{ref} = {{{name!r}: …}}'
        else:
            form = None
        hints = ([f'field of {target}: {form}'] if form else []) + [f'space {name}: async with shared({name!r}) as env']
        hint = '. '.join(hints)
        return f"Space not selected: {name} (this block opened {', '.join(spaces)}). {hint[0].upper()}{hint[1:]}"

    def __delattr__(self, name):
        del self._values[name]

    def __getitem__(self, name):
        return self._values[name]

    def __setitem__(self, name, value):
        self.__setattr__(name, value)

    def __delitem__(self, name):
        del self._values[name]

    def __repr__(self):
        return f'SharedView({reprlib.repr(self._values)})'

    def __reduce__(self):
        return (_Environment, (self._values, tuple(self._names)))


class _Transaction:
    def __init__(self, names):
        self._names = names
        self._transaction = None
        self._entered = False
        self._env = None

    def __reduce__(self):
        raise TypeError('Cannot copy an open shared block. Open a new block in the fork.')

    async def __aenter__(self):
        if self._entered:
            raise SharedValueError('Create a new shared block for each use.')
        self._entered = True
        reply = await _request('begin', spaces=list(self._names))
        self._transaction = reply['transaction']
        self._env = _Environment(reply['values'], self._names)
        return self._env

    async def __aexit__(self, exc_type, exc, tb):
        accepted = False
        try:
            if exc_type is None:
                values = _copy(self._env._values)
                # Bound the payload before sending a protocol frame to the host.
                if len(json.dumps(values, ensure_ascii=False).encode('utf-8')) > 1048576:
                    raise SharedValueError('The shared update is too large. Use references.')
                await _request('commit', transaction=self._transaction, values=values)
                accepted = True
        finally:
            if not accepted:
                try:
                    await _request('abort', transaction=self._transaction)
                except BaseException:
                    pass  # Cancellation/host shutdown also expires the host-side block.
            self._transaction = None
        return False


def _shared_handle():
    # Fork aliases resolve to this kernel's facade, never a copied principal or grant.
    return shared


class _LotView:
    def __init__(self, lots):
        self._data = {key: lot.pop('data') for key, lot in lots.items()}
        self._metadata = lots
        self._actions = {}

    def __getitem__(self, lot_id):
        return self._data[lot_id]

    def metadata(self, lot_id):
        """State of the selected lot (state, owner, version…), excluding its data."""
        return dict(self._metadata[lot_id])

    def _act(self, lot_id, action):
        if lot_id not in self._data:
            raise SharedValueError('Select the lot when opening the block.')
        if lot_id in self._actions:
            raise SharedValueError('Each lot allows one reservation action per block.')
        self._actions[lot_id] = action

    def reserve(self, lot_id):
        """Reserve this lot on block exit. Raises SharedConflict if its state changed."""
        self._act(lot_id, 'reserve')

    def release(self, lot_id):
        """Release this lot on block exit."""
        self._act(lot_id, 'release')


class _LotTransaction:
    def __init__(self, space, ids):
        self._space = space
        self._ids = ids
        self._entered = False

    def __reduce__(self):
        raise TypeError('Open a new lots block in the fork.')

    async def __aenter__(self):
        if self._entered:
            raise SharedValueError('Create a new lots block for each use.')
        self._entered = True
        reply = await _request('lots.begin', space=self._space, ids=list(self._ids))
        self._transaction = reply['transaction']
        self._view = _LotView(reply['lots'])
        return self._view

    async def __aexit__(self, exc_type, exc, tb):
        accepted = False
        try:
            if exc_type is None:
                values = _copy(self._view._data)
                actions = dict(self._view._actions)
                if len(json.dumps([values, actions], ensure_ascii=False).encode('utf-8')) > 1048576:
                    raise SharedValueError('The lot update is too large.')
                await _request('lots.commit', transaction=self._transaction, values=values, actions=actions)
                accepted = True
        finally:
            if not accepted:
                try:
                    await _request('abort', transaction=self._transaction)
                except BaseException:
                    pass  # An interrupted or closed runtime also expires the block on the host.
        return False


class _Lots:
    """Lots are subject to shared.permissions. Only the main agent can create lots.
    Reserving, releasing or modifying a lot requires write access.
    """

    def __repr__(self):
        if _identity != 'main':
            if not _permissions:
                return "shared.lots: no authorized spaces."
            return ("shared.lots: await shared.lots.list(space) on an authorized space. "
                    "Reserving, modifying or releasing a lot requires write access. Only the main agent can create lots.")
        return ("shared.lots: await shared.lots.create('space', {'T1': {…}}), await shared.lots.list('space'), "
                "async with shared.lots('space', 'T1') as lots: lots.reserve('T1') or lots.release('T1'). Read its data with lots['T1'].")

    def __call__(self, space, *ids):
        return _LotTransaction(space, ids)

    async def create(self, space, values):
        """Main agent only. Create a board or add lots to it: {'T1': {…}, 'T2': {…}} with a stable ID for each lot."""
        return record((await _request('lots.create', space=space, values=_copy(values)))['lots'])

    async def list(self, space):
        """List lots and their state (id, state, version…) without reserving them."""
        return record((await _request('lots.list', space=space))['lots'])


class Shared:
    """Shared session data, subject to access= permissions. Use print(shared) for a quick reference."""
    __slots__ = ()
    lots = _Lots()

    @property
    def me(self):
        """Your identity in shared spaces."""
        return _identity

    @property
    def permissions(self):
        """Your permissions per space: read, append or write."""
        return dict(_permissions)

    def __call__(self, *spaces):
        """Subject to shared.permissions (read for read-only access, append to add, write to modify).
        async with shared('tasks', 'info') as env: … publishes changes on successful block exit.

        Use ordinary lists and dictionaries. Keep the block short. A concurrent change raises
        SharedConflict. Read the data again and reconsider your decision. Neither the block
        nor its external side effects are replayed.
        """
        if not spaces or any(type(name) is not str for name in spaces):
            raise SharedValueError('Select the shared spaces by name.')
        return _Transaction(spaces)

    def __reduce__(self):
        return (_shared_handle, ())

    def __repr__(self):
        if not _permissions:
            return f"shared(me={_identity!r}): no authorized spaces. See shared.permissions."
        if _identity != 'main':
            return (f"shared(me={_identity!r}, access={_permissions!r}): read for read-only access, append to add, "
                    "write to modify. For versioned lots, use print(shared.lots).")
        return (f"shared(me={_identity!r}, access={_permissions!r}): async with shared('space') as env: … publishes lists and "
                "dictionaries on block exit. On SharedConflict, read again. For versioned lots, use print(shared.lots).")


shared = Shared()


def bind_shared(identity='main', permissions=None):
    """Display metadata set at startup. Authorization always comes from the host."""
    global _identity, _permissions
    _identity = identity
    _permissions = dict(permissions if permissions is not None else {'*': 'write'})
    return shared
