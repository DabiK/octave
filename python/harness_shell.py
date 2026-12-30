"""Foreground commands and a small, on-demand description of the live kernel.

No package installation, network probe, background scheduling or persistent
shell recovery. Process creation, bounded capture and cancellation stay vendor
owned. The timeout cancels that same vendor-owned foreground await.
"""
import asyncio
import math
import os
import platform
import shutil
import sys
import tempfile
import uuid

from rlm import BashResult, bash as _bash, emit as _emit


if os.name == "nt" and os.environ.get("OCTAVE_PLAYWRIGHT_NODE"):
    import harness_browser
    harness_browser.start()


async def bash(command: str, *, timeout: float | None = 600) -> BashResult:
    """Wait for a command in this kernel’s current directory and environment.

    r = await bash('git status --short', timeout=30)
    r.exit_code, r.output, r.duration  # seconds. Nonzero exits return results without raising exceptions.

    stdout and stderr are merged. The capture retains the first 512 KiB and the last 1,536 KiB,
    with a marker for omitted bytes. Late output from background processes is excluded.
    timeout defaults to 600 seconds. Set a positive duration to override it or None to disable it.
    On timeout, TimeoutError is raised after stopping the process group, which may take longer than the timeout.
    Cancelling the wait also stops the group. There are no cwd or env arguments or persistent shell sessions.
    A shell cd applies only to this command. os.chdir changes the kernel’s directory.
    Use process.start for long-running commands that should return control immediately.
    """
    if timeout is not None and (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                                or not math.isfinite(timeout) or timeout <= 0):
        raise ValueError('timeout must be a positive number of seconds or None.')
    if timeout is None:
        result = await _bash(command)
    else:
        try:
            result = await asyncio.wait_for(_bash(command), timeout=timeout)
        except asyncio.TimeoutError as error:
            raise TimeoutError(f'Command stopped after {timeout:g} s. Narrow the scope before retrying.') from error
    # Display stays outside tool/model text. Archive the vendor-retained string
    # even for assignment-form calls; the trace redacts before paging large data.
    _emit({"application/vnd.harness.command-result+json": {
        "command_id": uuid.uuid4().hex,
        "command": str.__getitem__(command, slice(0, 1000)),
        "command_truncated": str.__len__(command) > 1000,
        "exit_code": result.exit_code, "duration": result.duration,
        "output": result.output, "output_chars": len(result.output), "channels": "merged",
        "output_chars_unit": "Python Unicode code points before redaction",
        "capture_policy": "vendor: first 512 KiB + last 1536 KiB; dropped bytes marked inline",
        "upstream_omitted": "unknown",
    }})
    return result


def environment() -> dict:
    """Describe known paths and tools without displaying environment variables.

    kernel.python is the harness interpreter. Executables in commands are resolved on PATH and
    may belong to a different environment. Select the project interpreter explicitly when running
    its checks. The network mode reports the launcher’s configuration and does not guarantee access.
    """
    shell = os.environ.get("PRIME_AGENT_BASH_SHELL")
    if not shell and os.name == "posix":
        shell = shutil.which("bash") or "/bin/sh"
    commands = {name: shutil.which(name) for name in
                ("python", "python3", "node", "npm", "git", "rg", "bash", "uv", "playwright-cli")}
    if os.name == "nt":
        # shutil.which uses PATHEXT; Git Bash can also run extensionless scripts.
        commands["bash"] = shell
        wrapper = os.path.join(os.path.dirname(__file__), "..", "scripts", "bin", "playwright-cli")
        if os.path.isfile(wrapper):
            commands["playwright-cli"] = os.path.abspath(wrapper)
    return {
        "kernel": {"python": sys.executable, "version": platform.python_version(),
                   "prefix": sys.prefix, "base_prefix": sys.base_prefix},
        "cwd": os.getcwd(), "home": os.path.expanduser("~"),
        "paths": {"temp": tempfile.gettempdir(),
                  "cache": os.environ.get("XDG_CACHE_HOME"),
                  "config": os.environ.get("XDG_CONFIG_HOME"),
                  "data": os.environ.get("XDG_DATA_HOME"),
                  "state": os.environ.get("XDG_STATE_HOME")},
        "shell": {"executable": shell, "completion_notifications": False},
        "commands": commands,
        "network": {"configured": os.environ.get("HARNESS_NETWORK_MODE", "unknown"),
                    "verified": False},
    }
