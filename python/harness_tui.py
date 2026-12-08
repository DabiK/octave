"""Bounded UI inspection. No arbitrary repr, properties, iteration of user objects, or env."""
import builtins as _b
import json as _json
import sys as _sys


def _preview(value):
    kind = _b.type(value)
    if value is None:
        return "NoneType", "None"
    if kind is _b.bool:
        return "bool", "True" if value else "False"
    if kind is _b.str:
        return "str", _json.dumps(value[:96], ensure_ascii=False) + ("…" if _b.len(value) > 96 else "")
    if kind is _b.int:
        bits = _b.int.bit_length(value)
        return "int", _b.str(value) if bits < 512 else "<entier de %d bits>" % bits
    if kind is _b.float:
        return "float", _b.repr(value)
    for cls, name in ((_b.list, "list"), (_b.tuple, "tuple"), (_b.dict, "dict"),
                      (_b.set, "set"), (_b.frozenset, "frozenset"),
                      (_b.bytes, "bytes"), (_b.bytearray, "bytearray")):
        if kind is cls:
            return name, "<%d éléments ; contenu non inspecté>" % cls.__len__(value)
    # Even __class__, metaclass.__name__, __repr__ and __len__ may execute user code.
    return "objet personnalisé/module/fonction", "<non inspecté>"


def snapshot(namespace):
    rows = []
    total = 0
    size = 0
    # dict.copy avoids mutation during iteration. Only exact string keys are considered.
    for name, value in _b.dict.copy(namespace).items():
        if _b.type(name) is not _b.str or name.startswith("_"):
            continue
        total += 1
        if _b.len(rows) >= 64:
            continue
        kind, preview = _preview(value)
        row = dict(name=name[:80] + ("…" if _b.len(name) > 80 else ""), type=kind, preview=preview)
        encoded = _json.dumps(row, ensure_ascii=False)
        if size + _b.len(encoded) > 20000:
            continue
        rows.append(row)
        size += _b.len(encoded)
    return _json.dumps(dict(variables=rows, omitted=total - _b.len(rows)), ensure_ascii=False)


def emit():
    # The caller frame is the actual cell namespace, even if globals/__import__/print
    # have been shadowed by user variables. No object attribute lookup in that namespace.
    _b.print(snapshot(_sys._getframe(1).f_globals))
