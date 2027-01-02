<p align="center">
  <strong>English</strong> · <a href="README.fr.md" lang="fr">Français</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.webp">
    <img src="assets/readme/logo-light.webp" alt="Octave" width="180">
  </picture>
</p>

<p align="center">
  <strong>Orchestration as code. Written by your agent.</strong>
</p>

<p align="center">
  <a href="https://octave.iamdabi.com">Website</a> ·
  <a href="#features">Features</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/examples.md">Examples</a> ·
  <a href="#documentation">Documentation</a>
</p>

**Install from a checkout** · [Prerequisites and first launch](#quickstart)

- **Windows x64 (PowerShell)**: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1` (no WSL or microVM).
- **macOS and Linux**: `./scripts/install.sh` (add `--skip-gondolin` to skip the microVM).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/app-dark.webp">
    <img src="assets/readme/app-light.webp" alt="The Octave app. The agent tries two fixes for a login bug in two forks, merges the one that passes all 12 tests and has it reviewed." width="830">
  </picture>
</p>

Octave is a coding agent with a single tool: a live Python session. Instead of calling tools one by one, it writes a program that reads, edits, tests, delegates and decides, then runs it. Variables and functions stay in the session from one message to the next.

## Features

One bug runs through these examples: a shop’s login has been failing since 17:00. The screenshots show the real app on this scripted example, without a model behind it.

### Workflows written for your task

> Fix the login bug. Give Sol two tries, then switch to Astra. Stop when the review has nothing left.

The agent answers with a loop, and runs it:

```python
SOL, ASTRA = "openai/gpt-6.2-sol", "openai/gpt-6.3-astra"

@observe(name="Fix")
async def fix(notes, model):
    return await task.run(f"Fix login.js. {notes}", model=model)

@observe(name="Review")
async def review():
    return await task.run("Review the diff.")

@observe(kind="workflow", name="Fix login")
async def ship():
    notes = []
    for model in (SOL, SOL, ASTRA):
        await fix(notes, model)
        verdict = await review()
        notes = verdict.remaining
        if verdict.status == "done" and not notes:
            return "ready to merge"
    return "needs a human"

await ship()
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/workflow-dark.webp">
    <img src="assets/readme/workflow-light.webp" alt="This cell in the app. Two fixes by Sol are refused by the review, the third one, by Astra, is accepted. The Workflows panel lists the six steps and their durations." width="830">
  </picture>
</p>

`@observe` shows each step live in the app. Want another policy? Ask for it, and the agent rewrites the cell. Save the good ones as a module in Git, and import them next time.

### Forks that start with everything

```python
fixes = {"bigger": "Make the pool bigger.",
         "give_back": "Always give the connection back."}
forks = [await task.fork(fix, name=name, workspace="isolated")
         for name, fix in fixes.items()]
await task.wait(forks)
```

A fork starts with the conversation as the agent sees it, a copy of its Python variables and, here, its own copy of the project. It has nothing to find again. In the screenshot at the top, the obvious fix still fails 3 tests and the other one passes all 12. The agent reads both reports, then merges in its next cell:

```python
await task.merge(forks[1])
```

### Agents that work as a team

```python
await shared.lots.create("jobs", {
    "fix": {"title": "Give the connection back"},
    "review": {"title": "Look for missing tests"},
})
team = dict(team_brief="Fix login", access={"jobs": "write"})
dev = await task.spawn("Fix login.js.", name="dev", model=SOL, **team)
reviewer = await task.spawn("Review each change. Write to dev.",
                            name="reviewer", model=ASTRA, **team)
await task.wait([dev, reviewer])
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/agents-dark.webp">
    <img src="assets/readme/agents-light.webp" alt="The board of the team in the app: two jobs, reserved by dev and by reviewer, then their messages. Dev writes: Refused logins now give their connection back. Reviewer answers: No test covers a database error." width="830">
  </picture>
</p>

Workers see each other, pick jobs on a versioned board and write to each other while they run, without going through the main agent.

### Bots that stay

```python
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris", message="Check last night's logs.")
await memory.note("Login errors end up in server.log", about="shop/login")
await goals.propose("Keep login up", done_when="No error on /login for 7 days")
await sessions.start("Login is failing. Find out why.", folder="~/shop")
await outbox.send("Login is failing. Looking into it.")
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/bot-dark.webp">
    <img src="assets/readme/bot-light.webp" alt="Nova, a bot, tells what happened last night. Its memory is drawn as an octopus: 30 memories, one arm per subject, and a goal waiting for a decision." width="830">
  </picture>
</p>

A [bot](docs/bots.md) is a session that stays once the task is done. It wakes up on a schedule, a hook or your message, from the app, the terminal or Telegram. It sorts its memory every night, hands long work to other sessions and follows goals once you accept them.

### Pages drawn from live data

```python
def rows(counter):
    return [{"name": key, "requests": n} for key, n in sorted(counter.items())]

w = await ui.view([
    {"title": "{total} failed logins"},
    {"bars": "hours", "label": "name", "value": "requests", "emit": "hour"},
    {"treemap": "routes", "label": "name", "value": "requests", "color": "name",
     "title": "Requests by route"},
], {"total": f"{len(errors):,}",
    "hours": rows(count("hour", errors)),
    "routes": rows(count("route"))})

@w.on("hour")
async def zoom(e):
    inside = [line for line in logs if line.startswith(e["value"]["label"])]
    await w.update({"routes": rows(count("route", inside))})
```

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/ui-dark.webp">
    <img src="assets/readme/ui-light.webp" alt="A page drawn by the agent in the conversation: 33,377 failed logins, in bars by hour, then the requests by route." width="620">
  </picture>
</p>

The agent assembles cards, lists, bars, dots and treemaps from its Python variables, or writes its own HTML. `logs`, `errors` and `count()` come from an earlier cell. Here, clicking an hour counts its routes in Python, without calling the model. [How pages work](docs/interface-web.md)

### Decisions, permissions and memory, in code too

```python
gate = await decide(ticket, choices=["bug", "feature"])
if gate.confidence < .7:
    await task.run(f"Sort this: {ticket}")   # not sure? an agent looks into it
elif gate.choice == "bug":
    await ship()
```

[`decide`](docs/guide.md#décider-sans-agent) asks a decision model, JEV by default, and returns a choice with its confidence. No agent to start, no text to parse. Needs an API key.

```python
def read_only(action):
    return action.operation in {"read", "stat", "list"}

await task.run("Review the diff.", authorize=read_only)
```

One Python function answers each file access and each HTTP request of a worker. Needs the [micro-VM](docs/sandbox.md), still experimental.

```python
await compaction.compact("Keep the login bug and its fix.")
```

The agent can choose when to [summarize the conversation](docs/compaction.md) and what to keep. Its variables and functions stay in Python.

### And also

- **App and terminal.** Both open the same sessions. They keep running when you close the window, and [on a server](docs/serveur.md) too.
- **Resume.** `octave --resume` brings back the conversation, the saved variables and the pages.
- **Tools that pile up.** A function written in one cell is there for the next ones, and for the forks.
- **You keep the last word.** A message sent during the turn reaches the agent once the cells in progress are done.

More in the [examples](docs/examples.md): a software factory from ticket to merge request, a hundred tickets sorted in parallel, two fixes compared before touching your files.

## Quickstart

### Windows x64 (PowerShell)

Run this from your checkout. No Git yet? Save [install.ps1](scripts/install.ps1) on its own, review it, then use `.\install.ps1` instead in your download folder. The script uses WinGet for missing tools: Git with Bash, Node.js 24+ with npm, and uv.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

Open **Octave** from Start or reopen your terminal and run `octave doctor`, then `octave --gui`. Local subagents are enabled **without isolation**, with your Windows permissions. [Installer options and limitations](docs/installation.md#windows-natif).

### macOS and Linux

You need macOS or Linux with Git, Node.js 24 or later, npm, [uv](https://docs.astral.sh/uv/) and Bash. Except on Apple Silicon Macs, also install QEMU for the micro-VM, or run the installer with `--skip-gondolin`.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
scripts/install.sh
octave doctor
octave
```

### First session (all platforms)

On macOS or Linux, if the shell does not find `octave`, the installer has printed the line to add to your PATH. The first time, type `/login openai` to use your ChatGPT account and press **Ctrl+O** to open the link, or pick [another provider](#models). Then run `octave` from any project.

| Command | Effect |
| --- | --- |
| `octave` | Open the terminal on the folder’s latest open session, or a new one |
| `octave --gui` | Open the [desktop app](docs/app-bureau.md) |
| `octave --resume` | Resume the folder’s latest session |
| `octave bot create Nova` | Create a [bot](docs/bots.md#depuis-le-terminal) |
| `octave update` | Update Octave. Also in the app: **Settings → Updates** |
| `octave doctor` | Show what is ready and what is missing |

`octave --help` lists the rest. [Installation options](docs/installation.md)

## Models

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/providers-dark.webp">
    <img src="assets/readme/providers-light.webp" alt="The providers in the settings of the app: ChatGPT connected, then GitHub Copilot, Claude, OpenCode Go, OpenRouter, Gemini, Grok, Mistral and Ollama to add, and a button to show twelve more." width="620">
  </picture>
</p>

- **By subscription:** ChatGPT with `/login openai`, GitHub Copilot with `/login github-copilot` ([what to know first](docs/interface-web.md#premier-lancement-et-fournisseurs)).
- **By API key:** Claude, Gemini, Grok, Mistral, OpenRouter, OpenCode Go and [twelve more](docs/guide.md#modèles-et-accès), from DeepSeek and Groq to Hugging Face and Vercel AI Gateway, in **Settings → Providers**. Or copy [`.env.example`](.env.example) as `.env.local` in the Octave folder, add your key (OpenAI too) and set `PI_MODEL`. A Claude, Gemini or Grok subscription does not give access.
- **On your machine:** start [Ollama](https://ollama.com), then `/login ollama`. No key, no billing. The model must support tool calls.

Choose a model with `/model`. The default is `opencode-go/deepseek-v4.1-flash`. [Providers and credential precedence](docs/guide.md#modèles-et-accès)

## Under the hood

Octave runs on [Pi](https://github.com/earendil-works/pi)’s agent loop, with one CPython 3.14.2 process per agent, and builds on [PrimeIntellect’s Python runtime](python/rlm/PROVENANCE.md). The model sees the code it writes and its output. The rest of the data stays in Python.

Octave provides primitives, not policies: thresholds, routes and rules live in the code the agent writes. [How it works](docs/guide.md#sous-le-capot)

## Limits

> [!IMPORTANT]
> By default, Python and Bash run with your account’s permissions, and so do workers and bots. A fork’s own copy of the project does not change that. The main agent always runs locally, even when workers use the micro-VM. Use trusted projects and resume only your own saved sessions.

- Up to ten children run at once, eight per request, two levels deep. There is no overall cap on model calls: workers, summaries and every bot wake-up count toward your quota.
- A bot needs the computer on and the Octave service running.
- A fork does not get variables over 16 MiB, or those that cannot be copied, like an open connection. Its own copy of the project leaves out files Git ignores, such as `node_modules`.

## Documentation

**[Read the documentation online](https://octave.iamdabi.com/docs/)**, in English.

The pages below live in this repository. Except for the examples and Discover, they are in French.

[Guide](docs/guide.md) · [Examples](docs/examples.md) · [Installation](docs/installation.md) · [Bots](docs/bots.md) · [App](docs/app-bureau.md) · [Terminal](docs/tui.md) · [Server](docs/serveur.md) · [Sandbox](docs/sandbox.md) · [Discover](docs/discovery.md) · [Troubleshooting](docs/guide.md#dépannage) · [Development](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)
