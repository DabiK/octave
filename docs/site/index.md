---
title: What is Octave?
description: Octave is a coding agent with one tool, a live Python session. It writes the workflow your task needs, then runs it.
---

Most coding agents have a list of tools: read a file, run a command, edit a line. They call one, read the result, then pick the next.

Octave gives its agent **a Python session that stays alive**. In it, the agent reads files, runs commands, starts other agents and checks their work. It can do all of that in one program, with loops, conditions and functions it wrote for your task.

![The Octave app. The agent counted the login errors, tried two fixes in two forks, merged the one that passes its tests and asked for a review.](images/app-dark.webp "One bug in the app: two fixes tried side by side, the good one merged, then reviewed.")

## What you can do with it

- **Hand over a task.** Describe a bug or a feature. The agent explores, edits and runs your tests.
- **Compare several fixes.** Each one is tried by a fork of the agent, in its own copy of the project. See [Compare two fixes](use-cases/two-fixes.md).
- **Keep an agent around.** A bot remembers, wakes up on a schedule and writes to you. See [Create your first bot](bots/create-a-bot.md).

You use it from [the app](everyday-use/app.md) or from [the terminal](everyday-use/terminal.md). Both open the same sessions.

## Who writes what

You write in plain words. The agent writes Python. You send this:

```prompt
Fix the login bug. Try two approaches, keep the one that passes the tests.
```

The agent can answer with a cell like this one:

```python
fixes = {"bigger": "Make the pool bigger.",
         "give_back": "Always give the connection back."}
forks = [await task.fork(fix, name=name, workspace="isolated")
         for name, fix in fixes.items()]
await task.wait(forks)
```

The two forks work at the same time, each in its own copy. When both are done, the agent reads their results and merges the good one in the next cell. `forks` is still there, because the Python session is:

```python
await task.merge(forks[1])
```

> [!NOTE]
> In these docs, **You ask** is a message you can send. **The agent runs** is code the agent writes: you never have to type it. **Terminal** is for you.

## The words to know

| Term | Meaning |
| --- | --- |
| Session | One conversation, with its own Python |
| Cell | One program the agent runs in that Python |
| Variable | A value the agent keeps in Python from one message to the next |
| Worker | Another agent, started for one task, with a fresh Python and only the instructions it was given |
| Fork | A copy of the agent, with its conversation and its variables |
| Compaction | A summary that replaces old messages when the conversation gets long |
| Bot | An agent that stays, with a memory, a schedule and ways to reach you |

[One tool: the Python session](how-it-works/python-session.md) and [Workers, forks and teams](how-it-works/agents.md) explain them one by one.

## What Octave is not

- **Not a model.** You connect one: a ChatGPT or GitHub Copilot subscription, an API key, or Ollama on your machine. The provider's quota or bill applies.
- **Not a sandbox.** Python and Bash run with your account's permissions. Workers can run in a micro-VM, the main agent cannot. Read [What Octave can access](start-here/what-octave-can-access.md).
- **Not a hosted service.** Sessions and bots run on your machine, or on a [server](configuration/servers.md) you own. A bot needs that machine to be on.
- **Not a fixed workflow.** There is no built-in plan, review or retry step. You ask for the ones you want, and the agent writes them.

## Where to go next

1. [Install Octave](start-here/install.md) on macOS, Linux or Windows.
2. [Connect a model](start-here/connect-a-model.md).
3. Follow [your first session](start-here/first-session.md), from a question to a reviewed change.

Once Octave is installed, this opens the app on the project you are in:

```sh
octave --gui
```
