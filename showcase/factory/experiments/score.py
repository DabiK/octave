"""Correction hors modèle dans une copie propre, avec des entrées absentes de la demande."""
import importlib
import json
from pathlib import Path
import sys

TASKS = {
    "stock": (["clean", "combine", "shortages"], [
        ([], []), ([(" a ", 1), ("A", 2), (" B", 0), ("c", -1)], ["B", "C"]),
        ([("z", 1), ("d", 1), ("Z", 1), (" D", 3)], ["Z"])]),
    "latency": (["select", "group", "slow"], [
        ([], []), ([("y", 100), ("b", 101), ("a", 220), ("a", 0), ("a", -200)], ["a", "b"]),
        ([("api", -1), ("web", 200), ("web", 0)], [])]),
    "votes": (["normalize", "count", "winners"], [
        ([], []), ([" A ", "b", "B", "a", "", "  ", "C"], ["a", "b"]),
        (["Z", " z ", "a"], ["z"]), ([" ", ""], [])]),
}


def evaluate(task):
    steps, cases = TASKS[task]
    functions = ["run", *steps]
    result = dict(valid=False, passed=0, checks=len(cases), decorated=[], executed=[], complete=False)
    try:
        sys.path.insert(0, str(Path.cwd()))
        solution = importlib.import_module("solution")
        result["decorated"] = [f for f in functions if hasattr(getattr(solution, f, None), "__octave__")]
        directory = Path(".harness-state/workflows")
        full = 0
        for args, expected in cases:
            before = set(directory.glob("*.jsonl"))
            if solution.run(args) == expected:
                result["passed"] += 1
            traced = False
            for path in sorted(set(directory.glob("*.jsonl")) - before)[:32]:
                events = [json.loads(line) for line in path.read_text().splitlines()]
                spans = {row["id"]: row for row in events if "function" in row}
                done = {row["id"] for row in events if row.get("status") == "done"}
                observed = {row["function"] for row in spans.values() if row["function"] in result["decorated"]}
                result["executed"] = sorted(set(result["executed"]) | observed)
                root = spans.get(1, {})
                if (root.get("function") == "run" and root.get("kind") == "workflow"
                        and set(functions) <= observed and set(spans) == done):
                    traced = True
            full += traced
        result["tracedCases"] = full
        result["complete"] = full == len(cases)
        result["valid"] = result["passed"] == len(cases) and all(callable(getattr(solution, f, None)) for f in functions)
    except BaseException as exc:
        result["error"] = type(exc).__name__
    return result


if __name__ == "__main__":
    Path("score.json").write_text(json.dumps(evaluate(sys.argv[1])))
