---
title: Slash commands and shortcuts
description: Every slash command and every key of the terminal and of the app, and where each one works.
---

Type a slash command in the message field and press Enter. Octave runs it: it is not sent to the agent as a message. In both places, typing `/` lists the commands, and Tab completes the one you choose.

Only `/compact`, `/context`, `/advisor` and `/help` exist in the terminal and in the app.

## Commands in the terminal

| Command | Argument | What it does | Where |
| --- | --- | --- | --- |
| `/help` | | Shows the keys and the commands | Everywhere |
| `/sessions` | | Lists your sessions, to open, rename, close, archive or restore one | `octave` |
| `/new` | `[folder]` | Starts another session, here or in another folder. In `octave --chat`, starts over with a fresh Python and takes no folder. | `octave`, `octave --chat` |
| `/bots` | | Lists your [bots](../bots/talk-to-a-bot.md), to talk to them, create them and answer their requests | `octave` |
| `/model` | `[provider/model]` | Chooses the model, between two turns | Everywhere |
| `/effort` | `[level]` | Chooses the reasoning effort, between two turns: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, if the model has it | Everywhere |
| `/cells` | `[number]` | Opens the cells, or one of them | Everywhere |
| `/agents` | | Opens the list of agents | Everywhere |
| `/vars` | `[name]` | Opens the [Python variables](../how-it-works/python-session.md), or one of them. During a turn, shows the last known list, if there is one. | Everywhere |
| `/context` | | Shows the room left in the [context](../how-it-works/context.md), the tokens used and your provider's limits | Everywhere |
| `/lots` | | Shows the tasks, messages and schedules shared by a [team](../use-cases/team-of-agents.md) | Everywhere |
| `/branches` | | Lists the [changes of isolated forks](../everyday-use/review-changes.md), to read, merge or discard | Everywhere |
| `/compact` | `[instructions]` | Asks for a [summary of the conversation](../how-it-works/context.md) at the next model call. `/compact status` only shows how full the context is. | Everywhere |
| `/login` | `[provider]` | [Connects a provider](../configuration/providers.md) | Everywhere |
| `/logout` | `[provider]` | Disconnects a provider | Everywhere |
| `/advisor` | `[provider/model]` | Chooses the model that agents consult, between two turns. `/advisor off` removes it. | Everywhere |
| `/session` | | Shows the session's identifier, its model and its last save | Everywhere |
| `/skills` | | Lists the [skills](../everyday-use/instructions-and-skills.md) the agent can load | `octave --chat` |
| `/settings` | `[name value]` | Changes the display, for this run only | Everywhere |
| `/copy` | | Copies what is selected in the cells | Everywhere |
| `/steer` | `text` | [Steers the current turn](../everyday-use/steer-and-ask.md), like Enter during a turn. Works while a question is open. | Everywhere |
| `/answer` | `q1 text` | Answers a question of the agent, by its number | Everywhere |
| `/agent` | `name` | Opens the thread of one agent. `/agent main` goes back. | Everywhere |
| `/chat` | | Closes the panel | Everywhere |
| `/exit` | | Leaves. The session keeps running, except in `octave --chat`. | Everywhere |
| `/quit` | | Same as `/exit` | Everywhere |

"Where" refers to the three ways to open the terminal:

- `octave` opens a session of the [background service](../how-it-works/sessions.md). This is the usual way.
- `octave --chat` runs a session in this terminal only, without the service. Leaving ends it.
- `octave --attach` joins an engine that is already running. `/sessions`, `/new` and `/bots` are not available there.

> [!IMPORTANT]
> `/compact` calls the model to write the summary. It counts on your quota or your bill.

## Commands in the app

