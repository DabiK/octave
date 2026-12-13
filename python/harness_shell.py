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


async def bash(command: str, *, timeout: float | None = 600) -> BashResult:
    """Await one command in the kernel's current cwd and environment.

    r = await bash('git status --short')
    r.exit_code, r.output, r.duration  # seconds; nonzero is data, not an exception

    stdout/stderr are merged. Vendor capture retains the first 512 KiB and last
    1536 KiB, with a dropped-byte marker in between. The foreground completion
    fence excludes late background/trap output. timeout defaults to 600 seconds;
    pass another positive duration to override it, or None to disable it.
    Expiration raises TimeoutError after process-group cleanup (which may take
    longer than the requested deadline). There is no 1-second yield,
    completion notification, cwd/env keyword, or persistent mode.
    Cancellation of this one-shot await kills the vendor-owned process group.
    A shell `cd` applies only to that command; os.chdir changes the kernel cwd.
    """
    if timeout is not None and (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                                or not math.isfinite(timeout) or timeout <= 0):
        raise ValueError('timeout: finite positive seconds required, or None')
    if timeout is None:
        result = await _bash(command)
    else:
        try:
            result = await asyncio.wait_for(_bash(command), timeout=timeout)
        except asyncio.TimeoutError as error:
            raise TimeoutError(f'Commande interrompue après {timeout:g} s ; réduire le périmètre avant de relancer.') from error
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
    """Describe known paths/tools only, never dump environment variables.

    `kernel.python` is the harness interpreter. Executables in `commands` are
    resolved on PATH; they may belong to a different project environment. Select
    the target project's interpreter explicitly when running its checks.
    Network mode is a launcher declaration, never an attestation of access.
    """
    shell = os.environ.get("PRIME_AGENT_BASH_SHELL")
    if not shell and os.name == "posix":
        shell = shutil.which("bash") or "/bin/sh"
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
        "commands": {name: shutil.which(name) for name in
                     ("python", "python3", "node", "npm", "git", "rg", "bash", "uv", "playwright-cli")},
        "network": {"configured": os.environ.get("HARNESS_NETWORK_MODE", "unknown"),
                    "verified": False},
    }
