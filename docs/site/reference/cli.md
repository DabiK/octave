---
title: Command line
description: Every octave command and option, by task, with the values they accept and their defaults.
---

`octave` opens a conversation in the current folder. Everything else is an option or a command behind it. Options can come in any order, and a request in quotes always comes last. `octave --help` prints the short version of this page.

Once the screen is open, you use [slash commands](commands-and-shortcuts.md) instead.

## Open a session

| Command | What it does |
| --- | --- |
| `octave` | Opens the terminal: the folder's latest open session that no other window shows, or a new one |
| `octave --gui` | The same in the desktop app. `--port N` sets the port of the page, from 0 to 65535, when the background service starts. |
| `octave --attach [DIR]` | Joins an engine that is already running, the latest of this folder by default. `DIR` is the folder of a session, in `.harness-state/sessions/`. |
| `octave --chat` | A session inside this terminal only, without the [background service](../how-it-works/sessions.md). Leaving ends it. |

```sh
cd ~/shop
octave
```

Two options exist only with `octave --chat`. `--debug` shows technical messages next to the conversation. `--chatgpt` uses only a signed-in ChatGPT account and reads no API key.

When the input or the output is redirected, `octave` reads one message per line, as `octave --chat` does.

## Session options

They work with `octave`, `octave --gui` and `octave --chat`. With any of them, except `--resume`, you get a new session.

| Option | Values | Default |
| --- | --- | --- |
| `--model` | `provider/model` | `PI_MODEL`, then the model of your [settings](../configuration/settings.md), then `opencode-go/deepseek-v4.1-flash` |
| `--effort` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, if the model has it | The effort of your settings, otherwise `medium` |
| `--compaction` | `on`, `off`: [summaries](../how-it-works/context.md) of a long conversation | `on` |
| `--subagents` | `on`, `off`: whether the agent may start [workers and forks](../how-it-works/agents.md) | `on` |
| `--max-depth` | `1`, `2`: with `2`, a worker may start workers too | `2` |
| `--model-retries` | `0` to `10`: new attempts after a network or provider failure | `3` |
| `--model-retry-max-wait` | `1` to `3600` seconds: longest wait between two attempts | `60` |

```sh
octave --model openai/gpt-6.3-astra --effort high
```

`octave --models` prints the models Octave knows for each provider. It makes no call, so it does not say which ones your account can use. See [Providers and models](../configuration/providers.md).

## Resume a session

| Option | What it does |
| --- | --- |
| `--resume` | Resumes the latest session of the folder |
| `--resume ID` | Resumes that one. The first characters are enough if only one session starts with them. |
| `--resume ID --here` | Continues here a session saved in another folder, for example after you moved the project |

```sh
octave --resume 2ec4d88b
```

A resumed session keeps its model and its effort, unless you give others. `PI_MODEL`, if it is set, also replaces its model. `--subagents`, `--max-depth` and `--compaction` cannot change: another value is refused. Resuming can run code saved in the session: resume only your own.

## Bots

`octave bots` is the same command as `octave bot`. A name with spaces needs no quotes.

| Command | What it does |
| --- | --- |
| `octave bot` | Lists your bots, their state and what waits for you |
| `octave bot create NAME` | Creates a bot and starts it. Options: `--folder PATH`, `--model provider/model`, `--effort LEVEL` |
| `octave bot open NAME` | Talks to it in this terminal |
| `octave bot start NAME` | Starts a stopped bot |
| `octave bot stop NAME` | Stops it. It keeps its memory, and nothing wakes it up. |
| `octave bot connect NAME [APP]` | Connects it to `telegram`, `slack` or `discord`: Telegram if you name none. WhatsApp is connected from the app, where you scan a code. |
| `octave bot disconnect NAME [APP]` | Disconnects it |
| `octave bot remove NAME` | Deletes it with its conversation, memory and goals. Asks first, unless you add `--yes`. |

```sh
octave bot create Nova --folder ~/shop
```

Apart from the list, these commands start the background service if needed. On Windows, `stop` and `disconnect` need it already running. See [Create your first bot](../bots/create-a-bot.md).

## Background service

| Command | What it does |
| --- | --- |
| `octave service` | Shows the service and its open sessions |
| `octave service start` | Starts it without a window |
| `octave service stop` | Saves and closes every session, then ends the service |
| `octave service stop ID` | Saves and closes one session. Give at least the first 4 characters. |
| `octave service restart` | Restarts it, for example after an update |
| `octave service enable` | Starts it on its own: at login on macOS and Windows, at boot on Linux. Off by default. |
| `octave service disable` | Cancels `enable`. A running service keeps running. |
| `octave service kill` | Last resort. Ends it without saving: sessions resume from their last save. |

```sh
octave service stop 2ec4d88b
```

`stop` and `restart` do nothing while a turn is running. Add `--force` to interrupt it.

## Move a session to a server

`octave move HOST [SESSION]` sends a session and its project to a machine you reach by SSH, where Octave is installed. `HOST` is a name from `~/.ssh/config`, or `user@server`. Without `SESSION`, it takes the folder's latest. An open session is saved and closed first, once you agree. One that is working is refused. This command does not run on Windows.

| Option | What it does |
| --- | --- |
| `--to FOLDER` | Folder on the server. By default, the project name in your home folder there. |
| `--with PATH` | Also sends a file or folder that Git ignores, such as `.env`. Repeat it for several. |
| `--yes` | Does not ask for confirmation, closing the session included. Required when there is no terminal to answer in. |

```sh
octave move my-server 2ec4d88b --to shop
```

Files that Git ignores stay behind unless you name them. Your local copy is not changed. See [Servers](../configuration/servers.md).

## Plugins

