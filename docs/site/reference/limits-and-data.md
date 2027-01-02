---
title: Limits and data on disk
description: The limits you may meet and where to change them, what Octave keeps on your disk, and how to read it or clean it up.
---

Octave limits how many agents start, how much text the model reads and how large a file can be. It sets no limit on what you spend: do that on your provider's site. Everything it saves stays on your machine, as files you can read and delete.

## Limits

"Fixed" means there is no setting for it.

| Limit | Value | Where to change it |
| --- | --- | --- |
| **Agents** | | |
| Workers and forks started by one request, at all levels | 8 | `OCTAVE_MAX_CHILDREN` |
| Workers and forks running at once in a session | 10 | `OCTAVE_MAX_CONCURRENT_CHILDREN` |
| Levels of workers | 2: a worker may start workers, and those may not | `--max-depth 1` |
| Length of a worker's name | 64 characters | Fixed |
| Checkpoints kept in a conversation | 8 | Fixed |
| **Cells and commands** | | |
| Time before a cell continues in the background | 30 seconds | The agent, for each cell |
| Total time of a cell | None | |
| Output of a cell shown to the model | 4,096 characters | The agent, for each cell, from 1,024 to 32,768 |
| Output of a cell that can be read again | 32,768 characters for each channel, last 64 cells | Fixed |
| Time of a `bash` command | 600 seconds | The agent, with `timeout=` |
| Output kept from a `bash` command | The first 512 KiB and the last 1,536 KiB | Fixed |
| Background commands kept in the list | 32 | Fixed |
| **Model calls** | | |
| New attempts after a passing failure | 3 | `--model-retries` or `OCTAVE_MODEL_RETRIES`, from 0 to 10 |
| Longest wait between two attempts | 60 seconds | `--model-retry-max-wait` or `OCTAVE_MODEL_RETRY_MAX_WAIT` |
| Total time of a call | 30 minutes | `OCTAVE_MODEL_TIMEOUT`, in seconds |
| Silence during a call | 15 minutes | `OCTAVE_MODEL_IDLE_TIMEOUT`, in seconds |
| Context used before Octave makes a [summary](../how-it-works/context.md) | 85 % | **Settings → Model, effort and context**, or `OCTAVE_COMPACTION_NET` |
| **Sessions** | | |
| Sessions open at once | 8 besides the first one, bots not included. The `octave` command can go over it. | Fixed |
| Saved variable | 16 MiB each, 256 MiB for the session | Fixed |
| Schedules of a session | 64, each with 4,096 characters | Fixed |
| Recent sessions and folders in the sidebar | 30 sessions, 24 folders | Fixed |
| [Servers](../configuration/servers.md) | 12 | Fixed |
| **Files in the app** | | |
| Attachments of a message | 8 files, 12 MiB in total | Fixed |
| File opened or saved in the file viewer | 1 MiB of UTF-8 text, 4 MiB for a picture | Fixed |
| [Pages](../use-cases/live-page.md) open in a session | 32, each with 240,000 characters | Fixed |
| **Bots** | | |
| Bots on a machine | 8 | Fixed |
| Sessions a bot keeps at work | 3 | The bot's settings, from 0 to 8 |
| Instructions of a bot | 8,000 characters | Fixed |
| Automations, open goals | 64, 32 | Fixed |
| One fact in its memory | 600 characters | Fixed |
| One message it sends | 8,000 characters | Fixed |
| [Files it sends](../bots/talk-to-a-bot.md#ask-for-a-file) | 5 at once, 5 MiB in total, with a caption of 1,024 characters. 50 files and 20 MiB waiting to leave | Fixed |
| [Hook](../bots/schedules-and-hooks.md) | 256 KiB for each call, 60 calls a minute, 50 events waiting | Fixed |
| Code that links a messaging account | 10 minutes, 5 tries | Ask for a new one |
| **Plugins** | | |
| [Plugins](../configuration/plugins.md) you add | 40, each with 256 functions | Fixed |
| Answer of a plugin | 200,000 characters of text, about 6 MiB of pictures | Fixed |
| Time of a call to a plugin | 60 seconds | `timeoutMs` in its `mcp.json`, from 500 to 300,000 milliseconds |

Variables go in your shell or in the `.env.local` file of Octave's folder: see [Settings and environment variables](../configuration/settings.md). Options are on the [Command line](cli.md) page.

## Where things are

### In your project

Octave creates one folder, `.harness-state`, in the folder where you opened the session.

| Path | Content |
| --- | --- |
| `.harness-state/sessions/<id>/session.json` | Who and when: identifier, folder, model, dates |
| `.harness-state/sessions/<id>/events.jsonl` | The log of the session |
| `.harness-state/sessions/<id>/resume/` | What is needed to resume: the whole conversation and the Python variables |
| `.harness-state/sessions/<id>/requests/` | Your requests and the agent's answers, in full. A resumed session writes them in the folder of the first one. |
| `.harness-state/sessions/<id>/compaction/` | The messages replaced by a summary |
| `.harness-state/workflows/` | Names and durations of the steps marked with `observe` |

`HARNESS_SESSION_LOG_DIR` puts the sessions somewhere else.

> [!IMPORTANT]
> Add `.harness-state/` to the `.gitignore` of your project. Octave does not do it, and the folder can contain private data.

### In your profile folder

This is `~/.harness`. `HARNESS_AUTH_DIR` moves it. Your account alone can open it.

| Path | Content |
| --- | --- |
| `auth.json` | Your sign-ins and the keys you added in Octave, **in clear** |
| `preferences.json` | Your settings |
| `dossiers.json`, `session-collections.json` | Recent folders, and the sessions you archived or moved to the trash |
| `serveurs.json` | Your servers |
| `service/` | The [background service](../how-it-works/sessions.md): its address and private token, the list of open sessions, and `service.log`, limited to 1 MiB, with steps and codes but no text of yours |
| `bots/<id>/` | One folder for each bot: memory, goals, conversations, files waiting to leave, and the tokens of its messaging accounts, **in clear** |
| `plugins/` | The [plugins](../configuration/plugins.md) you added, with their keys and sign-ins, encrypted, with the key in the keychain of macOS or Linux. The sign-in of the older Gmail search is in `plugins/access/`, **in clear**. |
| `google-client.json` | Your [Google app](../configuration/plugins.md#connect-gmail-drive-and-calendar), if you added one, **in clear**. |

### In Octave's own folder

| Path | Content |
| --- | --- |
| `.env.local` | The keys and variables you wrote there, **in clear** |
| `.harness-state/browsers/` | Chromium |
| `.harness-state/octave-install.json` | The parts you left out at installation |
| `.venv/` | Octave's Python |

### Elsewhere

- `~/.octave/` holds the models you allowed for workers (`routing.json`) and temporary folders, removed when a session ends.
- `~/.local/bin/octave` is the command itself.
- `~/.cache/gondolin/` holds the Linux image of the [micro-VM](../configuration/sandbox.md).
- Local models belong to Ollama, in Ollama's own folder.

## What a session log contains

The log helps you understand what happened. It is not a full copy of the conversation.

| In the log | Not in the log |
| --- | --- |
| The start of each message and of each cell's code, up to 4,096 characters | What the cells print |
| The mission and the result of each worker, shortened in the same way | The value of variables |
| Names of variables | The content of the pages drawn by the agent |
| Models, tokens, cost, durations, errors | The model's private reasoning |

Octave replaces the keys it knows, and text that looks like a key, with `[REDACTED]`. It cannot recognize every secret.

> [!WARNING]
> This masking covers the log only. Next to it, `resume/` and `requests/` keep the whole conversation and the variables, **in clear**. Before you share a session folder, treat it as if it held everything the agent saw.

## Read a log

```sh
cd ~/shop
octave --sessions
```

Each line gives the identifier, the state, the activity, the start date and the folder. Copy an identifier to see one session:

```sh
octave --session 2ec4d88b-5b1e-4c0a-9d57-0f6a4f0c1b2e --tail 50
```

You get JSON: the agents, their models and usage, the cells, the latest events. Neither command calls a model or resumes anything.

| State | Meaning |
| --- | --- |
| `active` | It is running |
| `finished` | It ended by itself, such as a single request once it is answered |
| `cancelled` | You closed or interrupted it. This is the usual state of a closed session. |
| `error` | It ended with an error |
| `stale` | No sign of life for a while |
| `crashed` | Its process is gone and nothing was closed |
| `log_error` | Octave could not write the whole log |

`events.jsonl` has one JSON object on each line, so any tool can read it.

## Clean up

Octave never deletes a session. **Archive** and **Delete** in the app only move it to another list, **Archived** or **Trash**. The files stay in the project.

To delete one for good:

1. Close it, in the app or with `octave service stop` and the start of its identifier.
2. Delete its folder in `.harness-state/sessions/`.

A session you resumed continues in a new folder and still relies on the previous ones. The `resumedFrom` line of `session.json` names the one before. Delete them together or not at all.

To forget everything about a project, close its sessions, then delete `.harness-state` in that project. Your own files are not in it.

For the rest:

- **A key or a sign-in**: `/logout` in the terminal, or **Settings → Providers**. Then delete the key on the provider's site too.
- **A bot**: remove it in the app or with `octave bot remove`. Its folder is deleted, with its memory.
- **Octave itself**: see [Install](../start-here/install.md).

> [!CAUTION]
> Do not delete `~/.harness` while Octave runs. Stop it first with `octave service stop`. You lose your sign-ins, your settings and your bots.
