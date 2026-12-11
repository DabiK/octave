#!/usr/bin/env python3
"""Five paired, sequential replays of the frozen Octave / Codex vanilla benchmark."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys


HERE = Path(__file__).resolve().parent
MODES = ("octave-5", "codex-vanilla")


def load(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read(path):
    return json.loads(path.read_text())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fixture_hash(workspace):
    result = hashlib.sha256()
    for path in sorted([*workspace.glob("*.csv"), workspace / "workload.py"]):
        result.update(path.name.encode())
        result.update(path.read_bytes())
    return result.hexdigest()


def dump(path, payload):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2, ensure_ascii=False))
    temporary.replace(path)


def measure(report, path, mode):
    score = report["score"]
    row = {"mode": mode, "wallMs": report["wallMs"], "exitCode": report["exitCode"],
           "usedMessage": score["usedMessage"], "totalCorrect": score["totalCorrect"],
           "checksCorrect": score["checksCorrect"], "protocolOK": score["protocolChecksCorrect"],
           "checkOrder": score["checkOrder"], "modelConfigurationOK": False}
    if mode == "octave-5" and (metrics := report.get("octave")):
        usage = list(metrics["usage"].values())
        row.update(calls=metrics["calls"], input=sum(agent["input"] + agent["cacheRead"] + agent["cacheWrite"] for agent in usage),
                   cached=sum(agent["cacheRead"] for agent in usage), output=sum(agent["output"] for agent in usage),
                   agents=len(usage), modelConfigurationOK=metrics["models"] == ["gpt-6.2-sol"] and metrics["effort"] == "max",
                   status=metrics["status"])
        reader = next((msg["actor"] for msg in metrics["trace"] if msg["type"] == "child_admitted" and msg["name"] == "reader"), None)
        sender = next((msg["actor"] for msg in metrics["trace"] if msg["type"] == "child_admitted" and msg["name"] == "sender"), None)
        sent = next((msg["elapsedMs"] for msg in metrics["trace"] if msg["type"] == "team.send" and msg["actor"] == sender), None)
        settled = next((msg["elapsedMs"] for msg in metrics["trace"] if msg["type"] == "agent_settled" and msg["actor"] == reader), None)
        pull = next((msg["elapsedMs"] for msg in metrics["trace"] if sent is not None and msg["elapsedMs"] >= sent
                     and msg["type"] == "team.messages" and msg["actor"] == reader), None)
        row["mailbox"] = {"sentMs": sent, "firstPullAfterSendMs": pull, "readerSettledMs": settled,
                          "notices": [msg["kind"] for msg in metrics["trace"] if msg["type"] == "team_notice" and msg["actor"] == reader]}
    elif mode == "codex-vanilla" and report.get("threadId"):
        completed = subprocess.run([sys.executable, str(HERE / "team-cooperation-codex-usage.py"), str(path),
                                    "--sessions", str(path / "sessions")], capture_output=True, text=True, timeout=30)
        if completed.returncode:
            row["usageError"] = "Compteurs Codex indisponibles"
        else:
            rollouts = read(path / "sessions-metrics.json")
            counters, totals = rollouts["agents"], rollouts["totals"]
            clean = all(agent["contextAudit"] == {"originator": "codex_exec", "desktopBlocks": 0, "listedSkills": 0,
                                                  "deferredMcpNamespaces": 0, "mcpCalls": 0} for agent in counters)
            row.update(calls=sum(agent["modelResponses"] for agent in counters), input=totals["input_tokens"],
                       cached=totals["cached_input_tokens"], output=totals["output_tokens"], agents=len(counters),
                       contextIsolated=clean, usageComplete=rollouts["allThreadsHaveUsage"],
                       usageReconciled=all(agent["reconcilesThreadUsage"] for agent in counters),
                       modelConfigurationOK=all(agent["contexts"] == [{"model": "gpt-6.2-sol", "effort": "max"}] for agent in counters))
    if "input" in row:
        row["totalTokens"] = row["input"] + row["output"]
        row["tokensExcludingCacheReads"] = row["totalTokens"] - row["cached"]
    return row


def summarize(trials):
    modes = {}
    for mode in MODES:
        rows = [row for row in trials if row["mode"] == mode]
        measured = [row for row in rows if row.get("exitCode") == 0 and row.get("modelConfigurationOK")
                    and row.get("agents") == 3 and row.get("usageComplete", True) and row.get("contextIsolated", True)
                    and row.get("usageReconciled", True)]
        stats = {key: {"median": statistics.median(values), "min": min(values), "max": max(values)}
                 for key in ("wallMs", "totalTokens", "tokensExcludingCacheReads", "calls")
                 if (values := [row[key] for row in measured if key in row])}
        modes[mode] = {"attempts": len(rows), "measured": len(measured),
                       "usedMessage": sum(bool(row.get("usedMessage")) for row in rows),
                       "exactTotal": sum(bool(row.get("totalCorrect")) for row in rows),
                       "protocolOK": sum(bool(row.get("protocolOK")) for row in rows), "stats": stats}
    return modes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", required=True, type=Path)
    parser.add_argument("--auth-root", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    history, auth_root, out = (value.resolve() for value in (args.history, args.auth_root, args.out))
    bench = load("team-cooperation-bench")
    vanilla = load("team-cooperation-codex-vanilla")
    seed = 6149
    expected_hash = fixture_hash(history / "codex" / "fixture")
    oauth_sources = {name: digest(auth_root / "src" / name) for name in ("model-auth.ts", "models.ts")}
    auth_file = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "auth.json"
    out.mkdir(parents=True)
    plan = [{"pair": i, "order": list(MODES if i % 2 else MODES[::-1])} for i in range(1, 6)]
    dump(out / "plan.json", {"pairs": plan, "model": "gpt-6.2-sol", "effort": "max", "seed": seed,
                            "fixtureSha256": expected_hash, "authImplementationSha256": oauth_sources,
                            "archivedPromptSha256": {mode: digest(history / mode / "fixture" / "prompt.txt") for mode in ("octave-5", "codex")}})
    trials = []
    for pair in plan:
        for mode in pair["order"]:
            destination = out / f"pair-{pair['pair']:02}" / mode
            destination.parent.mkdir(exist_ok=True)
            print(f"Paire {pair['pair']}/5 · {mode}", flush=True)
            try:
                if mode == "octave-5":
                    if any(digest(auth_root / "src" / name) != checksum for name, checksum in oauth_sources.items()):
                        raise RuntimeError("Adaptateur OAuth modifié depuis le début de la campagne.")
                    report = bench.run(mode, destination, auth_root, seed)
                    if fixture_hash(destination / "fixture") != expected_hash or digest(destination / "fixture" / "prompt.txt") != digest(history / mode / "fixture" / "prompt.txt"):
                        raise RuntimeError("Fixture ou prompt Octave différent de l’archive.")
                else:
                    vanilla.replay(history / "codex", destination, auth_file)
                    report = read(destination / "report.json")
                row = measure(report, destination, mode)
            except Exception as error:
                row = {"mode": mode, "errorType": type(error).__name__, "status": "infrastructure_failed"}
                print(f"Échec du lanceur pour {mode}: {type(error).__name__}", flush=True)
            trials.append({"pair": pair["pair"], **row})
            dump(out / "summary.json", {"trials": trials, "summary": summarize(trials)})
    print(json.dumps(summarize(trials), indent=2), flush=True)


if __name__ == "__main__":
    main()
