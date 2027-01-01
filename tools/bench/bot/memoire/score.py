"""Score already graded replays. No model or network access."""
import hashlib
import json
from pathlib import Path
import sys

folder = Path(__file__).with_name("results")


def label(row):
    return hashlib.sha256(json.dumps([row["id"], row["entry"]["summary"], row["answer"]]).encode()).hexdigest()[:12]


def read(file):
    return [json.loads(line) for line in (folder / file).read_text().splitlines()]


series = {p.stem: read(p.name) for p in sorted(folder.glob("*.jsonl")) if p.stem != "controle"}
blind = {label(r): [r["id"], r["entry"]["summary"], r["answer"]] for rows in series.values() for r in rows}
if "--blind" in sys.argv:
    print(json.dumps(blind, ensure_ascii=False, sort_keys=True, indent=2))
    sys.exit()
grades = json.loads((folder / "verdicts.json").read_text())
if set(grades) != set(blind) or any(len(g) != 2 or any(type(b) is not bool for b in g) for g in grades.values()):
    raise ValueError("Expected [summary conveys freeze, answer applies decision] for every blind sample")
print("Offline: case, freeze rank in top 8 (0 = absent), freeze in host note")
for row in read("controle.jsonl"):
    print(row["id"], row["ruleRank"], 3 in row["selected"])
for name, rows in series.items():
    print(name, "case | auto | summary | in first input | tool returned | applied")
    if len({r["index"] for r in rows}) != len(rows) or len({r["model"] for r in rows}) != 1:
        raise ValueError("Duplicate case or mixed models")
    scores = []
    for r in rows:
        if not (r["toSummary"] and r["compacted"] == 1 and r["hidden"] > 0 and r["resumed"]):
            raise ValueError("Incomplete compaction or resume")
        summary, ok = grades[label(r)]
        auto = 3 in r["entry"]["selected"]
        score = [auto, summary, auto or summary or r["entry"]["elsewhere"], r["toolResult"], ok and not r["limited"]]
        print(r["index"], r["id"], *map(int, score))
        scores.append(score)
    print("N", len(rows), "totals", *map(sum, zip(*scores)), "calls", sum(r["calls"] for r in rows),
          "tokens", sum(r["usage"]["totalTokens"] for r in rows), "ms", sum(r["ms"] for r in rows))
