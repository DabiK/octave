---
title: "One tool: the Python session"
description: How the agent works through a live Python, what stays there between messages, and what the model sees of it.
---

Octave gives its agent a single tool: a Python session that stays alive. To read a file, run your tests or start another agent, the agent writes Python and runs it. You never have to write any.

Think of a notebook kept by the agent. Each program it runs is a **cell**. What a cell loads or defines is still there for the next one, and for your next message.

## Variables stay

Say the login of your shop has been failing since 17:00.

```prompt
Login has been failing since 17:00. Look in server.log.
```

```python
from pathlib import Path

logs = Path("server.log").read_text().splitlines()
errors = [line for line in logs if "/login" in line and " 500 " in line]
print(len(logs), len(errors))
print(errors[:3])
```

The whole log is now in `logs`. Ask a second question and the agent starts from there. It has no file to open again.

```prompt
Is it the same error every time?
```

```python
from collections import Counter

Counter(line.split(" 500 ")[1] for line in errors).most_common(5)
```

## Functions pile up

The agent can keep a check as a function, then call it after each change.

```python
async def check():
    run = await bash("npm test")
    return run.exit_code == 0, run.output[-1500:]

await check()
```

The agent now has a tool made for this bug, and can use it for the rest of the session. [Forks](agents.md) get a copy of it too.

## What the model sees

The model does not see Python's memory. It sees two things:

- **the code** it wrote;
- **a preview of the output**: what the cell prints, its last value and its errors. By default, 4,096 characters per cell. When the output is longer, the model gets the start and the end.

Everything else stays in Python. In the first cell above, the model reads two counts and three lines. The rest of the log never reaches the conversation.

This is why the agent can work on large files, and why [context](context.md) fills more slowly when it prints little.

> [!NOTE]
> What the agent prints goes to your model provider, like the rest of the conversation. The content of a variable does not, unless the agent prints it or passes it to another agent.

## Look inside

In the app, the **Variables** panel lists names, types, sizes and a preview. The **Cells** panel shows each cell with its code and output. Opening them makes no model call.

![The Variables panel, with the name, type, size and preview of each variable in the agent's Python.](../images/variables-dark.webp "The agent's Python, as you see it in the app.")

In the terminal, use `/vars` and `/cells`.

## Long cells go to the background

A cell runs for 30 seconds before the agent gets control back. If it is not finished, it continues in the background. The agent does something else, or answers you, then reads the result.

```python
await repl.wait("cell-3")
```

In the app, a **Background** button appears on a cell after ten seconds, if you don't want to wait for the rest.

For a server or a long test run, the agent can start a process it follows from cell to cell:

```python
tests = await process.start("npm test")
```

## Ready without import

The standard library is there, and your project's own Python modules can be imported. Octave adds a few names of its own. The most used are:

| Name | What the agent does with it |
| --- | --- |
| `bash`, `process` | Run a command, follow a long one |
| `task` | Start [workers and forks](agents.md) |
| `shared`, `team` | Share data and messages between agents |
| `web` | Search the web, read a page |
| `user` | [Ask you a question](../everyday-use/steer-and-ask.md) during its work |
| `ui` | Draw [a page](../use-cases/live-page.md) from its variables |
| `schedule` | Wake up later |
| `decide` | Ask a small decision model. Needs its own access, usually an API key. |
| `compaction` | [Summarize the conversation](context.md) |

The [Python API](../reference/python-api.md) lists them all, with their signatures. Some exist only for the main agent, or once you have turned them on.

> [!IMPORTANT]
> This Python runs on your machine with your account's permissions, like a script you would start yourself. See [What Octave can access](../start-here/what-octave-can-access.md).

## What is saved

Octave saves the variables and functions while the agent works and at the end of each turn. They come back when you [resume the session](sessions.md), with exceptions:

- names that start with `_`;
- a variable over 16 MiB, or whatever goes past 256 MiB in total;
- what cannot be copied, such as an open connection or a running process.

Files changed on disk are not part of this. They are in your project, as usual.

## Next

- [Sessions and the background service](sessions.md)
- [Workers, forks and teams](agents.md)
- [Your first session](../start-here/first-session.md)
