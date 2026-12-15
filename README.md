<p align="center">
  <strong>English</strong> · <a href="README.fr.md" lang="fr">Français</a>
</p>

<p align="center">
  <img src="assets/octave-logo.png" alt="Octave — agents and orchestration" width="300">
</p>

<h1 align="center">Octave</h1>

<p align="center">
  <strong>One Pi agent. A persistent Python session. Delegated tasks.</strong>
</p>

<p align="center">
  <code>Node.js ≥ 24</code> · <code>Pi 1.10.0</code> · <code>CPython 3.14.2</code>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#models-and-access">Models and access</a> ·
  <a href="#in-the-terminal">In the terminal</a> ·
  <a href="#under-the-hood">Under the hood</a> ·
  <a href="#limits">Limits</a>
</p>

---

## One tool. The agent writes what happens next.

**Octave is a single-tool agent harness.** Its one tool, `python_repl`, gives the agent a persistent Python environment. It can write a function, run it, and use the result to decide which agents to start next.

**Harness as code.** Give [Octave](#quickstart) a goal in plain English. It writes the workflow in Python. Each example pairs a prompt you can try with the code the agent can run.

### Investigate only when tests fail

> Run the tests. If they fail, check the last commit and the documented behavior in parallel. Leave the files untouched.

```python
async def diagnose():
    run = await bash("npm test")
    if run.exit_code == 0:
        return []
    log = run.output[-2000:]
    code = await task.spawn(
        f"Review the last commit.\n{log}",
        constraints="Read only",
    )
    spec = await task.spawn(
        f"Check the docs.\n{log}",
        constraints="Read only",
    )
    return await task.wait([code, spec])

reports = await diagnose()
print(reports)
```

**When tests pass, no workers start.** On failure, both workers get the same short log excerpt. After a fix, the agent can call `await diagnose()` again and compare the new findings with `reports`.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-workflow-mobile.svg">
  <img src="assets/en/octave-workflow.svg" alt="The agent runs tests in python_repl. If they fail, it asks two workers to review the code and the tests in parallel, then collects their reports.">
</picture>

### Three buyers. One ticket. Can it sell twice?

> Compare a last-minute availability check with an atomic reservation. Try every possible ordering of the checkout steps.

The [simulator](tests/examples/last-seat.py) builds **756,756 schedules** from three buyers taking five steps each. The parent runs the original checkout once per schedule. Both forks inherit the same `orders` dataset and `evaluate()` function.

```python
async with shared("recheck", "atomic") as results:
    results.recheck = {}
    results.atomic = {}

branches = [
    await task.fork(
        f"Save evaluate('{policy}') in shared('{policy}').",
        access={policy: "write"},
    )
    for policy in ("recheck", "atomic")
]
reports = await task.wait(branches)
async with shared("recheck", "atomic") as results:
    print(results.recheck, results.atomic)
```

Each fork writes to its own space. Here’s the atomic reservation branch.

```python
counts = evaluate("atomic")
async with shared("atomic") as results:
    results.atomic = counts
```

**2,270,268 simulations in four REPL calls.** Python runs every loop locally. The parent compares the counts in `shared` while the 11.35 MB dataset stays out of the model’s context.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-context-mobile.svg">
  <img src="assets/en/octave-context.svg" alt="Of 756,756 simulated schedules, the original checkout oversells in 748,440. A last-minute recheck still oversells in 461,160. An atomic reservation oversells in none.">
</picture>

A buyer can still take the seat between the final check and the reservation. Combining both steps into one atomic operation issues exactly one ticket in every simulated schedule.

**Run the [offline demo](tests/examples/last-seat.test.ts)** after [installing the dependencies](#quickstart). It scripts the four tool calls and runs real Python processes. No API key is required. The counts apply to this simulation. Production failure rates and API costs depend on the workload.

```sh
node --test tests/examples/last-seat.test.ts
```

### Keep working while you wait for an answer

> Start the tests and ask me who the release notes are for. If the suite passes, draft the notes for that audience.

```python
tests = await process.start("npm test")
question = await user.ask("Audience?", options=["Users", "Developers"])
audience = await question.wait()
result = await tests.wait()
if result.exit_code == 0:
    draft = await task.run(
        f"Write release notes for {audience} from the last commit."
    )
    print(draft.artifact or draft.answer_text or draft.error)
else:
    print(result.output[-1000:])
```

**The tests run while you decide.** In an interactive session, the agent can use your answer in the same turn. A failed run returns the error excerpt and skips the draft.

### Compare two fixes before touching the working tree

> Try a cache and a single-pass rewrite of the same parser. Show me both patches before applying either.

```python
cache = await task.fork("Cache repeated parses.", workspace="isolated")
single = await task.fork("Parse in one pass.", workspace="isolated")
reports = await task.wait([cache, single])

for branch, report in zip([cache, single], reports):
    print(report.status, report.checks)
    print(await task.diff(branch))
```

**Each fork edits its own copy of the Git project.** The agent can inspect the complete diffs and, within the same turn, apply the chosen patch with `await task.merge(single)` and discard the other with `await task.discard(cache)`. Octave refuses to merge if an affected file has changed in the parent.

## Quickstart

On macOS or Linux, install Node.js 24 or later, npm, [uv](https://docs.astral.sh/uv/), and Bash.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
npm ci
npm run setup:python
npm run chatgpt
```

The first time you sign in, type `/login openai` in the terminal and press **Ctrl+O** to open the link. To use Octave in another repository, [start it from that project](docs/guide.md#travailler-sur-un-autre-projet).

### Try it in two messages

> **1** · Without changing any files, rank the TypeScript files tracked by Git from largest to smallest. Save the list in a Python variable called `files` and show me the top three.

```python
from pathlib import Path
from subprocess import check_output

paths = check_output(["git", "ls-files", "-z", "*.ts"]).decode().split("\0")
files = sorted(
    ((Path(p).stat().st_size, p) for p in paths if p and Path(p).is_file()),
    reverse=True,
)
print(files[:3])
```

Once the agent replies, type `/vars files` to inspect the list. Then ask it to reuse the data.

> **2** · Using `files`, what percentage of the total size do those three files account for? Show me the calculation without scanning the repository again.

```python
top = sum(size for size, _ in files[:3])
total = sum(size for size, _ in files)
print(f"{top} / {total} = {top / total:.1%}" if total else "No data")
```

**The second message needs no file access.** The list stays in the REPL, so the agent can answer follow-up questions from the same snapshot.

## Under the hood

Octave uses Pi’s agent loop. Each agent runs its own Python process and can combine these capabilities.

| Task | What the agent can do |
| :--- | :--- |
| **Explore a project** | Read project instructions and skills, browse files, filter logs, and run Bash commands in the background. |
| **Split an investigation** | Assign the tests to one worker and the code review to another. Each reports its findings, checks, and open questions. |
| **Compare fixes** | Start two isolated forks from the same state, inspect their diffs, and apply the chosen patch to the working directory. |
| **Coordinate a team** | Share a versioned task board, claim a task, and notify another agent when information changes. |
| **Check a user interface** | Search and read public pages, drive Chromium with [Playwright](docs/guide.md#vérifier-une-interface-web), and inspect screenshots with a compatible model. |
| **Resume a session** | Restore the conversation, cells, and saved Python variables with `npm run chatgpt -- --resume`. |

### Build context once. Explore multiple leads.

| Goal | The agent starts | What the new agent gets |
| :--- | :--- | :--- |
| Get an independent perspective | A **worker** with `task.spawn` | Its assignment, the original request, and a fresh Python session. |
| Follow a lead | A **fork** with `task.fork` | The parent’s active conversation and a copy of the Python variables and functions Octave can transfer. |

Assigning a value to a variable keeps it in Python. The agent chooses what to print. Cell code, output, and errors can appear in the model’s context. Each fork has its own copy of the working state. The parent controls which [shared spaces](.agents/skills/shared-repl/SKILL.md) each agent can read, append to, or edit.

**What about context costs?** By default, forks inherit the parent’s conversation and session ID. When requests start with the same sequence of tokens, the provider may reuse that prefix from its cache at a lower rate. Savings depend on the provider and how much of the prefix it actually serves from cache. The [session summary](docs/tui.md#lire-le-bilan-des-tokens) breaks out cached input tokens.

[Python primitives, delegation, and shared spaces](docs/guide.md#sous-le-capot)

## In the terminal

| Action | Command |
| :--- | :--- |
| Follow an agent and browse its cells | `/agents` · `/cells` |
| Inspect a variable while Python is idle | `/vars name` |
| Answer a question or steer the current task | `/answer q1 text` · `/steer instruction` |
| Check how much context is available | `/compact status` |
| Open help or interrupt the current turn | **F1** · **Ctrl+C** |

Start the [detached engine](docs/guide.md#moteur-détaché) with `npm run serve` and leave that terminal open. Run `node src/cli.ts --attach` in a second terminal. You can close the client and reconnect without interrupting the work.

`npm run gui` starts the engine and opens a local web interface on the same session: thread, agents, cells and questions. [Web interface](docs/interface-web.md).

![Web interface: a past session with its table, delegation and handoff, and the sessions sidebar with each session's agents](assets/interface-web/fil.png)

![The same session in light theme](assets/interface-web/clair.png)

## Models and access

- **With ChatGPT**, `npm run chatgpt` uses the sign-in saved by Octave and ignores API keys. Choose a model with `/model` and adjust reasoning effort with `/effort`.
- **With an API key**, copy [`.env.example`](.env.example) to `.env.local`, add your key, and select a model with `PI_MODEL`. Run `npm run chat`. The default model is `opencode-go/deepseek-v4.1-flash`.

[Configure providers and credential precedence](docs/guide.md#modèles-et-accès)

## Limits

> [!IMPORTANT]
> Python and Bash run with your account’s permissions. A fork’s working copy does not restrict those permissions. Use trusted projects and resume only your own saved sessions.

By default, the entire agent tree can run up to four children at once, start eight per request, and delegate two levels deep. The CLI sets no overall cap on model calls. Workers and context summaries also count toward your quota.

---

Further documentation is in French.

[Full guide](docs/guide.md) · [Terminal interface](docs/tui.md) · [Troubleshooting](docs/guide.md#dépannage) · [Development](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)

Octave builds on Pi and [PrimeIntellect’s Python runtime](vendor/prime-agent-runtime/PROVENANCE.md).
