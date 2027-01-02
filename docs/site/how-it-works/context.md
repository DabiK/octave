---
title: Context and compaction
description: What fills the model's context, how Octave summarizes a long session, and what survives.
---

A model can only read so much at once: its **context window**. Each call sends the conversation again, and it grows with every message and every cell.

When it gets close to the limit, Octave replaces the older part with a summary. This is **compaction**. The session goes on, and the agent's Python is not touched.

## What fills it

- Octave's instructions and those of your project, such as `AGENTS.md`;
- your messages, and the agent's answers and reasoning;
- the code of each cell, and the part of its output that the model sees.

The content of a variable takes no room. In the login story, `server.log` is in Python. The context holds the counts and the few lines the agent printed.

## Read the gauge

The gauge in the message box shows how full the context is. Click it, or type `/context`, to open the **Context** panel: it breaks the total down, from **System prompt** to **Free space**. Some figures come from the provider, others are estimates, and the panel says which.

![The Context panel, with the share of each kind of content, the free space and the automatic compaction mark.](../images/context-dark.webp "What the model reads at each call.")

`/context` works in the terminal too.

## Automatic compaction

Two thresholds apply by default:

- **at 60%**, the agent is told how full the context is. It can choose a good moment, for example once the bug is found and before the fix;
- **at 85%** at the latest, Octave compacts without waiting.

Workers and forks compact their own context too, without the notice at 60%.

> [!NOTE]
> Writing the summary takes one more call to your current model. It counts toward your quota or your bill.

## Ask for it yourself

```text
/compact
```

Add what matters to you, and the summary will give it priority:

```text
/compact Keep the login bug, the two fixes we tried and the failing tests.
```

It runs at the next model call. If nothing is in progress, that is before the reply to your next message. The conversation then shows a line with the size before and after.

A good moment is when you change subject in a session whose variables you want to keep. If you need nothing from it, start a new session instead.

## When the agent does it

The agent has the same command in Python:

```python
await compaction.compact("Keep the login bug and its fix.")
```

You can ask for it in a sentence: "Once the fix is merged, compact and keep only the open questions."

## What survives

| Kept | May be lost |
| --- | --- |
| All variables and functions, unchanged | Details of older messages |
| Project instructions | Exact output of older cells |
| Your first and latest requests | Why an idea was dropped, if the summary leaves it out |
| The most recent exchanges | |
| A summary of the rest, and the list of Python names | |

The originals stay on your disk, in the session's folder. The main agent can read them again if it needs a detail. The earlier messages stay visible in the app.

If a fact must not be lost, have it written somewhere other than the conversation: in a variable, in a file, or in [`AGENTS.md`](../everyday-use/instructions-and-skills.md) if it is a rule of the project.

If the summary fails, the previous context stays in place.

## Change the window and the threshold

For the current session, between two turns, use the **Context** panel:

- **Context window** sets how much the model may read: the model's default, its maximum, or a number of tokens;
- **Auto-compact at** sets the threshold, as a percentage or a number of tokens.

For future sessions, the same two choices are in **Settings → Model, effort and context**.

A larger window delays the summary. Each call may then send more, which can make it slower and use more quota.

To turn compaction off for a session, start it with `octave --compaction off`. Calls then fail once the window is full.

## Next

- [One tool: the Python session](python-session.md)
- [Settings and environment variables](../configuration/settings.md)
- [Slash commands and shortcuts](../reference/commands-and-shortcuts.md)
