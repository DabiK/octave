"""Codex, OpenCode and Octave for the short bench: Harbor's own adapters, with prebuilt binaries mounted read-only.

The container has no Internet access: nothing is installed at setup. `install` only puts a launcher on the PATH.
Each launcher carries its own Node.js so the task's toolchain stays untouched.
"""

import os
import shlex

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.installed.codex import Codex
from harbor.agents.installed.opencode_v2 import OpenCodeV2

EFFORT = "medium"
CONTEXT_WINDOW = 272_000


def relay_url() -> str:
    """Set by run.ts for each trial. It names the trial and holds no secret."""
    return os.environ["BENCH_RELAY_URL"]


async def add_launcher(agent, environment, name: str, command: str) -> None:
    script = f'#!/bin/sh\nexec {command} "$@"\n'
    await agent.exec_as_root(
        environment,
        command=f"printf %s {shlex.quote(script)} > /usr/local/bin/{name} && chmod 755 /usr/local/bin/{name}",
    )


class BenchCodex(Codex):
    def __init__(self, *args, model_name: str, **kwargs):
        # A named provider keeps Codex on HTTP streaming and on local compaction, which the relay can carry.
        provider = {
            "name": "bench",
            "base_url": relay_url(),
            "env_key": "OPENAI_API_KEY",
            "wire_api": "responses",
        }
        config = {
            "model_provider": "bench",
            "model_context_window": CONTEXT_WINDOW,
            "model_providers": {"bench": provider},
        }
        super().__init__(
            *args,
            model_name=model_name,
            config=config,
            reasoning_effort=EFFORT,
            web_search="disabled",
            **kwargs,
        )

    async def install(self, environment) -> None:
        await add_launcher(
            self,
            environment,
            "codex",
            "/opt/codex/node/bin/node /opt/codex/node_modules/@openai/codex/bin/codex.js",
        )


class BenchOpenCode(OpenCodeV2):
    def __init__(self, *args, model_name: str, **kwargs):
        model = model_name.split("/", 1)[1]
        settings = {"baseURL": relay_url()}
        limits = {"context": CONTEXT_WINDOW, "output": 128_000}
        config = {
            # Titles default to a small OpenAI model, which this bench does not offer.
            "small_model": model_name,
            "providers": {
                "openai": {
                    "settings": settings,
                    "models": {model: {"settings": settings, "limit": limits}},
                }
            }
        }
        super().__init__(
            *args,
            model_name=model_name,
            opencode_config=config,
            reasoning_effort=EFFORT,
            disable_web_search=True,
            **kwargs,
        )

    async def install(self, environment) -> None:
        await add_launcher(self, environment, "opencode2", "/opt/opencode/node_modules/.bin/opencode2")


class BenchOctave(BaseInstalledAgent):
    @staticmethod
    def name() -> str:
        return "octave"

    def get_version_command(self) -> str:
        return "cat /opt/octave/COMMIT"

    async def install(self, environment) -> None:
        pass

    @with_prompt_template
    async def run(self, instruction, environment, context) -> None:
        path = "/tmp/octave-instruction.md"
        await self._upload_config_text(environment, content=instruction, remote_path=path, filename="instruction.md")
        logs = shlex.quote(self.environment_logs_dir.as_posix())
        await self.exec_as_agent(
            environment,
            command=(
                'set -o pipefail; mkdir -p "$HOME/.octave" && '
                """printf '{"enabled":false}' > "$HOME/.octave/routing.json" && """
                f"mkdir -m 700 -p {logs}/octave && "
                "/opt/octave/node/bin/node --disable-warning=ExperimentalWarning "
                f"/opt/octave/tools/bench-rapide/octave-headless.ts {shlex.quote(self.model_name)} {EFFORT} {path} "
                f"2>&1 | tee {logs}/octave.txt"
            ),
            env={
                "BENCH_RELAY_URL": relay_url(),
                "HARNESS_SESSION_LOG_DIR": f"{self.environment_logs_dir.as_posix()}/octave",
                "HARNESS_AUTH_DIR": "/tmp/octave-auth",
            },
        )
