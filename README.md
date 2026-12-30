<p align="center">
  <strong>English</strong> · <a href="README.fr.md" lang="fr">Français</a>
</p>

<p align="center">
  <img src="assets/octave-logo.png" alt="Octave — agents and orchestration" width="300">
</p>

<h1 align="center">Octave</h1>

<p align="center">
  <strong>One Pi agent. One Python tool. Workflows it writes, gates and steers.</strong>
</p>

<p align="center">
  <code>Node.js ≥ 24</code> · <code>Pi 1.11.0</code> · <code>CPython 3.14.2</code>
</p>

<p align="center">
  <a href="#a-software-factory-in-one-cell">Software factory</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#more-in-one-cell">More examples</a> ·
  <a href="#under-the-hood">Under the hood</a> ·
  <a href="#limits">Limits</a>
</p>

---

## One tool. The agent writes the workflow.

**Octave is a single-tool agent harness.** Its one tool, `python_repl`, gives the agent a persistent Python session. In it, the agent writes the workflow itself. It fetches, decides, delegates, checks and retries, then reads its own traces to steer the run.

**Primitives, not policies.** Octave provides the building blocks: workers, decision gates, permission filters and a live view of each workflow. Thresholds, routes and rules stay in the code the agent writes for your repository.

## A software factory in one cell

> Take GitLab ticket 123 to a merged MR. Stop if it isn't ready. Route it by type. Give the dev two rounds with Sol, then Astra if review still refuses. Run the tests in a VM before merging. If a step refuses, stop and tell me: don't run the code here or merge anyway.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-factory-mobile.svg">
  <img src="assets/en/octave-factory.svg" alt="The agent fetches the ticket with glab. decide() checks whether it is ready and what kind of change it asks for, then routes it as a bug, a feature or docs. In a VM, each worker has its own authorize() filter. Dev and review run up to three rounds: Sol, Sol, then Astra. A read-only worker runs the tests in its own VM. The principal merges.">
</picture>

```python
SOL, ASTRA = "openai/gpt-6.2-sol", "openai/gpt-6.3-astra"
ROUTES = {                        # the shape of the run depends on the ticket
    "bug":     ("Find the bug's cause and how to reproduce it.", [SOL, SOL, ASTRA]),
    "feature": ("Find where the feature belongs.", [SOL, SOL, ASTRA]),
    "docs":    ("List the pages to update.", [SOL]),
}
# Git on the host must not run the project's hooks
NO_HOOKS = ("export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath"
            " GIT_CONFIG_VALUE_0=/dev/null")
STAGE = f"{NO_HOOKS}; git add -A && git reset -q -- .harness-state"   # never commit Octave's state

def step(name, kind="step"):      # each call becomes a row in the Workflows panel
    return observe(kind=kind, name=name)(task.run)

def handoff(artifact):            # how a worker returns data the cell can read
    return f"Submit with await task.finish(dict(status='done', artifact={artifact}, checks=[], remaining=[]))"

def fields(result):               # a missing or malformed artifact is empty
    return result.artifact if isinstance(result.artifact, dict) else {}

@observe(kind="workflow", name="Software factory")
async def factory(iid):
    ticket = (await bash(f"glab issue view {iid} --comments")).output[:20000]
    gate = await decide(ticket, questions={
        "ready": {"type": "bool", "instructions": "Can a developer start without guessing?",
                  "criteria": {"true": "Clear need", "false": "Open questions"}},
        "kind": {"type": "choice", "instructions": "What does the ticket ask for?",
                 "criteria": {"bug": "Defect", "feature": "New behavior", "docs": "Docs"}},
    })
    if gate.answers["ready"].probability < 0.8:
        return "not ready"
    kind = gate.answers["kind"].choice
    goal, models = ROUTES[kind]
    brief = await step(f"Explore · {kind}")(f"{goal}\n{ticket}", authorize=read_only)
    findings = brief.artifact or brief.answer_text
    blocking = []
    for model in models:          # Sol, Sol again, then Astra
        todo = f"Implement the ticket.\n{findings}\nStill blocking: {blocking}"
        await step(f"Dev · {model}")(todo, model=model, authorize=edit_code)
        staged = await bash(f"{STAGE} && git diff --cached")
        if staged.exit_code:
            return "git failed"
        diff = staged.output[-30000:]
        review = await step("Review", "validation")(f"Review this diff.\n{diff}",
                                                     deliverable=handoff("dict(blocking=[…])"),
                                                     authorize=read_only)
        blocking = fields(review).get("blocking", ["no verdict"])
        if not blocking:
            break
    else:
        return "review refused"
    # The worker's code only ever runs in a VM, never on the host
    tests = await step("Tests", "validation")("Run npm run test once. Fix nothing.",
                                              deliverable=handoff("dict(exit_code=…)"),
                                              authorize=read_only)
    if fields(tests).get("exit_code") != 0:
        return "tests failed"
    # --fill pushes the branch; while a pipeline runs, glab merges once it passes
    return (await bash(f"{NO_HOOKS}; git switch -c ticket-{iid} && git commit -qm 'Fix #{iid}'"
                       " && glab mr create --fill --yes && glab mr merge --yes")).output

await factory(123)
```

