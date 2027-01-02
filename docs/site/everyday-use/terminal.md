---
title: The terminal
description: The same sessions as in the app, on a screen you drive from the keyboard. It works on your machine and over SSH.
---

You write in plain words, the agent writes and runs Python, and the screen shows each program it runs.

## Open it on a project

```sh
cd ~/shop
octave
```

You get back the folder's latest open session, unless another window shows it. Otherwise a new session starts, and asks "What would you like to do?".

If no model is connected yet, type `/login`. It offers the same choices as the app: see [Connect a model](../start-here/connect-a-model.md).

## Send a message and follow the turn

1. Type your message and press Enter. Alt+Enter starts a new line.

   ```prompt
   Login is failing. Find and fix the bug.
   ```

2. Read the thread from top to bottom.

![The terminal during a turn. Two cells found the cause, the worker dev fixed it, and the worker reviewer is reading the diff.](../images/terminal-dark.webp "An example turn. The code of cell 3 is unfolded with Ctrl+T.")

- **Cell** is one program the agent ran, with up to three lines of its output.
- **Delegated to dev** means that [another agent](../how-it-works/agents.md) started. Each one calls a model, on your quota or your bill.
- **Waiting for reviewer** is what happens now.
- The border of the message field shows the model, the effort and how full [the context](../how-it-works/context.md) is.
- The last line lists the keys that work at this moment.

You can write during the turn: Enter then [steers the agent](steer-and-ask.md). **Ctrl+C** stops the turn and keeps the conversation and the variables.

If the agent asks you something, the question appears in the message field. Choose with ↑ and ↓ then Enter, or write your own answer. To steer instead, start with `/steer`.

## Look inside with the panels

1. Press **Tab**. A panel opens beside the thread, or over it if the terminal has fewer than 100 columns.
2. Press **Shift+Tab** to go to the next tab.
3. Choose with ↑ and ↓. Enter opens an agent, a variable or a diff.
4. Press **Tab** to go back to the message field, or **Esc** to close the panel.

| Tab | What you can do there |
| --- | --- |
| **Cells** | Read a cell's code, output, result or error. ← and → switch between them. Long texts are cut. |
| **Agents** | See who works on what. Enter opens the agent's thread, Esc brings you back. |
| **Vars** | Between two turns, see [the variables the agent keeps](../how-it-works/python-session.md). Enter opens a value. |
| **Context** | See the room left, the tokens used and your provider's limits. |

`/branches` adds a tab for the [changes of isolated forks](review-changes.md), and `/lots` one for the tasks a [team](../use-cases/team-of-agents.md) shares.

Letters you type always go to the message field, and your message always goes to the main agent, even when you are reading a worker's thread. The mouse works too: scroll, or click a tab, an agent or a cell.

> [!TIP]
> **Ctrl+G** goes anywhere. Type part of the name of a command, an agent or a cell, then press Enter.

## Find another session

1. Type `/sessions`. The list shows your recent sessions and every open one, from the terminal and from the app.
2. Type a few letters to filter it.
3. Press Enter to open one. Press **Tab** instead to rename it, close it, archive it or move it to the Trash.

![The list of sessions, with one running, one open and three saved.](../images/terminal-sessions-dark.webp)

Switching interrupts nothing: a turn continues, and a started message waits for you. `/new` starts another session in the same folder, `/new ../billing` in another one.

To resume the folder's latest session from the shell:

```sh
octave --resume
```

[Sessions and the background service](../how-it-works/sessions.md) says what comes back.

## Talk to your bots

`/bots` lists [your bots](../bots/create-a-bot.md). Enter opens the conversation. **Tab** shows what waits for your answer, the notifications and the settings.

![The list of bots. Nova is ready, with one request waiting and two unread notifications.](../images/terminal-bots-dark.webp)

## Use it over SSH

The terminal needs no browser and no open port on the server. Connect, go to the project, and run `octave` there.

- **If the connection drops**, only the screen closes. Connect again, run `octave`, then `/sessions`. Some Linux servers also stop the service when you disconnect: run `octave service enable`, then `octave service restart`, to prevent it.
- **To sign in**, `/login` shows an address to open on your own computer. With ChatGPT, the last page cannot load there: copy its address and paste it into the terminal.
- **To copy a cell**, choose it with `/cells`, then type `/copy`. It reaches your computer's clipboard if your terminal allows it.

[Servers](../configuration/servers.md) explains how to install Octave there and start it at boot.

## Leave without stopping the work

Type `/exit`, or press **Ctrl+D** on an empty message field. The terminal tells you how to come back, for example:

```output
Session still running. Come back with: octave --resume 2ec4d88b
```

The turn goes on in the background, and [the app](app.md) shows it too.

> [!IMPORTANT]
> The machine must stay on and awake. To end the session for real, stop its turn with **Ctrl+C**, type `/sessions`, press **Tab** on it and choose **Close**. Octave saves it first.

The exception is `octave --chat`. It runs outside the background service, so leaving ends the session.

## Next

- [Commands and shortcuts](../reference/commands-and-shortcuts.md), the full list
- [Steer, answer, ask aside](steer-and-ask.md)
- [Command line](../reference/cli.md), for `octave` and its options
