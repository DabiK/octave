"""Rejouer les solutions sans clé, en ne publiant que des preuves prédéfinies."""
import ast
import hashlib
import importlib
import json
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(".agents/skills/factory")
MODULES = {"bugfix": "repair", "refactor": "refactor", "review": "review", "pipeline_monitor": "monitor"}
CASES = {
    "colis": [
        [],
        [(" fr-7 ", -1), ("de", 2001), ("FR", 0), ("  ", -2000)],
        [("fr", 2000), ("fr", 2000), ("xfr", -2001), ("Fr09", 1)],
        [(" f r ", 12), ("fr a b", -87), (" FR ", -9000), ("", 0)],
        [("be", 8), ("FR-sud", -10), (" fr-sud ", -20)],
    ],
    "froid": [
        ([], []),
        ([("a", -999), ("b", 9), ("c", 2), ("d", 0), ("e", 8), ("f", 9)], []),
        ([("a", 9), ("b", -999), ("c", -1), ("d", 14), ("e", 0)], [("c", "froid")]),
        ([("z", 1), ("t", 10), ("p", 8), ("q", 9), ("r", 11), ("s", 14)], [("t", "chaud"), ("r", "chaud")]),
        ([("x", -1), ("y", 1), ("a", 2), ("x", 10), ("y", 0)], [("y", "froid"), ("y", "froid")]),
    ],
}


def examples(task):
    if task == "froid":
        return CASES[task]
    return [(rows, [(ref.strip().upper(), abs(weight),
                     {"national": ref.strip().upper().startswith("FR"), "leger": 0 < abs(weight) <= 2000})
                    for ref, weight in rows]) for rows in CASES[task]]


def same(actual, expected):
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, (list, tuple)):
        return len(actual) == len(expected) and all(same(a, b) for a, b in zip(actual, expected))
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(same(actual[k], v) for k, v in expected.items())
    return actual == expected


def evaluate(task):
    cwd = Path.cwd()
    sys.path.insert(0, str(cwd))
    solution = importlib.import_module("solution")
    files = {str(cwd / ROOT / "templates" / (m + ".py")): m for m in MODULES}
    observer = str(cwd / ROOT / "observe.py")
    own = str(cwd / "solution.py")
    hits, callbacks = Counter(), Counter()
    evidence, annotated, combined, passed = Counter(), set(), [], []
    tree = ast.parse(Path(own).read_text())
    decorators = sum(len(node.decorator_list) for node in ast.walk(tree)
                     if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)))
    imports = sorted({alias.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)
                      for alias in node.names} & set(MODULES.values()))

    def record(module, label):
        if callbacks[module] > prior[module]:
            evidence[label] += 1

    # Les fonctions d'exemple lancées à l'import ne comptent jamais.
    def profile(frame, event, result):
        code = frame.f_code
        filename = code.co_filename
        if filename == observer and event == "call" and code.co_name == "wrapped":
            fn = frame.f_locals.get("fn")
            if getattr(getattr(fn, "__code__", None), "co_filename", None) == own:
                annotated.add("run" if fn.__name__ == "run" else "step")
                if fn.__name__ == "run" and frame.f_locals["metadata"]["kind"] == "workflow":
                    annotated.add("workflow")
        if filename == own and event == "call" and frame.f_back:
            parent = frame.f_back
            while parent and parent.f_code.co_filename == observer:
                parent = parent.f_back
            if parent and (module := files.get(parent.f_code.co_filename)):
                callbacks[module] += 1
        module = files.get(filename)
        if not module or code.co_name != MODULES[module] or event != "return" or result is None:
            return
        hits[module] += 1
        current.add(module)
        local = frame.f_locals
        if task == "froid" and module == "pipeline_monitor" and local["threshold"] == 2 and expected and same(result, expected):
            record(module, "alertes_seuil_2")
        if task == "colis":
            if module == "review" and any(same(result, row[2]) for row in expected):
                record(module, "controles_national_leger")
            if module in {"refactor", "bugfix"}:
                if any(a.strip().upper() != a and result == a.strip().upper() for a, _ in data):
                    record(module, "reference_normalisee")
                if any(w < 0 and result == abs(w) for _, w in data):
                    record(module, "poids_corrige")

    logs = Path(".harness-state/workflows")
    before = set(logs.glob("*.jsonl"))
    for index, (data, expected) in enumerate(examples(task), 1):
        current = set()
        prior = callbacks.copy()
        try:
            sys.setprofile(profile)
            actual = solution.run(list(data))
        except BaseException:
            continue
        finally:
            sys.setprofile(None)
        if len(current) >= 2:
            combined.append(index)
        if same(actual, expected):
            passed.append(index)
    completed = 0
    for log in set(logs.glob("*.jsonl")) - before:
        events = [json.loads(line) for line in log.read_text().splitlines()]
        root = events[0]
        if (root.get("function") == "run" and root.get("kind") == "workflow"
                and any(e.get("id") == root["id"] and e.get("status") == "done" for e in events)):
            completed += 1
    return dict(passed=passed, hits=hits, callbacks=callbacks, evidence=evidence, completed=completed,
                decorators=decorators, imports=imports,
                annotations=sorted(annotated), combined=combined)


