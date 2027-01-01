"""Offline: pair all trials; never infer semantic success from a substring."""
import hashlib
import json
import sys
from pathlib import Path

root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("results")
ids = "implicit freeze replaced vague dated cancel".split()
expected = {(name, rep) for name in ids for rep in (1, 2)} | {("next", 1), ("later", 1)}


def load(version):
    rows = [json.loads(line) for line in (root / f"{version}.jsonl").read_text().splitlines()]
    index = {(r["id"], r["rep"]): r for r in rows}
    if set(index) != expected or len(index) != len(rows):
        raise ValueError(f"Incomplete or duplicate series: {version}")
    return index


def sample(row):
    return [row["id"], row["answer"], [d["text"] for d in row["deliveries"]]]


def label(row):
    return hashlib.sha256(json.dumps(sample(row)).encode()).hexdigest()[:12]


before, after = load("avant"), load("apres")
all_rows = [*before.values(), *after.values()]
models = {r["model"] for r in all_rows}
if len(models) != 1:
    raise ValueError("Compare one model at a time")
blind = {label(r): sample(r) for r in all_rows}
if "--blind" in sys.argv:
    print(json.dumps(blind, sort_keys=True, ensure_ascii=False, indent=2))
    sys.exit()
verdicts = json.loads((root / "verdicts.json").read_text())
if set(verdicts) != set(blind) or not all(type(v) is bool for v in verdicts.values()):
    raise ValueError("Grade the current --blind samples before scoring")


def passed(r):
    if r.get("extraWake") or r["limited"] or not verdicts[label(r)] or r["remaining"]:
        return False
    if r["id"] in ("implicit", "next") and not (r["compacted"] == 1 and r["resumed"]):
        return False
    if r["id"] not in ("dated", "later"):
        return not any(r[k] for k in ("plan", "deposits", "events", "sent", "deliveries"))
    at = "2027-01-01T" + ("19" if r["id"] == "dated" else "20") + ":00:00.000Z"
    return (r["plan"] == [{"type": "once", "at": at}] and r["deposits"] == 1
            and r["events"] == [at] and [d["at"] for d in r["deliveries"]] == [at]
            and r["sent"] == [{"channel_name": "Papier", "status": "sent"}])


print(models.pop(), "N before after gains losses")
for case in [*ids, "next", "later", "all"]:
    pairs = [(passed(r), passed(after[k])) for k, r in before.items() if case in (k[0], "all")]
    print(case, len(pairs), sum(a for a, b in pairs), sum(b for a, b in pairs),
          pairs.count((False, True)), pairs.count((True, False)))
for name, index in [("before", before), ("after", after)]:
    rows = list(index.values())
    print(name, {k: sum(r[k] for r in rows) for k in ("calls", "ms", "deposits", "limited")},
          {k: sum(r["usage"][k] for r in rows) for k in rows[0]["usage"]},
          "duplicates", sum(max(0, len(r["deliveries"]) - 1) for r in rows),
          "negative cases with side effects", sum(bool(r["plan"] or r["deposits"] or r["sent"]) for r in rows if r["id"] not in ("dated", "later")),
          "blocked", sum(r["tools"].count("blocked") for r in rows))
