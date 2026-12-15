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
    """Attendre une commande dans le dossier et l'environnement courants de ce Python.

    r = await bash('git status --short', timeout=30)
    r.exit_code, r.output, r.duration  # secondes ; un code non nul est un résultat, pas une exception

    stdout et stderr sont fusionnés. La capture garde les 512 premiers Kio et les 1 536 derniers,
    avec un marqueur des octets écartés entre les deux. Les sorties tardives d'arrière-plan sont exclues.
    timeout vaut 600 secondes par défaut ; une autre durée positive le remplace, None le désactive.
    À expiration, TimeoutError est levée après l'arrêt du groupe de processus, qui peut dépasser le délai.
    Annuler cette attente arrête aussi le groupe. Pas de mot-clé cwd ou env, ni de mode persistant :
    un cd du shell ne vaut que pour la commande, os.chdir change le dossier de ce Python.
    Pour une commande longue qui rend la main, utilise process.start.
    """
    if timeout is not None and (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
                                or not math.isfinite(timeout) or timeout <= 0):
        raise ValueError('timeout : durée positive en secondes ou None requis.')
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
    """Décrire les chemins et outils connus, sans jamais afficher les variables d'environnement.

    kernel.python est l'interpréteur du harness. Les exécutables de commands sont résolus sur le PATH
    et peuvent appartenir à un autre environnement : choisis explicitement l'interpréteur du projet
    pour lancer ses contrôles. Le mode réseau est une déclaration du lanceur, pas une garantie d'accès.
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
