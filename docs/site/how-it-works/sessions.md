---
title: Sessions and the background service
description: What a session holds, why it keeps running when you close the window, and how to resume or stop it.
---

A session is one conversation with its own Python, tied to one folder. Start Octave in `~/shop` and the agent works there, with the files, commands and instructions of that project.

Your windows don't hold the sessions. A **background service** on your machine does. The app and the terminal are two views of it.

## Close the window, the work goes on

Ask for a fix, close the app and go to lunch. The turn continues. The conversation and the variables are still there when you come back.

The same goes for the terminal. `/exit`, or **Ctrl+D** on an empty line, leaves the screen and not the session.

Both show the same sessions. You can start one in the terminal and open it in the app, even at the same time.

| You run | You get |
| --- | --- |
| `octave` | The folder's latest open session that no other window shows, or a new one |
| `octave --gui` | The same, in the app |
| `octave --model openai/gpt-6.2-sol` | A new session, because you gave an option |

To switch or start another one, use the sidebar and **New session** in the app, or `/sessions` and `/new` in the terminal.

> [!IMPORTANT]
> The machine must stay on and awake. To keep sessions running elsewhere, use [a server](../configuration/servers.md).

## Resume a closed session

A session stops when you close it, when the machine restarts and, on macOS, when you log out. Some Linux systems also stop it at logout, unless you ran `octave service enable`. Its last save remains in the project.

```sh
cd ~/shop
octave --resume
```

Without an identifier, this takes the folder's latest session. With one, it takes that session: `octave --resume 2ec4d88b`. The first characters are enough. If the session is still open, you join it.

In the app, choose a past session in the sidebar, then **Resume this session**, or send a message.

Did you move or rename the project? Its sessions moved with it, in `.harness-state`. Say that you want to continue here:

```sh
cd ~/new-shop
octave --resume 2ec4d88b --here
```

### What comes back

| Comes back | Does not |
| --- | --- |
| The conversation | Workers and forks |
| Saved variables and functions | Names that start with `_`, and [what could not be saved](python-session.md) |
| Pages drawn by the agent | Cells and commands that were running |
| Schedules | Shared spaces and lots of a team |
| Model, effort and context settings | Questions you had not answered |

The agent is told what is missing. Octave runs nothing again on its own, so a command that was cut off does not start twice. Your files stay as they are on disk: resuming is not an undo.

> [!WARNING]
> Resuming loads saved Python objects, which can run code. Resume only your own sessions, never one found in a project you downloaded.

## What stays running

Each open session keeps its Python in memory, with all its variables. A finished turn costs no model call, but the memory stays in use until you close the session. Octave does not close idle sessions for you.

You can have about eight sessions open at once. Past that, Octave asks you to close one. [Bots](../bots/create-a-bot.md) are counted apart.

See what is open, with the folder and activity of each session:

```sh
octave service
```

## Stop a session

- **In the app:** open the session's menu in the sidebar, then **Close session**. To close the one on screen, open another first.
- **In the terminal:** type `/sessions`, press **Tab** on the session, then choose **Close**.
- **From a shell:** `octave service stop 2ec4d88b`.

Octave saves the session, then frees its memory. You can resume it later.

## Stop everything

```sh
octave service stop
```

All sessions are saved and closed, and the service ends. If a turn is running, nothing stops: wait for it, or add `--force` to interrupt it. The app has the same action in its **Octave** menu (**File** on Linux and Windows): **Stop Background Service…**.

The next `octave` starts the service again. A few other commands help:

| Command | Effect |
| --- | --- |
| `octave service restart` | Restart it, for example after an update |
| `octave service enable` | Start it at login on macOS and Windows, or at boot on Linux, where it also reopens your sessions. Off by default. |
| `octave service kill` | Last resort. Ends it without saving: you resume from the last save. |

## Without the service

`octave --chat` runs a session inside your terminal only. The app doesn't show it, and leaving ends it. Its saves can be resumed in the same way.

## Next

- [The app](../everyday-use/app.md) and [the terminal](../everyday-use/terminal.md)
- [Long-running work](../use-cases/long-running-work.md)
- [Limits and data on disk](../reference/limits-and-data.md)
