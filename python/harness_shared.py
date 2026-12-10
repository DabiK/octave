"""Shared session data through ordinary Python containers and an async commit boundary."""
import json
import math
import reprlib
from rlm import host_request

_identity = 'main'
_permissions = {'*': 'write'}


class SharedConflict(RuntimeError):
    def __init__(self, message, spaces=()):
        super().__init__(message)
        self.spaces = tuple(spaces)


class SharedPermissionError(PermissionError):
    pass


class SharedValueError(ValueError):
    pass


async def _request(operation, **payload):
    reply = await host_request('shared.' + operation, payload)
    if not reply.get('ok'):
        error = reply.get('error', {})
        message = error.get('message', 'Échec du bloc shared.')
        if error.get('kind') == 'conflict':
            raise SharedConflict(message, error.get('spaces', ()))
        if error.get('kind') == 'permission':
            raise SharedPermissionError(message)
        raise SharedValueError(message)
    return reply


def _copy(value, depth=0):
    if depth > 40:
        raise SharedValueError('Valeur shared trop imbriquée.')
    kind = type(value)
    if value is None or kind in (str, bool):
        return value
    if kind is int and abs(value) <= 9007199254740991:
        return value
    if kind is float and math.isfinite(value):
        return value
    if kind is list:
        return [_copy(item, depth + 1) for item in value]
    if kind is dict and all(type(key) is str for key in value):
        return {key: _copy(item, depth + 1) for key, item in value.items()}
    raise SharedValueError('shared : listes, dictionnaires à clés texte et scalaires JSON finis requis (entiers exacts sur 53 bits).')


class _Environment:
    __slots__ = ('_values', '_names')

    def __init__(self, values, names):
        object.__setattr__(self, '_values', values)
        object.__setattr__(self, '_names', frozenset(names))

    def __getattr__(self, name):
        try:
            return object.__getattribute__(self, '_values')[name]
        except KeyError:
            raise AttributeError(f'Espace shared absent : {name}. Initialisez sa valeur dans un bloc autorisé.') from None

    def __setattr__(self, name, value):
        if name not in self._names:
            raise SharedValueError(f'Espace non sélectionné : {name}.')
        self._values[name] = value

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
        raise TypeError('Un bloc shared ouvert ne se copie pas; ouvrir un nouveau bloc dans la branche.')

    async def __aenter__(self):
        if self._entered:
            raise SharedValueError('Créer un nouveau bloc shared pour chaque utilisation.')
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
                    raise SharedValueError('Publication shared trop volumineuse; utiliser des références.')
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


class Shared:
    __slots__ = ()

    @property
    def me(self):
        return _identity

    @property
    def permissions(self):
        return dict(_permissions)

    def __call__(self, *spaces):
        """async with shared('tasks', 'infos') as env: ...; commit on successful exit.

        Use ordinary lists/dicts. Keep the block short. A concurrent change raises
        SharedConflict; read again and reconsider. No body or external effect is replayed.
        """
        if not spaces or any(type(name) is not str for name in spaces):
            raise SharedValueError('Sélectionner les noms des espaces shared.')
        return _Transaction(spaces)

    def __reduce__(self):
        return (_shared_handle, ())

    def __repr__(self):
        return f'shared(me={_identity!r}, access={_permissions!r}); async with shared("espace") as env: ...'


shared = Shared()


def bind_shared(identity='main', permissions=None):
    """Bootstrap display metadata only; authorization always comes from the host caller."""
    global _identity, _permissions
    _identity = identity
    _permissions = dict(permissions if permissions is not None else {'*': 'write'})
    return shared
