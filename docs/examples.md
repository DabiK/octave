# Examples

[Overview](../README.md) · [Français](exemples.md)

Each example pairs a request you can try with the code the agent can run.

## Try it in two messages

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

## A software factory: from ticket to merged MR

> Take GitLab ticket 123 to a merged MR. Stop if it isn't ready. Route it by type. Give the dev two rounds with Sol, then Astra if review still refuses. Run the tests in a VM before merging. If a step refuses, stop and tell me: don't run the code here or merge anyway.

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

**Octave copies the filter at launch and evaluates it on the host** for every file access and HTTP request. Only `True` allows. An error, a timeout or any other answer denies. The GitLab login stays on the host: the principal keeps `glab`, the push and the merge. `edit_code` refuses every `.git*` name because `git add` on the host obeys the configuration of a repository nested in `src/`, which can name a command to run.

**Every decision in this run is code the agent wrote.** The readiness threshold, the route for each kind of ticket, the model for each round and the permissions of each worker are plain Python. Ask for another policy and the agent rewrites the cell. There is no configuration file to edit. The reviewer only sees the diff, never the dev's summary, and a missing verdict or exit code counts as a refusal. The ticket and the diff are cut to fit a child prompt, which holds 32,768 characters. The filters `read_only` and `edit_code` come after the cell.

**In this run, code written by a worker never runs on the host.** Anyone can write a ticket, so its code and tests run only in a VM, where the test worker cannot change the project or reach the web. This holds as long as the VM and its filters do, and as long as the principal stops when the cell refuses. The principal is not sandboxed: in a trial without the last sentence of the request, it ran the failing tests on the host and merged by hand. Three things stay on the host:

- `glab`, because it holds your GitLab login. It only gets the ticket number and the commit.
- `git`, because a VM that can write `.git` could plant a hook for your next commit. `NO_HOOKS` turns off hooks here, since a `pre-commit` or `pre-push` hook often runs the project's code. If yours matter, run their checks in the test worker, and add `git lfs push` before `glab mr create` if you use Git LFS. Your own Git configuration still applies: no command it names (filter, `textconv`, `core.fsmonitor`) may come from `src/` or `tests/`.
- The `authorize=` filters, which the principal writes.

A passing run is a signal, not a proof: the dev can edit the tests, and a model reports the exit code. In GitLab, require a successful pipeline before merging.

> [!NOTE]
> This cell is an example of what the agent can write, not a built-in command. To run it, sign in to `glab` and run children in the [Gondolin VM](sandbox.md). Give Octave an API key for the decision model: `npm run chat` reads it from `.env.local`, while `npm run chatgpt` ignores API keys. The VM runs Linux with Node.js and npm, and reads your `node_modules`: packages with macOS binaries (esbuild, for example) fail there, and so do test runners that write inside the project. Neither falls back to the host.

## Sort a hundred tickets

> Sort the open GitLab tickets into bugs, features and docs. Set aside the ones you are unsure about.

```python
import asyncio, json

issues = json.loads((await bash("glab issue list -O json -P 100 2>/dev/null")).output)
gates = await asyncio.gather(*[
    decide(issue["title"], choices=["bug", "feature", "docs"]) for issue in issues
])
# The agent picks the threshold.
unsure = [i for i, g in zip(issues, gates) if g.confidence < 0.7]
```

**A hundred tickets are sorted in parallel**, at most eight calls at a time. Only the `unsure` tickets go to an agent that reads the code. One call can ask several questions. A `choice` comes with probabilities and a confidence, a `score` with a confidence and a `bool` with a probability.

## Investigate only when tests fail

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

## Three buyers. One ticket. Can it sell twice?

> Compare a last-minute availability check with an atomic reservation. Try every possible ordering of the checkout steps.

The [simulator](../tests/examples/last-seat.py) builds **756,756 schedules** from three buyers taking five steps each. The parent runs the original checkout once per schedule. Both forks inherit the same `orders` dataset and `evaluate()` function.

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

| Checkout | Schedules that oversell the seat |
| :--- | ---: |
| Original | 748,440 |
| Last-minute recheck | 461,160 |
| Atomic reservation | 0 |

A buyer can still take the seat between the final check and the reservation. Combining both steps into one atomic operation issues exactly one ticket in every simulated schedule.

**Run the [offline demo](../tests/examples/last-seat.test.ts)** after [installing the dependencies](../README.md#quickstart). It scripts the four tool calls and runs real Python processes. No API key is required. The counts apply to this simulation. Production failure rates and API costs depend on the workload.

```sh
node --test tests/examples/last-seat.test.ts
```

## Keep working while you wait for an answer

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

## Compare two fixes before touching the working tree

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
