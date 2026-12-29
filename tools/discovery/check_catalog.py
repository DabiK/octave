"""Check or sync public REPL operations from source, without importing the kernel or calling a model."""

import argparse
import ast
import json
import os
import sys
import tempfile
import textwrap
from pathlib import Path

PYTHON = Path(__file__).resolve().parents[2] / "python"

# Bound names include handles returned by the public facades. Internal helpers,
# serialization methods, result records and the search service are not search targets.
FACADES = {
    "advise": {"Advise": "advise"},
    "compaction": {"Compaction": "compaction"},
    "decide": {"Decide": "decide"},
    "process": {"Processes": "process", "Job": "job"},
    "reminder": {"Reminder": "reminder"},
    "repl": {"Repl": "repl"},
    "schedule": {"Schedule": "schedule"},
    "shared": {"Shared": "shared", "_Lots": "shared.lots", "_LotView": "lots"},
    "task": {"TaskLifecycle": "task", "ManagerTask": "task", "Task": "task", "Team": "team"},
    "ui": {"UI": "ui", "Widget": "widget", "FlowWidget": "flow", "ViewWidget": "view"},
    "user": {"User": "user", "Question": "question"},
    "web": {"Web": "web"},
}
FUNCTIONS = {"observe": {"observe"}, "shell": {"bash", "environment"}, "wait": {"wait_any"}}
DEFS = (ast.FunctionDef, ast.AsyncFunctionDef)


def _operations():
    for module in sorted(FACADES.keys() | FUNCTIONS.keys()):
        path = PYTHON / f"harness_{module}.py"
        source = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        classes = FACADES.get(module, {})
        functions = FUNCTIONS.get(module, set())
        missing = set(classes) | functions
        for node in source.body:
            if isinstance(node, DEFS) and node.name in functions:
                missing.discard(node.name)
                yield node.name, node
            if not isinstance(node, ast.ClassDef) or node.name not in classes:
                continue
            if node.name not in missing:
                raise AssertionError(f"{path.name}: duplicate registered class {node.name}")
            missing.remove(node.name)
            prefix = classes[node.name]
            for method in node.body:
                if not isinstance(method, DEFS):
                    continue
                if method.name.startswith("_") and method.name != "__call__":
                    continue
                # Only expose the getter, even for a property with a setter.
                if any(
                    isinstance(d, ast.Attribute) and d.attr in ("setter", "deleter")
                    for d in method.decorator_list
                ):
                    continue
                if not any(isinstance(d, ast.Name) and d.id == "staticmethod" for d in method.decorator_list):
                    args = method.args.posonlyargs or method.args.args
                    if not args:
                        raise AssertionError(f"{prefix}.{method.name}: missing method receiver")
                    args.pop(0)
                yield prefix if method.name == "__call__" else f"{prefix}.{method.name}", method
        if missing:
            raise AssertionError(f"{path.name}: registered definitions not found: {sorted(missing)}")


def _catalog():
    rows = json.loads((PYTHON / "octave_capabilities.json").read_text(encoding="utf-8"))
    if not isinstance(rows, list):
        raise TypeError("Expected an array of catalog entries")
    actual = {}
    for row in rows:
        name = row.get("name") if isinstance(row, dict) else None
        if not isinstance(name, str) or not all(part.isidentifier() for part in name.split(".")):
            raise AssertionError(f"Invalid catalog name: {name!r}")
        if name in actual:
            raise AssertionError(f"Duplicate catalog entry: {name}")
        for language in ("en", "fr"):
            if language == "fr" and language not in row:
                continue
            text = row.get(language)
            if not isinstance(text, str) or not text.strip():
                raise AssertionError(f"{name}: missing {language} description")
        actual[name] = row
    return actual


def _summary(name, node):
    doc = (ast.get_docstring(node) or "").strip()
    if not doc:
        raise AssertionError(f"{name}: add an English docstring or a curated catalog entry before syncing")
    return textwrap.shorten(doc.split("\n\n", 1)[0], width=240, placeholder="…")


def _reconcile(*, update):
    rows = _catalog()
    operations = {}
    for name, node in _operations():
        if name in operations:
            raise AssertionError(f"Duplicate public operation: {name}")
        operations[name] = node

    stale = rows.keys() - operations.keys()
    if stale:
        raise AssertionError(f"Review removed or unregistered operations before syncing: {sorted(stale)}")
    missing = operations.keys() - rows.keys()
    if missing and not update:
        raise AssertionError(f"Missing catalog entries: {sorted(missing)}. Run npm run build:discovery.")

    changed = []
    for name, node in operations.items():
        prop = any(isinstance(d, ast.Name) and d.id == "property" for d in node.decorator_list)
        signature = "" if prop else f"({ast.unparse(node.args)})"
        asynchronous = isinstance(node, ast.AsyncFunctionDef)
        row = rows.get(name)
        if row is None:
            rows[name] = {
                "name": name,
                "signature": signature,
                "async": asynchronous,
                "en": _summary(name, node),
            }
        elif row.get("signature") == signature and row.get("async") is asynchronous:
            continue
        elif not update:
            raise AssertionError(
                f"{name}: expected signature {signature!r} and async={asynchronous}. Run npm run build:discovery."
            )
        else:
            row.update({"signature": signature, "async": asynchronous})
        changed.append(name)
    return rows, changed


def check():
    _reconcile(update=False)


def sync():
    """Retain the curated descriptions and order, then append new operations in source order."""
    rows, changed = _reconcile(update=True)
    if not changed:
        return []
    path = PYTHON / "octave_capabilities.json"
    body = ",\n".join("  " + json.dumps(row, ensure_ascii=False) for row in rows.values())
    with tempfile.TemporaryDirectory(dir=path.parent) as staging:
        pending = Path(staging) / path.name
        pending.write_text("[\n" + body + "\n]\n", encoding="utf-8")
        pending.chmod(path.stat().st_mode & 0o777)
        os.replace(pending, path)
    return changed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--sync",
        action="store_true",
        help="Refresh signatures and add new operations from English docstrings.",
    )
    args = parser.parse_args()
    try:
        if args.sync:
            changed = sync()
            print(
                f"Updated {len(changed)} operations: {', '.join(changed)}"
                if changed
                else "Catalog already current."
            )
        else:
            check()
    except (AssertionError, OSError, SyntaxError, TypeError, ValueError) as error:
        sys.exit(f"Discovery catalog check failed ({error}).")