| Command | Argument | What it does | Where |
| --- | --- | --- | --- |
| `/compact` | `[instructions]` | Asks for a [summary of the conversation](../how-it-works/context.md) at the next model call. `/compact status` opens the context panel instead. | App and terminal |
| `/context` | | Shows what the main agent sends to the model | App and terminal |
| `/advisor` | `[provider/model]` | Shows the model that agents consult, or changes it between two turns. `/advisor off` removes it. | App and terminal |
| `/help` | | Lists the commands | App and terminal |
| `/btw` | `[question]` | Opens a [side chat](../everyday-use/steer-and-ask.md#ask-something-aside) with a copy of the conversation. Each answer calls the model. | App only |

They work in an open session and in the conversation with a bot. In a past session, resume it first. Attached files can't go with a command.

An unknown command is not sent. Octave says so and offers **Send as a message**. A path such as `/usr/bin` is always an ordinary message.

What the terminal does with other commands, the app does with buttons: see [The app](../everyday-use/app.md).

## Display settings of the terminal

`/settings` opens a menu. You can also give the value directly, for example `/settings theme light`.

| Setting | Values |
| --- | --- |
| `theme` | `auto`, `dark`, `light` |
| `symbols` | `dots`, `plain` (ASCII only) |
| `motion` | `on`, `off` |
| `tools` | `on`, `off`: the time taken by each cell |
| `cells` | `expanded` opens the **Cells** panel, `compact` closes the panel. Not in the menu. |

To keep a choice from one run to the next, set `OCTAVE_THEME`, `OCTAVE_ASCII` or `NO_COLOR`: see [Settings and environment variables](../configuration/settings.md).

## Commands without a screen

When the input or the output is redirected, `octave` shows no screen and reads one message per line. These commands still work: `/help`, `/model`, `/effort`, `/advisor`, `/cells`, `/vars`, `/compact`, `/new`, `/skills`, `/logout` and `/exit`.

## Keys in the terminal

The last line of the screen shows the useful ones. **F1** shows the main ones without losing what you typed.

### Write and steer

| Key | What it does |
| --- | --- |
| Enter | Sends, or steers the turn in progress. While a question is open, answers it. |
| Alt+Enter, Ctrl+J | New line. Shift+Enter works too, if your terminal passes it on. |
| ↑ at the start of the field | Brings back your previous message. ↓ returns to your draft. |
| ↑ ↓ then Enter, field empty | Answers a question that has options |
| Ctrl+C | Stops the turn. Twice when nothing runs, leaves. |
| Ctrl+D, field empty | Leaves |

### Move around

| Key | What it does |
| --- | --- |
| Tab | Opens the panel or goes to it, then back to the message field |
| Shift+Tab | Next tab of the panel |
| Ctrl+G | Goes to a command, an agent or a cell by its name |
| Ctrl+O | Opens the last cell |
| Ctrl+T | Shows or hides the code of the last cell in the thread |
| PgUp, PgDn | Scrolls the panel if it has the focus, otherwise the thread |
| Ctrl+L, Ctrl+End | Goes to the latest messages |
| Esc | Closes the panel, then goes back to the main agent |
| F1 | Help |

### In a panel

| Key | What it does |
| --- | --- |
| ↑ ↓ | Chooses a cell, an agent, a variable or a branch |
| Enter | Opens an agent, a value or a diff. On a diff, asks whether to merge, discard or decide later. Refreshes **Context** and **Lots**. |
| ← → in **Cells** | Switches between the code, the output, the result, the error and what was sent to the agent |
| ← → in an open variable | Goes back up, or reads the next page |
| ← → elsewhere | Changes tab |
| Ctrl+Y in **Cells** | Copies what is shown |

### In a list or a dialog

| Key | What it does |
| --- | --- |
| Letters | Filters the list, if it has a **Filter** line |
| ↑ ↓, Enter | Chooses, confirms |
| Tab in `/sessions` and `/bots` | Shows what you can do with the selected line |
| Ctrl+O, Ctrl+Y while signing in | Opens the sign-in address in your browser, or copies it |
| Esc | Closes, or cancels the sign-in |

## Keys in the app

The app has no global shortcut for a new session or for the settings. The usual keys of your system (copy, paste, undo, zoom) are in the window's menus.

| Where | Key | What it does |
| --- | --- | --- |
| Message field | Enter | Sends, or steers the turn in progress. In a past session, resumes it and sends. |
| | Shift+Enter | New line |
| Command list | ↑ ↓ | Chooses |
| | Tab | Completes the command |
| | Enter | Runs it, or completes it if it takes an argument |
| | Esc | Closes the list |
| Side chat | Enter, Shift+Enter | Asks, new line |
| Model list | ↑ ↓, Enter | Chooses. Enter in the search field takes the first result. |
| Session in the sidebar | Shift+F10 or the Menu key | Opens its menu |
| | ↑ ↓, Home, End in the menu | Chooses an action |
| | Enter, Esc while renaming | Confirms, cancels |
| Recent folders | ↑ ↓, Enter | Chooses a folder. Enter in the filter takes the first one. |
| Session search | Esc | Clears the search, then closes it |
| Panel tabs | ← →, Home, End | Changes tab |
| Edge between two parts | ← →, Home, End | Resizes them |
| File editor | Cmd+S or Ctrl+S | Saves |
| | Esc | Cancels |
| Panel, menu, enlarged image | Esc | Closes |

## Next

- [The terminal](../everyday-use/terminal.md) and [the app](../everyday-use/app.md)
- [Steer, answer, ask aside](../everyday-use/steer-and-ask.md)
- [Command line](cli.md), for what you type before the screen opens