**Every decision in this run is code the agent wrote.** The readiness threshold, the route for each kind of ticket, the model for each round and the permissions of each worker are plain Python. Ask for another policy and the agent rewrites the cell. There is no configuration file to edit. The reviewer only sees the diff, never the dev's summary, and a missing verdict or exit code counts as a refusal. The ticket and the diff are cut to fit a child prompt, which holds 32,768 characters. The filters `read_only` and `edit_code` are defined [below](#permissions-written-per-worker).

**In this run, code written by a worker never runs on the host.** Anyone can write a ticket, so its code and tests run only in a VM, where the test worker cannot change the project or reach the web. This holds as long as the VM and its filters do, and as long as the principal stops when the cell refuses. The principal is not sandboxed: in a trial without the last sentence of the request, it ran the failing tests on the host and merged by hand. Three things stay on the host:

- `glab`, because it holds your GitLab login. It only gets the ticket number and the commit.
- `git`, because a VM that can write `.git` could plant a hook for your next commit. `NO_HOOKS` turns off hooks here, since a `pre-commit` or `pre-push` hook often runs the project's code. If yours matter, run their checks in the test worker, and add `git lfs push` before `glab mr create` if you use Git LFS. Your own Git configuration still applies: no command it names (filter, `textconv`, `core.fsmonitor`) may come from `src/` or `tests/`.
- The `authorize=` filters, which the principal writes.

A passing run is a signal, not a proof: the dev can edit the tests, and a model reports the exit code. In GitLab, require a successful pipeline before merging.

