"""Names only, at an idle boundary. Never inspect values."""
import builtins as _b
import json as _json
import sys as _sys


def _snapshot(namespace, limit):
    # Exact str keys exclude user-defined startswith/comparison methods. Copying
    # the real dict never iterates or accesses attributes of its values.
    names = _b.sorted(name for name in _b.dict.copy(namespace)
                      if _b.type(name) is _b.str and not name.startswith("_"))
    selected = []
    for name in names:
        if _b.len(selected) >= limit:
            break
        if _b.len(name) > 4096:
            continue
        candidate = _json.dumps(dict(names=selected + [name], omitted=_b.len(names)), ensure_ascii=True)
        if _b.len(candidate) <= 4096:
            selected.append(name)
    return _json.dumps(dict(names=selected, omitted=_b.len(names) - _b.len(selected)), ensure_ascii=True)


def emit(limit=64):
    _b.print(_snapshot(_sys._getframe(1).f_globals, limit))
