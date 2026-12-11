#!/usr/bin/env python3
"""Sum final, per-thread cumulative Codex usage for one benchmark run."""

import argparse
from datetime import datetime, timedelta
import json
import os
from pathlib import Path

USAGE_KEYS = ("input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens")


def json_lines(path):
    with path.open() as stream:
        for line in stream:
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def roots_for_date(root, day):
    for offset in (-1, 0, 1):
        date = day + timedelta(days=offset)
        yield root / f"{date.year:04d}" / f"{date.month:02d}" / f"{date.day:02d}"


def sum_usage(entries):
    entries = list(entries)
    return {key: sum(entry.get(key, 0) for entry in entries) for key in USAGE_KEYS}


def run_stats(path, thread, receipt):
    event_usage = None
    thread_usage = None
    responses = {}
    contexts = set()
    token_events = 0
    mentions = []
    for event in json_lines(path):
        payload = event.get("payload", {})
        if event.get("type") == "turn_context":
            contexts.add((payload.get("model", ""), payload.get("effort", "")))
        if event.get("type") == "event_msg" and payload.get("type") == "token_count" and payload.get("info"):
            event_usage = payload["info"].get("total_token_usage")
            token_events += 1
        if event.get("type") == "token_usage_record" and payload.get("thread_id") == thread and payload.get("response_id"):
            responses[payload["response_id"]] = payload["usage"]
            thread_usage = payload.get("thread_token_usage")
        if receipt and event.get("type") == "response_item" and receipt in json.dumps(payload):
            mentions.append({"timestamp": event.get("timestamp"), "kind": payload.get("type"), "role": payload.get("role"),
                             "name": payload.get("name")})
    usage = sum_usage(responses.values()) if responses else event_usage
    return {"usage": usage, "modelResponses": len(responses), "tokenCountEvents": token_events,
            "reconcilesThreadUsage": usage == thread_usage if thread_usage is not None else None,
            "reconcilesEventUsage": usage == event_usage if event_usage is not None else None,
            "contexts": [{"model": model, "effort": effort} for model, effort in sorted(contexts)],
            "matchesSyntheticReceipt": mentions}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path, help="Dossier codex du benchmark, contenant report.json.")
    parser.add_argument("--sessions", type=Path, default=Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "sessions")
    args = parser.parse_args()
    report_file = args.run / "report.json"
    report = json.loads(report_file.read_text())
    receipt = json.loads((args.run / "expected.json").read_text())["receipt"]
    root_id = report["threadId"]
    if not root_id:
        raise SystemExit("Pas d’identifiant de session Codex dans la sortie du benchmark.")
    fixture = str((args.run / "fixture").resolve())
    day = datetime.fromtimestamp(report_file.stat().st_mtime).date()
    candidates = {}
    for directory in roots_for_date(args.sessions, day):
        for path in directory.glob("rollout-*.jsonl"):
            meta = next(json_lines(path), {}).get("payload", {})
            if not meta.get("id") or meta.get("cwd") != fixture:
                continue
            source = meta.get("source")
            spawn = source.get("subagent", {}).get("thread_spawn", {}) if isinstance(source, dict) else {}
            candidates[meta["id"]] = (path, meta.get("parent_thread_id") or spawn.get("parent_thread_id"), spawn.get("agent_path"))
    if root_id not in candidates:
        raise SystemExit("Rollout principal introuvable pour ce répertoire de benchmark.")
    selected = {root_id}
    while True:
        added = {thread for thread, (_, parent, _) in candidates.items() if parent in selected} - selected
        if not added:
            break
        selected.update(added)
    counters = []
    for thread in sorted(selected, key=lambda member: (member != root_id, member)):
        path, parent, role = candidates[thread]
        counters.append({"threadId": thread, "parentThreadId": parent, "role": role or "/root", **run_stats(path, thread, receipt)})
    totals = sum_usage(row["usage"] for row in counters if row["usage"] is not None)
    root_usage = counters[0]["usage"]
    result = {"agents": counters, "totals": totals, "allThreadsHaveUsage": all(row["usage"] is not None for row in counters),
              "cliReportedSameAsRoot": all(report["cliUsage"].get(key, 0) == root_usage.get(key, 0)
                                           for key in USAGE_KEYS if key != "total_tokens") if report.get("cliUsage") and root_usage else None}
    (args.run / "sessions-metrics.json").write_text(json.dumps(result, indent=2))
    print(json.dumps({"agents": len(counters), **{key: result[key] for key in ("totals", "allThreadsHaveUsage", "cliReportedSameAsRoot")}}))


if __name__ == "__main__":
    main()
