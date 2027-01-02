---
title: From ticket to merge
description: A small software factory that takes a GitHub issue to a merged pull request, in Python you keep in Git.
---

Use this when you handle tickets the same way every time. The steps live in a file, so you do not repeat them to the agent.

> [!WARNING]
> Only give it issues you trust, and read them first. The text of an issue becomes an instruction for agents that run with your permissions, and the last step merges into your main branch. On a public repository, anyone can write an issue.
>
> The review and the checks do not protect you from a hostile issue: the reviewer reads the same text, and the agents can change your tests and your checks. To decide on the merge yourself, ask for the version that [stops before the merge](#make-it-yours).

## Before you start

- [GitHub's command line](https://cli.github.com), `gh`, is signed in: `gh auth status` says so.
- Your repository runs checks on pull requests, and your main branch requires them on GitHub. Without checks, the factory never merges.
- You are on your main branch, up to date, with nothing left to commit. The factory commits every file that Git does not ignore.
- Octave has an OpenCode Go key, for the [decision model](sort-tickets.md#connect-a-decision-model) that sorts the issue. With another provider, ask the agent to name one of its decision models in `triage`.

## Ask for it

```prompt
Write a workflow that takes a GitHub issue to a merged pull request: decide if it is a bug or a feature, implement it with a test, have it reviewed until nothing is left, push, wait for the checks, and merge only if they are green. Save it as workflows/factory.py.
```

The agent writes its own version. The one below is [a complete file](/cells/workflows/factory.py) that you can also download, read and put in your repository.

## What the agent runs

The whole path fits in one function. Each line is a step.

```python
@observe(kind="workflow", name="Factory")
async def factory(number):
    issue = await get_issue(number)
    kind = await triage(issue)
    await implement(issue, kind)
    while notes := await review(issue):
        await implement(issue, kind, notes)
    pr = await push(issue)
    if await monitor(pr) == "green":
        await merge(pr)
```

`@observe` shows the steps in the app while they run.

**Sort, then code.** `decide` asks a decision model for one word, "bug" or "feature". The word picks the mission, and `task.run` gives it to a worker: a new agent with its own Python, which edits your files.

```python
@observe(name="Triage")
async def triage(issue):
    gate = await decide(text(issue), choices=["bug", "feature"])
    return gate.choice


@observe(name="Implement")
async def implement(issue, kind, notes=()):
    goal = {"bug": "Find the cause of this bug and fix it.", "feature": "Add this feature."}[kind]
    work = await task.run(f"{goal} Cover it with a test.\n{text(issue)}\nReview notes: {list(notes)}")
    if work.status != "done":
        raise RuntimeError(f"Not implemented: {work}")
```

**Review.** Another worker reads the change. It did not write the code, and it does not see what the first one says about it. What it returns in `remaining` goes back to `implement`, until the list is empty. If `implement` does not finish its job, or if the review fails or answers in free text, the factory stops with an error, before anything is pushed.

```python
@observe(name="Review")
async def review(issue):
    verdict = await task.run(f"Review the uncommitted changes. List what must change in `remaining`.\n{text(issue)}")
    if verdict.status != "done" and not verdict.remaining:
        raise RuntimeError(f"No verdict from the review: {verdict}")
    return verdict.remaining
```

**Push, wait, merge.** From here, no model is involved. `gh` opens the pull request and waits for its checks. If one is red, the function stops. The pull request stays open for you, and your folder stays on its branch.

```python
@observe(name="Monitor")
async def monitor(pr):
    for _ in range(10):
        checks = await bash(f"gh pr checks {quote(pr)} --watch --fail-fast", timeout=None)
        if "no checks reported" not in checks.output:
            break
        await asyncio.sleep(6)  # GitHub takes a moment to start them
    return "red" if checks.exit_code else "green"
```

## Keep it in Git

Commit the file like any other. Your team can review it.

```sh
git add workflows/factory.py
git commit -m "Add the factory"
git push
```

In any later session opened at the root of the project:

```prompt
Run workflows/factory.py on issue 128.
```

```python
from workflows.factory import factory

await factory(128)
```

The file imports Octave's own functions (`harness_task`, `harness_decide`…), so it runs inside an Octave session, not with plain `python`.

> [!TIP]
> Python reads an imported file once. If you change the workflow during a session, ask the agent to reload it.

## What you see

![The app with the Workflows panel open. Each step of a workflow has its state and its duration, next to the reports of the workers.](../images/workflow-dark.webp "Another workflow in the same panel: a fix and a review, three times. The factory shows its own steps this way.")

Open the **Workflows** panel to follow the steps. In the conversation, each worker has its line and its report.

You can close the window: the session keeps running in the background. Your computer has to stay on.

## Make it yours

```prompt
In workflows/factory.py, stop before the merge and ask me. Also run the tests right after each implementation, before the review.
```

```prompt
In workflows/factory.py, use openai/gpt-6.2-sol for the first two tries, then openai/gpt-6.3-astra if the review still refuses.
```

## Limits

- **Try it on a small repository first.** We run this file on Octave's engine with a stand-in for `gh`, not yet on a real GitHub repository.
- **An empty `remaining` counts as a yes.** If the reviewer finishes its job but writes its objections elsewhere in its report, the factory does not see them.
- **Four rounds at most.** One message can start eight workers, and each round of code and review uses two. After that, the workflow stops with an error, and the changes stay in your folder, not committed.
- **It costs several agents.** Each worker calls the model on its own, and `decide` is billed by its provider.
- **Workers are not isolated by default.** They run with your permissions, in your project folder. See [Subagent sandbox](../configuration/sandbox.md).

## Next

- [Sort a hundred tickets](sort-tickets.md): more about `decide` and its confidence
- [Run a team of agents](team-of-agents.md): a developer and a reviewer who talk to each other
- [Python API](../reference/python-api.md): `task`, `observe`, `decide` and the others
