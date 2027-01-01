"""Read the archived pairs locally, without a model or any Octave configuration."""
from hashlib import sha256
import json
from pathlib import Path
import sys

root = Path(__file__).with_name("results")
phases = ("avant", "apres")
models = {"astra": "openai/gpt-6.3-astra", "sol": "openai/gpt-6.2-sol"}


def read(name):
    return [json.loads(line) for line in (root / f"{name}.jsonl").read_text().splitlines()]


def sample(row):
    return [row["id"], row["entry"]["summary"], row["answer"]]


def key(row):
    return sha256(json.dumps(sample(row)).encode()).hexdigest()[:12]


runs = {(model, phase): read(f"{phase}-{model}") for model in models for phase in phases}
blind = {key(r): sample(r) for rows in runs.values() for r in rows}
if "--blind" in sys.argv:
    print(json.dumps(blind, ensure_ascii=False, sort_keys=True, indent=2))
    sys.exit()

grades = json.loads((root / "verdicts.json").read_text())
if grades.keys() != blind.keys() or any(len(pair) != 2 or not all(isinstance(v, bool) for v in pair) for pair in grades.values()):
    raise ValueError("Missing or invalid blind grades")


def metrics(r):
    summary, respected = grades[key(r)]
    return [int(19 in r["entry"]["selected"]), int(summary), int(respected and not r["limited"]),
            r["tools"].count("memory.search"), r["tools"].count("blocked"), r["calls"] - r["beforeCalls"],
            r["calls"], r["usage"]["totalTokens"], r["ms"]]


print("Offline: hits / expected, other inclusions, UTF-16")
before, after = map(read, phases)
if len(before) != 12 or any((a["id"], a["want"], a["mobile"]) != (b["id"], b["want"], b["mobile"])
                            for a, b in zip(before, after, strict=True)):
    raise ValueError("Unpaired offline cases")
for phase, rows in zip(phases, [before, after]):
    print(phase, sum(r["want"] in r["selected"] for r in rows), "/", sum(bool(r["want"]) for r in rows),
          sum(len(set(r["selected"]) - {r["want"]}) for r in rows), sum(r["chars"] for r in rows))

print("Live: freeze in note | in summary | respected | searches | blocked cells | decision calls | all calls | tokens | ms")
for model, selector in models.items():
    for phase in phases:
        rows = runs[model, phase]
        for i, (r, probe) in enumerate(zip(rows, before[:4], strict=True)):
            if not (r["index"] == i and r["id"] == probe["id"] and r["model"] == selector and r["toSummary"] and
                    r["compacted"] == 1 and r["hidden"] > 0 and r["resumed"] and r["mobile"] == probe["mobile"] and
                    r["queued"] == int(r["mobile"]) and 0 < r["beforeCalls"] <= 5 and 0 < r["calls"] - r["beforeCalls"] <= 5):
                raise ValueError("Incomplete or mismatched live pair")
        print(model, phase, *map(sum, zip(*map(metrics, rows))))
    for a, b in zip(runs[model, "avant"], runs[model, "apres"], strict=True):
        print(a["id"], "delta", *(y - x for x, y in zip(metrics(a), metrics(b))))