| Command | What it does |
| --- | --- |
| `octave plugins` | Lists your plugins, their state and how many functions are on |
| `octave plugins add SERVER` | Adds a plugin from a web address, a command such as `npx PACKAGE`, or an `mcp.json` file |
| `octave plugins remove ID` | Asks, then stops the plugin and deletes its settings and keys |

```sh
octave plugins add npx chrome-devtools-mcp@latest
```

`add` shows what it will contact or install, and asks first. It then asks for the values, the sign-in or the key the plugin needs. Every session on this computer gets the functions that only read. Those that can change something stay off until you turn them on in the app. If something fails, nothing is kept.

Run `add` and `remove` yourself, in a terminal: they refuse to run without one, or inside a session. See [Plugins and MCP](../configuration/plugins.md).

### Call a plugin from a script

These commands use the plugins you allowed for one conversation, and need the background service running. Set `HARNESS_AUTH_DIR` to your [profile folder](limits-and-data.md), then one of these two: `OCTAVE_PLUGIN_SESSION`, the full identifier of a session, or `OCTAVE_PLUGIN_BOT`, the identifier of a bot, which is the name of its folder in `bots/`. The agent does not use them: it has [`plugins`](python-api.md#what-you-turn-on).

| Command | What it does |
| --- | --- |
| `octave plugins list` | Lists the plugins allowed there |
| `octave plugins ID tools` | Lists the tools of a plugin |
| `octave plugins ID TOOL --help` | Shows the arguments of a tool |
| `octave plugins ID TOOL --query TEXT` | Runs the tool. Each tool has its own arguments. |

```sh
HARNESS_AUTH_DIR=~/.harness OCTAVE_PLUGIN_SESSION=2ec4d88b-5b1e-4c0a-9d57-0f6a4f0c1b2e octave plugins list
```

## Update and check

| Command | What it does |
| --- | --- |
| `octave update` | Installs the latest version of Octave, adds what is missing, then prints a report |
| `octave doctor` | Prints the same report and installs nothing. Ends with code 1 if something required is missing. |

```sh
octave doctor
```

Both accept `--skip-gondolin`, `--skip-chromium` and `--skip-desktop`, to leave out the micro-VM, the browser or the app window this time. In a clone, `octave update` refuses to run if you changed Octave's own files.

A service that was already running keeps the previous version until `octave service restart`, or until you accept the switch that `octave` offers.

## Read the logs

These read local files. They call no model and resume nothing.

| Command | What it does |
| --- | --- |
| `octave --sessions` | Lists the sessions of the folder, with their state and start date |
| `octave --session UUID` | Prints one session as JSON: agents, models, usage, latest events. Give the full identifier. |
| `--worker NAME` | With `--session`, one agent only: its name, or `child:N` |
| `--tail N` | With `--session`, the number of events, from 0 to 1000. 30 by default. |

```sh
octave --session 2ec4d88b-5b1e-4c0a-9d57-0f6a4f0c1b2e --worker dev --tail 50
```

[Limits and data on disk](limits-and-data.md) says what a log contains.

## One request, then exit

```sh
octave "Run the tests and tell me which ones fail."
```

The answer goes to the standard output, so a script can use it. It calls your model, and the agent works with your account's permissions, without asking. You cannot resume such a session.

Choose the model with the `PI_MODEL` variable. Without it, Octave uses `opencode-go/deepseek-v4.1-flash`, not the model of your settings. `--model`, `--effort`, `--compaction` and `--resume` are refused here. `--subagents`, `--max-depth`, `--model-retries` and `--model-retry-max-wait` work, before the request.

```sh
PI_MODEL=openai/gpt-6.2-sol octave --subagents off "Summarize the changes since yesterday."
```

> [!WARNING]
> Octave takes words it does not know as a request. A typo in the name of a command, such as `servce` for `service`, starts a paid turn about that word.

## Run only the engine

`octave --serve` starts an engine on `127.0.0.1` with no screen, for a program of yours to connect to. The app does this for you.

| Option | What it does |
| --- | --- |
| `--port N` | The port. By default, a free one. |
| `--allow-origin URL` | Lets a web page from this address connect. Repeat it for several. |
| `--widgets on` | Lets the agent draw [pages](../use-cases/live-page.md). `off` by default here. |
| `--stop-with-stdin` | Stops the engine when its standard input closes |

```sh
octave --serve --port 4600
```

## Installer options

See [Install](../start-here/install.md) for the steps.

### macOS and Linux

| Option | What it does |
| --- | --- |
| `--skip-gondolin`, `--skip-chromium`, `--skip-desktop` | Leaves out the micro-VM, the browser or the app window. Kept for `octave update` and `octave doctor` until you run the installer again. |
| `--with-discovery` | Turns on [Discover](../configuration/discover.md) without asking |
| `--force` | Replaces an `octave` command that belongs to another copy |
| `--offline` | Writes the command only. Downloads nothing. |

```sh
scripts/install.sh --skip-desktop
```

`OCTAVE_BIN_DIR` sets where the command goes, `~/.local/bin` by default. `OCTAVE_NODE` sets the Node.js to use.

### Windows

| Option | What it does |
| --- | --- |
| `-InstallDir PATH` | The folder to install in. By default `%LOCALAPPDATA%\Octave\app`, or the copy of Octave that holds the script. |
| `-SkipChromium`, `-SkipDesktop` | Leaves out the browser or the app window |
| `-NoPath` | Does not add `octave` to your `PATH` |
| `-NoShortcut` | Does not add Octave to the Start menu |

```powershell
.\install.ps1 -SkipDesktop
```

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Refused or failed. The reason is printed. |
| 2 | `octave bot`, `service`, `move`, `update` or `doctor` received something it does not know |
| 130 | You interrupted it with Ctrl+C, or left `octave --chat` with `/quit` |
