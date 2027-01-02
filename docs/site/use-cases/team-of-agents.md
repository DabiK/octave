---
title: Run a team of agents
description: A developer and a reviewer work at the same time, take jobs from a shared board and write to each other.
---

Use this when a task has roles that should not be held by the same agent, such as writing the code and looking for what is wrong with it. Each worker has its own Python, its own context and, if you want, its own model.

For one short, separate task, a single worker is enough. A team is worth it when the workers need each other's results before the end.

## Ask for it

```prompt
Fix the login with a team of two: dev, on openai/gpt-6.2-sol, fixes login.js. reviewer, on openai/gpt-6.3-astra, looks for missing tests. Give them a shared board with one job each, and let them write to each other.
```

You choose the roles, the names and the models. Any model you have connected works.

## What the agent runs

Your agent is the **main agent**. It writes the board, starts the workers and waits. You do not type any of this.

The board is a list of jobs that everyone can see.

```python
await shared.lots.create("jobs", {
    "fix": {"title": "Give the connection back"},
    "review": {"title": "Look for missing tests"},
})
```

Then come the workers. `team_brief` puts them in the same team, with one sentence they all read. `access` says what they may do with the board.

```python
in_team = dict(team_brief="Fix login", access={"jobs": "write"})

dev = await task.spawn(
    "Take the job `fix` and fix login.js. Tell reviewer when it is ready.",
    name="dev", model="openai/gpt-6.2-sol", **in_team)
reviewer = await task.spawn(
    "Take the job `review`. Read what dev changes and tell dev what is missing.",
    name="reviewer", model="openai/gpt-6.3-astra", **in_team)
```

### Inside dev

From here, each worker writes its own code. `dev` first reserves its job, so nobody else starts it. If someone took it a moment earlier, this cell fails and `dev` picks another one.

```python
async with shared.lots("jobs", "fix") as jobs:
    jobs.reserve("fix")
```

It edits `login.js`, then writes to its colleague.

```python
ids = {mate["name"]: mate["id"] for mate in await team.roster()}
await team.send(ids["reviewer"], "Refused logins now give their connection back.")
```

### Inside reviewer

`reviewer` reads its messages, looks at the change and answers.

```python
for message in await team.messages(unread=True):
    print(message["text"])

await team.send(message["from"], "No test covers a database error.")
```

```output
Refused logins now give their connection back.
```

The message goes straight to `dev`, which adds the test. The main agent is not in the middle, and its context does not fill up with the discussion.

### Back in the main agent

```python
for report in await task.wait([dev, reviewer]):
    print(report.name, "·", report.status, "·", report.artifact)
```

```output
dev · done · Login fixed, one test added.
reviewer · done · Nothing left to fix.
```

## What you see

![The Lots panel of the app. Two jobs, fix and review, are reserved by dev and reviewer. Below, dev says that refused logins give their connection back, and reviewer answers that no test covers a database error.](../images/agents-dark.webp "The board and the messages, in the Lots panel.")

- The **Lots** panel shows the board, who holds each job, and the messages.
- The **Agents** panel shows each worker, its model and its cells. Open one to read its conversation.

In the terminal, type `/lots` and `/agents`.

You can step in while they work: write to the main agent, and ask it to tell a worker. See [Steer and ask](../everyday-use/steer-and-ask.md).

## Make it yours

Add a role:

```prompt
Add a third worker, tester, who tries to break the login with odd inputs and reports to dev.
```

Use more workers than roles:

```prompt
Put one job per file of src/ on a board. Start three workers. Each one takes a free job, migrates the file to TypeScript, and takes the next one until none is left.
```

Keep the writers apart:

```prompt
Only dev may change files. reviewer reads and writes messages, nothing else.
```

That last one is an instruction, which a model can get wrong. To make it a rule, use the [subagent sandbox](../configuration/sandbox.md).

## Limits

- **Every worker costs calls.** Two agents talking to each other spend more than one agent working alone. Your [limits](../reference/limits-and-data.md) apply: eight workers and forks per message, ten at the same time.
- **They share the same files.** Two workers who edit one file can overwrite each other. Give each one its own files, or use [isolated forks](two-fixes.md).
- **Messages are short.** 1,024 characters each, 16 per worker and per turn. They reach only a colleague who is still running, and are read between two steps, not in the middle of one.
- **A worker does not know the conversation.** It sees its mission, your latest message and the instructions of the project. The rest of what it must know has to be in the mission, the brief or the board.
- **A team lasts one turn.** The workers are gone when the turn ends. For a colleague who stays, [create a bot](../bots/create-a-bot.md).

## Next

- [Workers, forks and teams](../how-it-works/agents.md): how agents are started, and what each one knows
- [Compare two fixes](two-fixes.md): the same mission tried in two ways
- [From ticket to merge](ticket-to-merge.md): write the whole path as a workflow
