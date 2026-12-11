#!/usr/bin/env python3
"""Replay only the archived Codex arm from an isolated CLI profile."""

import argparse
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time


FLAGS = ["--disable", "apps", "--disable", "plugins", "--disable", "remote_plugin",
         "--disable", "tool_suggest", "--disable", "skill_search",
         "--enable", "skip_host_skill_discovery", "--enable", "multi_agent_v2"]


def fixture_module():
    spec = importlib.util.spec_from_file_location("fixture", Path(__file__).with_name("team-cooperation-bench.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def inventory(binary, configs, env, workspace, *, check_mcp):
    child = await asyncio.create_subprocess_exec(
        binary, "app-server", *FLAGS, *configs, cwd=workspace, env=env,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, limit=32 * 1024 * 1024,
    )

    async def send(value):
        child.stdin.write((json.dumps({"jsonrpc": "2.0", **value}) + "\n").encode())
        await child.stdin.drain()

    async def rpc(identifier, method, params):
        await send({"id": identifier, "method": method, "params": params})
        async with asyncio.timeout(15):
            while line := await child.stdout.readline():
                packet = json.loads(line)
                if packet.get("id") != identifier:
                    continue
                if "result" not in packet:
                    raise RuntimeError(f"Prévol Codex : {method} a échoué.")
                return packet["result"]
        raise RuntimeError(f"Prévol Codex : réponse absente pour {method}.")

    try:
        await rpc(1, "initialize", {"clientInfo": {"name": "octave-vanilla-preflight", "version": "1.0"}})
        await send({"method": "initialized"})
        result = await rpc(2, "skills/list", {"cwds": [str(workspace)], "forceReload": True})
        if not result.get("data") or any(entry.get("errors") for entry in result["data"]):
            raise RuntimeError("Prévol Codex : inventaire des skills indisponible.")
        skills = [skill for entry in result["data"] for skill in entry["skills"] if skill["enabled"]]
        if not check_mcp:
            return skills, None
        mcp = await rpc(3, "mcpServerStatus/list", {"detail": "toolsAndAuthOnly"})
        if mcp.get("nextCursor"):
            raise RuntimeError("Prévol Codex : inventaire MCP non vide.")
        return skills, mcp["data"]
    finally:
        if child.returncode is None:
            child.terminate()
        await child.wait()


def isolated_environment(home, state):
    return {
        "HOME": str(home), "CODEX_HOME": str(state), "LANG": "en_US.UTF-8", "TERM": "dumb",
        "PATH": f"{Path(sys.executable).parent}:/usr/bin:/bin:/usr/sbin:/sbin",
        "USER": os.environ.get("USER", ""), "LOGNAME": os.environ.get("LOGNAME", ""),
    }


def replay(archive, out, original_auth):
    out.mkdir(parents=True)
    original = archive / "fixture"
    expected = json.loads((archive / "expected.json").read_text())
    qualification = {}
    with tempfile.TemporaryDirectory(prefix="octave-vanilla-") as directory:
        root = Path(directory).resolve()
        home, workspace = root / "home", root / "fixture"
        home.mkdir(mode=0o700)
        workspace.mkdir(mode=0o700)
        state = home / ".codex"
        state.mkdir(mode=0o700)
        # Share the already authorized login without placing a credential in the workspace or output.
        (state / "auth.json").symlink_to(original_auth.resolve(strict=True))
        env = isolated_environment(home, state)
        binary = str(Path(shutil.which("codex")).resolve())
        for name in ("workload.py", "prompt.txt", "ledger.csv", *(f"reader-{i}.csv" for i in range(1, 8))):
            shutil.copyfile(original / name, workspace / name)
        (out / "expected.json").write_text(json.dumps(expected, indent=2))
        login = subprocess.run([binary, "login", "status"], cwd=workspace, env=env, text=True, capture_output=True, timeout=10)
        if login.returncode or "ChatGPT" not in login.stdout + login.stderr:
            raise RuntimeError("Connexion ChatGPT indisponible dans le profil temporaire.")
        initial, _ = asyncio.run(inventory(binary, [], env, workspace, check_mcp=False))
        disabled = [f"{{path={json.dumps(skill['path'])}, enabled=false}}" for skill in initial]
        configs = ["-c", f"skills.config=[{','.join(disabled)}]"]
        enabled, servers = asyncio.run(inventory(binary, configs, env, workspace, check_mcp=True))
        qualification = {
            "enabledSkills": len(enabled), "mcpServers": len(servers),
            "disabledBundledSkills": [skill["name"] for skill in initial],
            "isolatedEnvironmentKeys": sorted(env), "nativeCollaboration": "multi_agent_v2",
            "promptSha256": hashlib.sha256((workspace / "prompt.txt").read_bytes()).hexdigest(),
        }
        (out / "preflight.json").write_text(json.dumps(qualification, indent=2))
        if enabled or servers:
            raise RuntimeError(f"Prévol Codex non vierge : {len(enabled)} skills, {len(servers)} MCP.")
        cmd = [binary, "-c", 'approval_policy="never"', "exec", *FLAGS, *configs,
               "--ignore-user-config", "--skip-git-repo-check", "--sandbox", "workspace-write",
               "--json", "--color", "never", "-m", "gpt-6.2-sol", "-c", 'model_reasoning_effort="max"',
               "-C", str(workspace), "-"]
        print("Prévol vérifié : aucun skill actif, aucun serveur MCP. Début de l’essai Codex.", flush=True)
        started = time.monotonic()
        with (out / "stdout.log").open("w") as stdout, (out / "stderr.log").open("w") as stderr:
            with subprocess.Popen(cmd, cwd=workspace, env=env, stdin=subprocess.PIPE, stdout=stdout, stderr=stderr,
                                  text=True, start_new_session=True) as process:
                try:
                    process.communicate((workspace / "prompt.txt").read_text(), timeout=255)
                    exit_code = process.returncode
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGTERM)
                    try:
                        process.communicate(timeout=5)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.communicate()
                    exit_code = 124
        wall_ms = round((time.monotonic() - started) * 1000)
        events = []
        for line in (out / "stdout.log").read_text().splitlines():
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        result = {"mode": "codex-vanilla", "workspace": str(workspace), "wallMs": wall_ms, "exitCode": exit_code,
                  "score": fixture_module().grade(workspace, expected),
                  "threadId": next((e.get("thread_id") for e in events if e.get("type") == "thread.started"), None),
                  "cliUsage": next((e.get("usage") for e in reversed(events) if e.get("type") == "turn.completed"), None)}
        (out / "report.json").write_text(json.dumps(result, indent=2))
        (out / "fixture").mkdir()
        for name in ("audit-result.json", "check-events.jsonl", "prompt.txt"):
            if (workspace / name).is_file():
                shutil.copyfile(workspace / name, out / "fixture" / name)
        if (state / "sessions").is_dir():
            shutil.copytree(state / "sessions", out / "sessions")
        print(json.dumps({key: result[key] for key in ["mode", "wallMs", "exitCode", "score"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path, help="Dossier Codex du premier essai.")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    auth_file = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")) / "auth.json"
    replay(args.archive.resolve(), args.out.resolve(), auth_file)
