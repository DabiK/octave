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

### Keep the data in memory. Choose what the model sees.

> **“Shipping is free on orders of €50 or more before discounts. Why did these two customers pay for shipping?”**

In this example, the agent loads **10,000 fictional orders** into a variable called `orders`. It applies the shipping rule, saves the exceptions in `anomalies`, and prints the count. The model sees the count. All 10,000 rows stay in Python, ready to query again without rereading the file or filling the context window.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-context-mobile.svg">
  <img src="assets/en/octave-context.svg" alt="The agent keeps 10,000 orders in Python and reports two anomalies. Two forks inherit the context, investigate the threshold and the discount, and publish their findings through shared.">
</picture>

### Build context once. Explore multiple leads.

| Goal | The agent starts | What the new agent gets |
| :--- | :--- | :--- |
| Get an independent perspective | A **worker** with `task.spawn` | Its assignment, the original request, and a fresh Python session. |
| Follow a lead | A **fork** with `task.fork` | The parent’s active conversation and a copy of the Python variables and functions Octave can transfer. |

Both forks already know the €50 rule and have their own copy of `anomalies`. Each can test a hypothesis without repeating the analysis or changing the other’s variables.

The forks publish their findings through **`shared`**. The parent grants each agent permission to read, append to, or edit each shared space. One fork finds an order worth **exactly €50**. The other finds a **€55 order discounted to €47**. The parent now has two questions to check in the billing code. Does it require an order total strictly above €50? Does it apply the threshold after discounts?

**What about context costs?** By default, forks inherit the parent’s conversation and session ID. When requests start with the same sequence of tokens, the provider may reuse that prefix from its cache at a lower rate. Savings depend on the provider and how much of the prefix it actually serves from cache. The [session summary](docs/tui.md#lire-le-bilan-des-tokens) breaks out cached input tokens.

<details>
<summary><strong>See the code · From orders to two leads</strong></summary>

The `orders.json` file contains a list of orders. Each has an `id` and three amounts in cents, `subtotal`, `net`, and `shipping`. This cell prints only the number of exceptions.

```python
import json
from pathlib import Path

orders = json.loads(Path("orders.json").read_text())
anomalies = [o for o in orders if o["subtotal"] >= 5000 and o["shipping"] > 0]
print(len(anomalies))
```

In the next cell, the parent creates two spaces so each fork can publish independently. Each can read the other’s findings and append its own.

```python
async with shared("threshold", "discounts") as findings:
    findings.threshold = []
    findings.discounts = []

a = await task.fork(
    "Find orders in anomalies with a subtotal of exactly €50. Append their IDs to shared('threshold').",
    access={"threshold": "append", "discounts": "read"},
)
b = await task.fork(
    "Find orders in anomalies with a net total below €50. Append their IDs to shared('discounts').",
    access={"threshold": "read", "discounts": "append"},
)
reports = await task.wait([a, b])

async with shared("threshold", "discounts") as findings:
    print(findings.threshold, findings.discounts)
```

The first fork can publish its findings in this cell.

```python
async with shared("threshold") as findings:
    findings.threshold.extend(o["id"] for o in anomalies if o["subtotal"] == 5000)
```

Assigning a value to a variable keeps it in Python. Octave doesn’t automatically add the value to the model’s context. Cell code, displayed output, and errors can appear there. After [compaction](docs/compaction.md), a fork inherits the summarized conversation. [How shared spaces work](.agents/skills/shared-repl/SKILL.md)

</details>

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
