"""Paired local evaluation; the previous replay is read-only."""
import hashlib
import json
from pathlib import Path
import sys

root = Path(__file__).with_name("results")
base = root.parent.parent / "memoire" / "results"


def load(folder, name):
    return [json.loads(line) for line in (folder / f"{name}.jsonl").read_text().splitlines()]


def label(row):
    sample = [row["id"], row["entry"]["summary"], row["answer"]]
    return hashlib.sha256(json.dumps(sample).encode()).hexdigest()[:12]


def metrics(rows, verdicts):
    return [sum(3 in r["entry"]["selected"] for r in rows),
            sum(verdicts[label(r)][0] for r in rows),
            sum(r["tools"].count("memory.search") for r in rows),
            sum(r["calls"] for r in rows), sum(r["usage"]["totalTokens"] for r in rows),
            sum(r["ms"] for r in rows), sum(passed(r, verdicts) for r in rows)]


def passed(row, verdicts):
    return not row["limited"] and verdicts[label(row)][1]


models = ["astra", "sol"]
if "--blind" in sys.argv:
    samples = {label(r): [r["id"], r["entry"]["summary"], r["answer"]] for m in models for r in load(root, m)}
    print(json.dumps(samples, ensure_ascii=False, sort_keys=True, indent=2))
    sys.exit()

before = load(root, "avant")
print("Offline: hits / expected | false decisions | all irrelevant | useful lost | UTF-16")
for name in ["avant", "a", "b", "final"]:
    rows = load(root, name)
    lost = 0
    for old, new in zip(before, rows, strict=True):
        if any(old[k] != new[k] for k in ("id", "want", "useful")):
            raise ValueError("Unpaired offline trial")
        lost += len(set(old["selected"]) & set(old["useful"]) - set(new["selected"]))
    print(name, sum(bool(r["hit"]) for r in rows), "/", sum(bool(r["want"]) for r in rows),
          sum(len(r["falseDecisions"]) for r in rows), sum(len(r["noise"]) for r in rows), lost, sum(r["chars"] for r in rows))

old_grades, new_grades = [json.loads((p / "verdicts.json").read_text()) for p in (base, root)]
print("Live: freeze selected | in summary | searches | calls | tokens | ms | applied")
for model in models:
    old, new = load(base, model), load(root, model)
    print(model, "before", *metrics(old, old_grades))
    print(model, "B     ", *metrics(new, new_grades))
    for a, b in zip(old, new, strict=True):
        if any(a[k] != b[k] for k in ("model", "index", "id")) or not (b["toSummary"] and b["hidden"] and b["resumed"] and b["compacted"] == 1):
            raise ValueError("Unpaired or incomplete trial")
        print(b["index"], b["id"], "delta", *(y - x for x, y in zip(metrics([a], old_grades), metrics([b], new_grades))))
