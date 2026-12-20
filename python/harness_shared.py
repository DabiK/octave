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
        message = error.get('message', 'Échec du bloc shared.')
        if error.get('kind') == 'conflict':
            raise SharedConflict(message, error.get('spaces', ()), error.get('details', ()))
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
    if kind in (dict, Record) and all(type(key) is str for key in value):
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
            pass
        if not name.startswith('__') and name not in object.__getattribute__(self, '_names'):
            raise AttributeError(self._unselected(name, write=False)) from None
        raise AttributeError(f'Espace shared absent : {name}. Initialisez sa valeur dans un bloc autorisé.') from None

    def __setattr__(self, name, value):
        if name not in self._names:
            raise SharedValueError(self._unselected(name, write=True))
        self._values[name] = value

    def _unselected(self, name, write):
        """Nom hors du bloc : souvent un champ d'un espace ouvert. Dire la forme qui s'exécute."""
        spaces = sorted(self._names)
        target = next((space for space in spaces if isinstance(self._values.get(space), dict)), spaces[0])
        ref = f'env.{target}' if target.isidentifier() else f'env[{target!r}]'
        if isinstance(self._values.get(target), dict):
            form = f'{ref}[{name!r}]' + (' = …' if write else '')
        elif target not in self._values:
            form = f'{ref} = {{{name!r}: …}}'
        else:
            form = None
        hints = ([f'champ de {target} : {form}'] if form else []) + [f'espace {name} : async with shared({name!r}) as env']
        hint = ' ; '.join(hints)
        return f"Espace non sélectionné : {name} (ce bloc a ouvert {', '.join(spaces)}). {hint[0].upper()}{hint[1:]}"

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


class _LotView:
    def __init__(self, lots):
        self._data = {key: lot.pop('data') for key, lot in lots.items()}
        self._metadata = lots
        self._actions = {}

    def __getitem__(self, lot_id):
        return self._data[lot_id]

    def metadata(self, lot_id):
        """État du lot sélectionné (state, owner, version…), sans ses données."""
        return dict(self._metadata[lot_id])

    def _act(self, lot_id, action):
        if lot_id not in self._data:
            raise SharedValueError('Sélectionner le lot à l’ouverture du bloc.')
        if lot_id in self._actions:
            raise SharedValueError('Un lot accepte une seule action de réservation par bloc.')
        self._actions[lot_id] = action

    def reserve(self, lot_id):
        """Réserver ce lot à la sortie du bloc. SharedConflict si son état a changé."""
        self._act(lot_id, 'reserve')

    def release(self, lot_id):
        """Libérer ce lot à la sortie du bloc."""
        self._act(lot_id, 'release')


class _LotTransaction:
    def __init__(self, space, ids):
        self._space = space
        self._ids = ids
        self._entered = False

    def __reduce__(self):
        raise TypeError('Ouvrir un nouveau bloc de lots dans la branche.')

    async def __aenter__(self):
        if self._entered:
            raise SharedValueError('Créer un nouveau bloc de lots pour chaque utilisation.')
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
                    raise SharedValueError('Publication de lots trop volumineuse.')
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
    """Lots selon shared.permissions. Création réservée au principal.
    La réservation, la libération et les modifications exigent write.
    """

    def __repr__(self):
        if _identity != 'main':
            if not _permissions:
                return "shared.lots : aucun espace autorisé."
            return ("shared.lots : await shared.lots.list(espace) sur un espace autorisé. "
                    "Réserver, modifier ou libérer un lot exige write. Création réservée au principal.")
        return ("shared.lots : await shared.lots.create('espace', {'T1': {…}}) ; await shared.lots.list('espace') ; "
                "async with shared.lots('espace', 'T1') as lots: lots.reserve('T1') ou lots.release('T1') ; lots['T1'] lit ses données.")

    def __call__(self, space, *ids):
        return _LotTransaction(space, ids)

    async def create(self, space, values):
        """Principal uniquement. Créer un tableau de lots, ou y ajouter des lots : {'T1': {…}, 'T2': {…}} avec un identifiant stable par lot."""
        return record((await _request('lots.create', space=space, values=_copy(values)))['lots'])

    async def list(self, space):
        """Lister les lots et leur état (id, state, version…) sans les réserver."""
        return record((await _request('lots.list', space=space))['lots'])


class Shared:
    """Données communes de la session, selon les droits accordés par access=. print(shared) donne l'aide-mémoire."""
    __slots__ = ()
    lots = _Lots()

    @property
    def me(self):
        """Ton identité dans les espaces partagés."""
        return _identity

    @property
    def permissions(self):
        """Tes droits par espace : read, append ou write."""
        return dict(_permissions)

    def __call__(self, *spaces):
        """Selon shared.permissions (read en lecture seule, append pour ajouter, write pour modifier).
        async with shared('tasks', 'infos') as env: … publie les changements à la sortie réussie du bloc.

        Listes et dictionnaires ordinaires. Garde le bloc court. Un changement concurrent lève
        SharedConflict : relis puis décide à nouveau. Ni le bloc ni ses effets extérieurs ne sont rejoués.
        """
        if not spaces or any(type(name) is not str for name in spaces):
            raise SharedValueError('Sélectionner les noms des espaces shared.')
        return _Transaction(spaces)

    def __reduce__(self):
        return (_shared_handle, ())

    def __repr__(self):
        if not _permissions:
            return f"shared(me={_identity!r}) : aucun espace autorisé. Voir shared.permissions."
        if _identity != 'main':
            return (f"shared(me={_identity!r}, access={_permissions!r}) : read en lecture seule, append pour ajouter, "
                    "write pour modifier. Lots versionnés : print(shared.lots).")
        return (f"shared(me={_identity!r}, access={_permissions!r}) : async with shared('espace') as env: … publie listes et "
                "dictionnaires à la sortie du bloc ; SharedConflict demande de relire. Lots versionnés : print(shared.lots).")


shared = Shared()


def bind_shared(identity='main', permissions=None):
    """Métadonnées d'affichage posées au démarrage ; l'autorisation vient toujours de l'hôte."""
    global _identity, _permissions
    _identity = identity
    _permissions = dict(permissions if permissions is not None else {'*': 'write'})
    return shared