> [!NOTE]
> This cell is an example of what the agent can write, not a built-in command. To run it, sign in to `glab` and run children in the [Gondolin VM](#sandbox-children-in-a-micro-vm). Give Octave an API key for the decision model: `npm run chat` reads it from `.env.local`, while `npm run chatgpt` ignores API keys. The VM runs Linux with Node.js and npm, and reads your `node_modules`: packages with macOS binaries (esbuild, for example) fail there, and so do test runners that write inside the project. Neither falls back to the host.

### Gates the agent scripts

`decide` asks a decision model typed questions about a JSON state, in a single call: no agent, no transcript, no extra Python process. A `choice` comes with probabilities and a confidence, a `score` with a confidence and a `bool` with a probability, so a gate is just an `if`. The agent sets the threshold and decides where uncertain cases go.

```python
import asyncio, json

issues = json.loads((await bash("glab issue list -O json -P 100 2>/dev/null")).output)
gates = await asyncio.gather(*[
    decide(issue["title"], choices=["bug", "feature", "docs"]) for issue in issues
])
# The agent picks the threshold.
unsure = [i for i, g in zip(issues, gates) if g.confidence < 0.7]
```

**A hundred tickets are sorted in parallel**, at most eight calls at a time. Only the `unsure` tickets go to an agent that reads the code. One call can ask several questions. `decide` uses JEV (`opencode-go/jev-1.14`) by default and needs an API key for it. A ChatGPT sign-in offers no decision model. [Decide without an agent](docs/guide.md#décider-sans-agent)

### Permissions written per worker

With the Gondolin profile, each child runs in a micro-VM. It sees its folder, mounted at `/tmp/workspace`, and the public web, and nothing else on the machine. `authorize=` narrows that for one worker. It takes a Python function that the principal writes when it starts the worker, for this ticket and this role.

```python
def read_only(action):
    if action.type == "http":
        return False
    if action.path.name.startswith(".env"):
        return False
    return action.operation in {"read", "stat", "list"}

def edit_code(action):            # read like read_only, write src/ and tests/
    if action.type == "http":         # look up npm packages, nothing else
        return action.method == "GET" and action.origin == "https://registry.npmjs.org"
    writable = ("/tmp/workspace/src", "/tmp/workspace/tests")
    editable = any(action.path.is_relative_to(folder) for folder in writable)
    if "/.git" in str(action.path).lower():   # a nested repo's config runs commands on the host
        editable = False
    return read_only(action) or (action.operation == "write" and editable)
```

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-authorize-mobile.svg">
  <img src="assets/en/octave-authorize.svg" alt="A reviewer runs in a Gondolin VM. Its read_only filter runs on the host: reading src/parser.ts and listing tests/ are allowed. Writing src/parser.ts, reading .env and posting to GitLab are denied.">
</picture>

**Octave copies the filter at launch and evaluates it on the host** for every file access and HTTP request. Only `True` allows. An error, a timeout or any other answer denies. The GitLab login stays on the host: the principal keeps `glab`, the push and the merge. `edit_code` refuses every `.git*` name because `git add` on the host obeys the configuration of a repository nested in `src/`, which can name a command to run.

### Watch it, steer it

`@observe` records each call as a step in `.harness-state/workflows/<session>/` when it runs in an Octave session that keeps a save (chat, web page), `.harness-state/workflows/` otherwise, with its kind, status and timing. In the desktop app (`npm run gui`), the **Workflows** panel lists these steps live, including those that raised or were interrupted.

<picture>
  <source media="(max-width: 600px)" srcset="assets/en/octave-workflows-mobile.svg">
  <img src="assets/en/octave-workflows.svg" alt="The steps that @observe records for the software factory run: exploring the bug, two dev rounds with Sol and two reviews are done, and the third round with Astra is running.">
</picture>

**The agent manages its workers from code.** `task.spawn` returns a handle `h` while the worker runs. `await task.collect(h)` reads it without waiting, `await task.steer(h, "…")` redirects it mid-task and `await task.cancel(h)` stops it. `await task.list()` lists every worker and its status, and a worker started with `keep=True` can take another round with `task.follow_up`. In the web page, the agent can also draw its own live dashboard: a widget subscribes to `workflows` and `agents`. Widgets and their handlers come back when the session is resumed.

**You keep the last word.** A correction sent during the turn (the input field, in the terminal and in the web page) reaches the agent after the current cell. If that cell is waiting on workers, the wait stops right away and the workers keep running. Split the run across several cells and you can redirect it between steps. In the terminal, `/agents` follows any worker.

## Quickstart

On macOS or Linux, install Git, Node.js 24 or later, npm, [uv](https://docs.astral.sh/uv/), and Bash.

```sh
git clone https://github.com/DabiK/octave.git
cd octave
scripts/install.sh
octave
```

`scripts/install.sh` installs the dependencies (`npm ci`), then writes the `octave` command to `~/.local/bin` (set `OCTAVE_BIN_DIR=…` for another folder). The command pins the paths of Node and of this repository, so it works from any folder, even where Node is not on the PATH (Node installed with nvm, for instance). If that folder is not on your PATH, the script prints the line to add. It never replaces another `octave` command, such as GNU Octave, nor, without `--force`, the command of another Octave copy that still exists. Run it again after moving the repository or changing Node.

The script then prepares the rest. It always rebuilds the page, and redoes the other items only when they are missing:

- the Gondolin VM engine, an optional dependency that npm can skip without an error: the script then reinstalls it;
- Python (`npm run setup:python`);
- the web page;
- the [desktop window](docs/app-bureau.md): Electron (`npm --prefix desktop ci`, then its binary), and on macOS the « Octave » app, with its name and icon in the Dock;
- the [Gondolin micro-VM](#sandbox-children-in-a-micro-vm) for subagents (`npm run setup:gondolin`);
- Playwright’s Chromium, for the web checks and the agents’ browser (`npm run setup:browser`).

It ends with a report, the same as `octave doctor`: each item is **Ready** or **Missing** with the command to run. The install fails if anything is missing. `--skip-gondolin`, `--skip-chromium` and `--skip-desktop` leave out the micro-VM, Chromium or the desktop window. With `--skip-desktop`, only the terminal interface is available. These choices are kept for `octave update` and `octave doctor`; run the install again without them to drop them. `--offline` only writes the command: it refuses these options and leaves the kept choices unchanged. Except on Apple Silicon Macs, install QEMU yourself: the report gives the command (Homebrew on Intel Macs, apt or dnf on Linux). On a platform Gondolin does not support, the micro-VM is only a warning.

The first time you sign in, type `/login openai` in the terminal and press **Ctrl+O** to open the link. To use Octave in another repository, [run `octave` from that project](docs/guide.md#travailler-sur-un-autre-projet).

| Command | Effect |
| --- | --- |
| `octave` | Terminal, on the folder’s latest session still open, or a new one. `/sessions` also [lists and opens](docs/tui.md#sessions) those of the app. Leaving keeps them running. |
| `octave --resume [ID]` | Resume a session, by default the latest one in the folder |
| `octave --chat` | Chat in its own process, without the service (like `npm run chat`) |
| `octave --chat --chatgpt` | Chat with ChatGPT sign-ins only, no API key (like `npm run chatgpt`) |
| `octave --gui` | [Interface](docs/interface-web.md) in the [Octave window](docs/app-bureau.md); its first session works in the current folder. |
| `octave move SERVER` | Continue a session on a server, [with its code, conversation and variables](docs/guide.md#déplacer-une-session-sur-un-serveur) (French) |
| `octave bot` | Persistent agents with a memory: [create them, talk to them, stop them](docs/bots.md#depuis-le-terminal), or [write to them from Telegram](docs/bots.md#écrire-au-bot-depuis-telegram) (French) |
| `octave service` | Sessions kept open after the window closes: [see them, stop them](docs/app-bureau.md#service-darrière-plan), or have them [come back when a server boots](docs/serveur.md) (French) |
| `octave update` | Update Octave |
| `octave doctor` | Report of what is ready and what is missing, without installing anything |
| `octave --help` | Help; any other argument goes to the engine as is (`octave --chat --resume`, `octave --sessions`, `octave "request"`) |

`octave update` refuses, and says what to do, when the repository is not on `main`, when tracked files are modified, or when a fast-forward is impossible. Otherwise it pulls `main` (`git pull --ff-only`), runs `npm ci` and rebuilds the page. It rebuilds Python when its recipe changed or it no longer responds, the desktop window when the versions pinned by `desktop/` or the app’s code changed, Gondolin when an item is no longer ready, and Chromium when the Playwright version expects another one. It ends with the same report as the install and follows the skip options the install kept. `--skip-gondolin`, `--skip-chromium` and `--skip-desktop` add to them for that update only. It never modifies your own untracked or ignored files, such as `.env.local`. It only rebuilds `node_modules`, `desktop/node_modules`, the app in `desktop/out`, `.venv` (keeping the Gondolin guest Python) and `gui/dist`, and only completes the Gondolin, Chromium and Electron downloads. Close Octave first, since they are rebuilt under any open session. The `npm run …` commands still work from the repository.

### Find an operation by intent

Discover is optional and off by default. Run in a terminal, `scripts/install.sh` offers it and keeps your choice when you run it again. You can also start Ollama locally, then select **Install and enable** during onboarding or in **Settings → Discover**. Octave downloads EmbeddingGemma 300M if needed (about 622 MB). It ships a precomputed index and encodes queries locally. **Disable** removes the tool and prompt hint from new and resumed sessions and keeps the model on disk.

Once enabled, try `print(discover("show an interactive HTML form"))` or `print(discover("lancer un sous-agent"))` in the Python REPL. Results include English usage, the signature and whether the call needs `await`. Use `discover()` for families and `help(obj)` for details. Suggestions may be irrelevant and never grant permission.

For the terminal, use `scripts/install.sh --with-discovery` to skip the question, or `npm run setup:discovery` from an installed checkout. Use `npm run disable:discovery` to turn it off. See the [setup and benchmark](docs/discovery.md).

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

## More in one cell

Each example pairs a prompt you can try with the code the agent can run.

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

## Under the hood

Octave uses Pi’s agent loop. Each agent runs its own Python process and can combine these capabilities.

| Task | What the agent can do |
| :--- | :--- |
| **Explore a project** | Read project instructions and skills, browse files, filter logs, and run Bash commands in the background. |
| **Split an investigation** | Assign the tests to one worker and the code review to another. Each reports its findings, checks, and open questions. |
| **Compare fixes** | Start two isolated forks from the same state, inspect their diffs, and apply the chosen patch to the working directory. |
| **Coordinate a team** | Share a versioned task board, claim a task, and notify another agent when information changes. |
| **Check a user interface** | Search and read public pages, drive Chromium with [Playwright](docs/guide.md#vérifier-une-interface-web), and inspect screenshots with a compatible model. |
| **Get a second opinion** | `advise('question')` consults the advisor model, which reads the full session and the project. Choose it with `/advisor` or in Settings. |
| **Gate a workflow** | Ask a decision model typed questions with `decide` to sort, route or stop work without starting an agent. |
| **Sandbox a worker** | Run children in a Gondolin micro-VM and narrow each one with its own `authorize=` filter. |
| **Trace a workflow** | Use the built-in `@observe` decorator in `python_repl` to follow steps live in the Workflows panel. See `help(observe)`. |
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
| Answer a question or steer the current task | Type, then **Enter** |
| Check the space left, usage and account limits | `/context` |
| Review, merge or discard a worker’s changes | `/branches` |
| Go to a command, an agent or a cell | **Ctrl+G** |
| Open help or interrupt the current turn | **F1** · **Ctrl+C** |

`octave` keeps its sessions in the [background service](docs/app-bureau.md#service-darrière-plan) it shares with the app. Closing the terminal interrupts nothing: run `octave` again, then `/sessions`. Everything works from the terminal, including [on a server without a screen](docs/serveur.md). To run a single engine and join it, see the [detached engine](docs/guide.md#moteur-détaché).

`npm run gui` rebuilds the interface, starts the engine and opens the [Octave desktop app](docs/app-bureau.md) with Electron.

![Web interface: a past session with its table, delegation and handoff, and the sessions sidebar with each session's agents](assets/interface-web/fil.png)

![The same session in light theme](assets/interface-web/clair.png)

## Models and access

- **With ChatGPT**, `npm run chatgpt` uses the sign-in saved by Octave and ignores API keys. Choose a model with `/model` and adjust reasoning effort with `/effort`.
- **With GitHub Copilot**, run `npm run chat`, then `/login github-copilot` and `/model`. Usage counts toward your Copilot quotas. [What to know first](docs/interface-web.md#premier-lancement-et-fournisseurs)
- **With local models**, start [Ollama](https://ollama.com), run `npm run chat`, then `/login ollama` and `/model`. No key, no billing. The model must support tool calls. [Context window and limits](docs/guide.md#modèles-locaux-avec-ollama)
- **With an API key**, copy [`.env.example`](.env.example) to `.env.local`, add your key (OpenAI, Claude, OpenCode Go, OpenRouter, Gemini, Grok or Mistral), and select a model with `PI_MODEL`. Run `npm run chat`. The default model is `opencode-go/deepseek-v4.1-flash`.

[Configure providers and credential precedence](docs/guide.md#modèles-et-accès)

## Sandbox children in a micro-VM

Experimental. By default, every kernel runs locally. To run the children of `task.spawn`, `task.run` and `task.fork` in a [Gondolin](https://github.com/earendil-works/gondolin) micro-VM, open **Settings → Subagent sandbox** in the web page. `scripts/install.sh` and `octave update` have already prepared Gondolin, unless you passed `--skip-gondolin`. Click **Verify**, then **Prepare** if the image is missing, choose **Gondolin VM** and click **Test sandbox**. New sessions use it. From the terminal:

```bash
npm run setup:gondolin
OCTAVE_CHILD_SANDBOX=gondolin npm run chat
```

A sandboxed child has full access to its folder, mounted at `/tmp/workspace`, and can send HTTP(S) requests to public addresses. It sees nothing else on the machine, cannot reach internal addresses. Its writes reach the host immediately. Without a filter, it can read the secrets in its folder and send them to the web. Use [`authorize=`](#permissions-written-per-worker) to deny writes, secret files or the network. The principal stays local and trusted.

By default, a first-level Gondolin worker can use `task.spawn` or `task.run` to start a worker in a separate VM with the same project directory and private temporary files. Omit `cwd` inside the VM. Forks, workers with `authorize=` and second-level workers cannot delegate. Use `--max-depth 1` to allow only the principal to delegate.

[Sandbox setup and filter reference](README.fr.md#isoler-les-enfants-dans-une-micro-vm-expérimental)

## Limits

> [!IMPORTANT]
> In local mode, Python and Bash run with your account’s permissions. A fork’s working copy does not restrict those permissions. The principal always runs locally. Use trusted projects and resume only your own saved sessions.

By default, the entire agent tree can run up to ten children at once (`OCTAVE_MAX_CONCURRENT_CHILDREN`), start eight per request (`OCTAVE_MAX_CHILDREN`), and delegate two levels deep. The CLI sets no overall cap on model calls. Workers and context summaries also count toward your quota.

---

Further documentation is in French.

[Full guide](docs/guide.md) · [Terminal interface](docs/tui.md) · [Server](docs/serveur.md) · [Troubleshooting](docs/guide.md#dépannage) · [Development](docs/guide.md#développer-et-explorer) · [Benchmarks](docs/code-benchmark.md)

Octave builds on Pi and [PrimeIntellect’s Python runtime](python/rlm/PROVENANCE.md).
