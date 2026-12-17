"""Copie et évaluation isolée de la règle du principal de confiance (dill exécute du code)."""
import asyncio
import base64
import inspect
import io
import json
import os
from pathlib import PurePosixPath
from types import SimpleNamespace
import warnings

import dill


class _CallbackPickler(dill.Pickler):
    def persistent_id(self, obj):
        # dill rouvrirait les fichiers avec leur mode d’origine, y compris « w ».
        if isinstance(obj, io.IOBase):
            raise TypeError


def encode(callback) -> str:
    if not callable(callback):
        raise TypeError("authorize doit être une fonction.")
    try:
        buffer = io.BytesIO()
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')
            _CallbackPickler(buffer, recurse=True).dump(callback)
        return base64.b64encode(buffer.getvalue()).decode('ascii')
    except Exception:
        # Ne pas remonter l’exception de sérialisation ni sa chaîne de causes.
        pass
    raise TypeError("Impossible de copier la fonction authorize et ses dépendances.")


def _action(data):
    if data['type'] == 'http':
        return SimpleNamespace(type='http', method=data['method'], origin=data['origin'], pathname=data['pathname'])
    if data['type'] != 'filesystem':
        raise ValueError

    def path(key):
        return PurePosixPath(data[key]) if data.get(key) is not None else None

    return SimpleNamespace(type='filesystem', operation=data['operation'], path=path('path'),
                           old_path=path('oldPath'), new_path=path('newPath'), flags=data.get('flags'))


def _serve():
    # Garder le protocole hors de portée des print/input, y compris les écritures natives.
    requests = os.fdopen(os.dup(0), 'rb')
    replies = os.fdopen(os.dup(1), 'wb', buffering=0)
    with open(os.devnull, 'r+b') as null:
        os.dup2(null.fileno(), 0)
        os.dup2(null.fileno(), 1)

    callback = dill.loads(base64.b64decode(requests.readline().rstrip(b'\n'), validate=True))
    if not callable(callback):
        return
    with asyncio.Runner() as runner:
        replies.write(b'\x01')
        for line in requests:
            try:
                result = callback(_action(json.loads(line)))
                if inspect.isawaitable(result):
                    result = runner.run(result)
                allowed = result is True
            except BaseException:
                allowed = False
            replies.write(bytes([allowed]))


if __name__ == '__main__':
    _serve()
