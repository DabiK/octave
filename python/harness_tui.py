"""Bounded UI inspection. No arbitrary repr, properties, iteration of user objects, or env."""
import builtins as _b
import json as _json
import sys as _sys
import itertools as _it


def _preview(value, depth=0):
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
            count = cls.__len__(value)
            if depth == 0 and (cls is _b.list or cls is _b.tuple or cls is _b.dict):
                if cls is _b.dict:
                    parts = [_preview(k, 1)[1] + ": " + _preview(v, 1)[1]
                             for k, v in _it.islice(_b.dict.items(value), 3)]
                    body = "{" + ", ".join(parts) + (", …" if count > 3 else "") + "}"
                else:
                    parts = [_preview(cls.__getitem__(value, i), 1)[1] for i in _b.range(_b.min(count, 3))]
                    body = "[" + ", ".join(parts) + (", …" if count > 3 else "") + "]"
                preview = "<%d éléments> " % count + body
                return name, preview[:240] + ("…" if _b.len(preview) > 240 else "")
            return name, "<%d éléments ; contenu non inspecté>" % count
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


def _item(value, index):
    kind = _b.type(value)
    if kind is _b.list or kind is _b.tuple:
        return kind.__getitem__(value, index)
    if kind is _b.dict:
        # Items expose the stored value without hashing a possibly active custom key.
        pair = _b.next(_it.islice(_b.dict.items(value), index, index + 1), None)
        if pair is not None:
            return pair[1]
    raise _b.ValueError("Chemin indisponible dans cet instantané.")


def detail(namespace, name, path_json="[]", offset=0):
    path = _json.loads(path_json)
    if (_b.type(name) is not _b.str or name.startswith("_")
            or _b.type(path) is not _b.list or _b.len(path) > 8
            or _b.any(_b.type(i) is not _b.int or i < 0 or i >= 10000 for i in path)
            or _b.type(offset) is not _b.int or offset < 0 or offset > 10000):
        raise _b.ValueError("Demande d’inspection invalide.")
    missing = _b.object()
    value = _b.next((v for k, v in _it.islice(_b.dict.items(namespace), 100000)
                    if _b.type(k) is _b.str and k == name), missing)
    if value is missing:
        raise _b.ValueError("Variable absente de cet instantané borné.")
    for index in path:
        value = _item(value, index)
    kind = _b.type(value)
    typ, preview = _preview(value)
    result = dict(name=name, path=path, offset=offset, type=typ, preview=preview,
                  total=0, omitted=0, next=None, children=[])
    if kind is _b.str or kind is _b.bytes or kind is _b.bytearray:
        total = kind.__len__(value)
        part = kind.__getitem__(value, _b.slice(offset, offset + 1000))
        result.update(total=total, text=part if kind is _b.str else kind.hex(part))
        if offset + 1000 < total and offset + 1000 <= 10000:
            result["next"] = offset + 1000
        result["omitted"] = _b.max(0, total - 11000)
    elif kind is _b.list or kind is _b.tuple or kind is _b.dict:
        total = kind.__len__(value)
        bound = _b.min(total, 10000)
        end = _b.min(offset + 25, bound)
        if kind is _b.dict:
            items = _it.islice(_b.dict.items(value), offset, end)
        else:
            items = ((i, kind.__getitem__(value, i)) for i in _b.range(offset, end))
        for index, (key, child) in _b.enumerate(items, offset):
            child_kind = _b.type(child)
            child_type, child_preview = _preview(child)
            label = _preview(key)[1] if kind is _b.dict else "[%d]" % index
            result["children"].append(dict(index=index, label=label, type=child_type,
                preview=child_preview, expandable=_b.any(child_kind is cls for cls in (_b.list, _b.tuple, _b.dict, _b.str, _b.bytes, _b.bytearray))))
        result.update(total=total, omitted=total - bound)
        if end < bound:
            result["next"] = end
    return _json.dumps(result, ensure_ascii=False)


def emit_detail(name, path_json="[]", offset=0):
    _b.print(detail(_sys._getframe(1).f_globals, name, path_json, offset))
