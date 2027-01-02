---
title: Workers, forks and teams
description: Which agents Octave can start, what each one receives, what they share, and the limits that apply.
---

You talk to one agent, the **main agent**. It can start others, give each one a job, and go on once they report back. Each agent has its own Python.

There are two kinds:

- a **worker** starts fresh, with a written mission;
- a **fork** starts as a copy of the main agent, with everything it knows.

The main agent decides when to start them. You can also ask: "have someone else review this", "try both fixes".

## Which one for what

| You want | Ask for | Why |
| --- | --- | --- |
| A review by fresh eyes | A worker | It has not seen the reasoning that led to the change |
| A self-contained job, or another model | A worker | It needs a mission, not the whole story |
| Two fixes for the same bug | Two forks, each with its own copy of the project | Both know the bug already, and their edits don't mix |
| Several jobs that depend on each other | A team | Workers share a board and write to each other |
| One small change | Nobody | The main agent does it |

## Workers

This reviewer knows its mission, your latest request and the project's instructions. It has not seen the conversation.

```python
review = await task.run(
    "Review the diff of login.js. Look for connections that are never given back.",
    name="reviewer",
    model="openai/gpt-6.3-astra",
)
print(review.status, review.remaining)
```

`task.run` waits for the report. `task.spawn` starts the worker and returns at once, so that several can work at the same time.

A report has the same fields each time: a status such as `done`, `partial` or `blocked`, the result, the checks made and what remains. The main agent's code can test them, for instance to ask for another fix until the review has nothing left.

Without `model=`, Octave may pick a model for the job, among those allowed in **Settings → Worker models**. Otherwise the worker uses the main agent's.

## Forks

Suppose the agent has read the logs and found the pool of database connections. Two fixes are possible, and both need that knowledge.

```python
fixes = {"bigger": "Make the pool bigger.",
         "give_back": "Always give the connection back."}
forks = [await task.fork(fix, name=name, workspace="isolated")
         for name, fix in fixes.items()]
await task.wait(forks)
```

Each fork keeps the model and effort of the main agent. What it changes in its Python stays there. Only its report comes back.

### A copy of the project for each

With `workspace="isolated"`, a fork edits its own copy of the project, uncommitted changes included. The main agent compares the diffs, then merges one:

```python
await task.merge(forks[1])
```

The merge changes your files. It doesn't commit. If you edited the same file in the meantime, Octave refuses the merge and keeps your version.

You can do it yourself in the **Branches** panel, with **Merge into project** and **Discard**. The copies last until the end of the turn.

This needs a Git project, and only forks can have such a copy. Files that Git ignores, like `node_modules` or `.env`, are not in it. The fork may have to install the dependencies first.

> [!WARNING]
> A copy of the project protects your files from mixed edits. It does not restrict the fork. Workers and forks run with your account's permissions, unless you use the [subagent sandbox](../configuration/sandbox.md).

## Teams

By default, workers don't know about each other. The main agent can give them a common brief, a board of jobs (**lots**) and shared data.

```python
await shared.lots.create("jobs", {
    "fix": {"title": "Give the connection back"},
    "review": {"title": "Look for missing tests"},
})
brief = dict(team_brief="Fix login", access={"jobs": "write"})
dev = await task.spawn("Fix login.js.", name="dev", **brief)
reviewer = await task.spawn("Review each change. Write to dev.",
                            name="reviewer", **brief)
await task.wait([dev, reviewer])
```

`dev` and `reviewer` each reserve a job, and send each other messages without going through the main agent. A worker only reaches the shared data named in `access`.

![The board of a team in the app, with two jobs reserved by dev and reviewer, and the messages they sent each other.](../images/agents-dark.webp "The Lots panel: who does what, and what they say.")

[Run a team of agents](../use-cases/team-of-agents.md) follows one from start to finish.

## What each one receives

| | Worker | Fork |
| --- | --- | --- |
| Conversation | Your latest request only | As the main agent sees it |
| Variables and functions | None | A copy, up to 16 MiB each |
| Files | The same project | The same project, or its own copy |
| [Project instructions and skills](../everyday-use/instructions-and-skills.md) | Yes | Yes |
| Another model | Yes | No |
| Can start agents | Yes, one level down | No |

## Follow and correct them

The **Agents** panel shows what each one does, and `/agents` does in the terminal. You don't write to them directly: tell the main agent, and it passes the correction on. When you [stop the turn](../everyday-use/steer-and-ask.md), its workers stop too.

## Limits

| Limit | Default | Change it with |
| --- | --- | --- |
| Agents started per request, all levels together | 8 | `OCTAVE_MAX_CHILDREN` |
| Agents running at once | 10 | `OCTAVE_MAX_CONCURRENT_CHILDREN` |
| Levels below the main agent | 2 | `octave --max-depth 1` |
| Size of a variable copied to a fork | 16 MiB | Fixed |

A new message from you starts the count of eight again. To keep everything in the main agent, start with `octave --subagents off`. [Settings and environment variables](../configuration/settings.md) says where to put the variables.

> [!IMPORTANT]
> Every worker and fork makes its own model calls. They count toward your quota or your bill, and Octave sets no overall cap. Say how many you want when it matters: "one reviewer, no more".

## Next

- [Compare two fixes](../use-cases/two-fixes.md)
- [Review changes](../everyday-use/review-changes.md)
- [Python API](../reference/python-api.md)
