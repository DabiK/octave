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

**Octave is a single-tool agent harness.** Its one tool, `python_repl`, gives the agent a persistent Python environment it can program as it works. The agent writes functions, chains actions together, and uses the results to decide when to bring in other agents.

**Harness as code.** The output of one action becomes the input to the next. The agent can turn an entire investigation into a Python function and run it again when the data changes.

### Three buyers. One ticket. Can it sell twice?

> **“Is one last availability check enough to prevent double booking?”**

Octave builds all **756,756 ways** three buyers can interleave five checkout steps. The parent tests the original code. Two forks inherit the simulator and its 11.35 MB of data, then each tries a different fix.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-context-mobile.svg">
  <img src="assets/en/octave-context.svg" alt="Of 756,756 simulated schedules, the original checkout oversells in 748,440. A last-minute recheck still oversells in 461,160. An atomic reservation oversells in none.">
</picture>

**2,270,268 simulations in four REPL calls.** The loops run entirely in Python, with zero model calls inside them. Both forks publish their counts through `shared`. The 11.35 MB dataset stays out of the model’s context.

A last-minute check still leaves time for another buyer to take the seat. Checking and reserving in one indivisible step issues exactly one ticket in every simulated schedule.

<details>
<summary><strong>Run the demo offline · No API key required</strong></summary>

After [installing the dependencies](#quickstart), run this from the repository root.

```sh
node --test tests/examples/last-seat.test.ts
```

The [demo](tests/examples/last-seat.test.ts) scripts the model’s four tool calls and runs real Octave sessions and Python processes. The first cell builds the [simulator](tests/examples/last-seat.py) and measures the baseline. The second launches both forks and collects their results. Each fork uses one cell to evaluate its fix.

Each buyer checks availability, authorizes payment, validates the request, reserves the seat, then issues a ticket if successful. The simulator preserves that order for each buyer and tries every way of interleaving their steps. The counts measure this model of checkout concurrency. They don’t predict production failure rates or API costs.

</details>

### Build context once. Explore multiple leads.

| Goal | The agent starts | What the new agent gets |
| :--- | :--- | :--- |
| Get an independent perspective | A **worker** with `task.spawn` | Its assignment, the original request, and a fresh Python session. |
| Follow a lead | A **fork** with `task.fork` | The parent’s active conversation and a copy of the Python variables and functions Octave can transfer. |

Assigning a value to a variable keeps it in Python. The agent chooses what to print. Cell code, output, and errors can appear in the model’s context. Each fork has its own copy of the working state. The parent controls which [shared spaces](.agents/skills/shared-repl/SKILL.md) each agent can read, append to, or edit.

**What about context costs?** By default, forks inherit the parent’s conversation and session ID. When requests start with the same sequence of tokens, the provider may reuse that prefix from its cache at a lower rate. Savings depend on the provider and how much of the prefix it actually serves from cache. The [session summary](docs/tui.md#lire-le-bilan-des-tokens) breaks out cached input tokens.

<details>
<summary><strong>See the code · Start two workers only if the tests fail</strong></summary>

> **“Why have the tests been failing since the last commit?”**

The agent runs the tests. If they fail, its code sends a log excerpt to two workers in parallel. One reviews the latest commit. The other checks the test expectations against the documentation. It all happens in one Python cell.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-workflow-mobile.svg">
  <img src="assets/en/octave-workflow.svg" alt="The agent runs tests in python_repl. If they fail, it asks two workers to review the code and the tests in parallel, then collects their reports.">
</picture>

Here’s a function the agent could write for a Node.js project.

```python
async def diagnose(command):
    tests = await bash(command)
    if tests.exit_code == 0:
        return []

    excerpt = tests.output[-2000:]
    leads = [
        "Look for changes in the latest commit that could explain this failure.",
        "Check whether the tests match the documented contract.",
    ]
    workers = [
        await task.spawn(f"{lead}\n{excerpt}", constraints="Read only")
        for lead in leads
    ]
    return await task.wait(workers)

reports = await diagnose("npm test")
print(reports)
```

The function and reports stay in the REPL. After a fix, the agent can run `updated = await diagnose("npm test")` and compare the results.

</details>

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

Once the agent replies, type `/vars files` to inspect the list. Then ask it to reuse the data.

> **2** · Using `files`, what percentage of the total size do those three files account for? Show me the calculation without scanning the repository again.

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

<details>
<summary><strong>Example · Try a change in a copy of the project</strong></summary>

A fork inherits the conversation and a copy of the Python state that Octave can transfer. With `workspace="isolated"`, it also gets a temporary copy of the Git project. The parent can inspect the resulting patch before applying it.

```python
trial = await task.fork(
    "Simplify CLI argument validation and check the edge cases.",
    workspace="isolated",
)
report = await task.wait(trial)
print(report.status, report.checks)
print(await task.diff(trial))
```

After reviewing the diff, the agent can apply the patch with `await task.merge(trial)` or discard the copy with `await task.discard(trial)`. If an affected file has changed in the original project in the meantime, Octave refuses the merge.

[Python primitives, delegation, and shared spaces](docs/guide.md#sous-le-capot)

</details>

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