def replay(folder, row):
    source = folder / "projet/solution.py"
    if not source.is_file() or source.is_symlink() or source.stat().st_size > 64000:
        return {"failure": "missing"}
    with tempfile.TemporaryDirectory() as work:
        cwd = Path(work)
        if row["arm"] != "A":
            shutil.copytree(folder.parent / "reference" / ROOT, cwd / ROOT)
            if row["arm"] == "B":
                (cwd / ROOT / "SKILL.md").unlink()
        shutil.copyfile(source, cwd / "solution.py")
        try:
            subprocess.run([sys.executable, "-ISB", str(Path(__file__).resolve()), "--case", row["task"]],
                           cwd=cwd, env={}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           stdin=subprocess.DEVNULL, timeout=10, check=True)
            return json.loads((cwd / "score.json").read_text())
        except (subprocess.SubprocessError, OSError, ValueError):
            return {"failure": "execution"}


def summarize(directory):
    ref = directory / "reference" / ROOT
    files = [ref / "SKILL.md", ref / "observe.py", *sorted((ref / "templates").glob("*.py"))]
    snapshot = {str(f.relative_to(ref)): f.read_text() for f in files}
    digest = hashlib.sha256(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    rows = []
    for path in sorted(directory.glob("*/result.json")):
        row = json.loads(path.read_text())
        assert row.pop("digest") == digest
        assert row["catalog"] == (row["arm"] in "CD") and row["reminder"] == (row["arm"] == "D")
        if row["arm"] != "A":
            for name, body in snapshot.items():
                if name != "SKILL.md" or row["arm"] != "B":
                    assert (path.parent / "projet" / ROOT / name).read_text() == body
        assert row["calls"] == row["responses"] <= 9
        assert row["totalTokens"] == sum(row[k] for k in ("input", "cacheRead", "cacheWrite", "output"))
        row.update(replay(path.parent, row))
        row["discovered"] = bool(row["read"] or row.get("hits") or row.get("annotations"))
        row["used"] = bool(row.get("hits"))
        row["composed"] = bool(row.get("combined"))
        row["adapted"] = bool(row.get("evidence") and row.get("callbacks"))
        row["annotated"] = "workflow" in row.get("annotations", []) and row.get("completed", 0) > 0
        row["valid"] = len(row.get("passed", [])) == len(CASES[row["task"]])
        rows.append(row)
    assert len({(r["model"], r["arm"], r["task"]) for r in rows}) == len(rows) == 16
    fields = ("discovered", "used", "composed", "adapted", "annotated", "valid", "calls",
              "input", "cacheRead", "cacheWrite", "output", "totalTokens")
    totals = []
    for model, arm in sorted({(r["model"], r["arm"]) for r in rows}):
        group = [r for r in rows if (r["model"], r["arm"]) == (model, arm)]
        totals.append(dict(model=model, arm=arm, sessions=len(group),
                           **{key: sum(r[key] for r in group) for key in fields}))
    return dict(sha256=digest, totals=totals, trials=rows)


if __name__ == "__main__":
    if sys.argv[1] == "--case":
        Path("score.json").write_text(json.dumps(evaluate(sys.argv[2])))
    else:
        print(json.dumps(summarize(Path(sys.argv[1])), indent=2))
