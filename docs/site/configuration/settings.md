---
title: Settings and environment variables
description: What each section of the settings changes and when it takes effect, which setting wins, and the environment variables you may need.
---

Most people only need the **Settings** page of the app, which opens from the bottom of the sidebar. Environment variables do the same for a few settings, and give access to others that have no button.

Your choices are saved on your machine and apply to all your projects: most in `~/.harness`, worker models in `~/.octave/routing.json`.

## The Settings page

| Section | What it changes | When it takes effect |
| --- | --- | --- |
| **Setup** | Shows what works and what is missing, with one button to fix it | Depends on the button |
| **Providers** | Connects or disconnects a [provider](providers.md) | Now |
| **Model, effort and context** | The model, effort, [advisor](providers.md#the-advisor) and context that new sessions start with | Next session |
| **Worker models** | The models Octave may [pick for workers](providers.md#let-octave-choose-worker-models) | Next worker, in every session |
| **Discover** | Turns the [local tool search](discover.md) on or off | New and resumed sessions |
| **Subagent sandbox** | Whether workers run in a [micro-VM](sandbox.md) | Next session |
| **Servers** | The [servers](servers.md) this app can use | Now |
| **Appearance** | System, light or dark theme, for this app | Now |
| **Updates** | Installs a new version of Octave | After a restart |

Start with **Setup**. It lists five capabilities. Only the first is required: running the agent and its workers.

![The Setup section. Octave is ready to use and two optional capabilities are off: typed decisions, which need an OpenCode Go key, and the tool search, which needs Ollama.](../images/settings-setup-dark.webp)

### Change the session you are in

**Model, effort and context** sets the defaults for future sessions. For the current one, use the model and effort menus under the message field, and the [Context panel](../how-it-works/context.md).

![The Model, effort and context section. The default model is gpt-6.2-sol at High effort. Below, the context window and the automatic compaction threshold for future sessions.](../images/settings-model-dark.webp "The label Global means all your projects.")

- **Context window** is how much of the conversation the model can read at once. A larger one can cost more and answer more slowly.
- **Auto-compact at** is how full it gets before Octave [summarizes the conversation](../how-it-works/context.md). The summary is a model call too.

## Which setting wins

The same setting can come from several places. Octave takes the first one it finds.

| | Model | Effort | Worker sandbox | Retries |
| --- | --- | --- | --- | --- |
| 1. Launch option | `--model` | `--effort` | None | `--model-retries` |
| 2. Variable | `PI_MODEL` | None | `OCTAVE_CHILD_SANDBOX` | `OCTAVE_MODEL_RETRIES` |
| 3. Resumed session | Its model | Its effort | None | None |
| 4. Saved choice | **Default model** | **Default effort** | **Default sandbox** | None in the app |
| 5. Octave's default | `opencode-go/deepseek-v4.1-flash` | Medium | No sandbox | 3 |

The model you choose on the **New session** screen counts as a launch option.

A single request, such as `octave "Run the tests"`, does not read your saved choices. Set its model with `PI_MODEL`: `--model` and `--effort` are refused there.

## The .env.local file

Put your variables in a file named `.env.local`, **in the folder where you installed Octave**. Octave never reads the `.env.local` of your project.

```dotenv title=".env.local"
OPENROUTER_API_KEY=your-key
OCTAVE_MODEL_RETRIES=5
```

Sessions you start afterwards use it. A session that is already open does not change.

If the same variable is set in your shell, the shell wins. When you open the app from the Dock or a menu, it does not see your shell's variables, so prefer the file.

> [!WARNING]
> Octave's folder contains an `.env.example` file. Do not copy it whole: it sets `PI_MODEL`, which then wins over your **Default model** and over the model of the sessions you resume. Copy only the lines you need.

## Environment variables

### Models and keys

Each provider has a variable for its key: see [All providers](providers.md#all-providers).

| Variable | Default | Effect |
| --- | --- | --- |
| `PI_MODEL` | None | The model of every session, as `provider/model` |
| `OCTAVE_MODEL_RETRIES` | `3` | New attempts after a passing error, from 0 to 10 |
| `OCTAVE_MODEL_RETRY_MAX_WAIT` | `60` | Longest wait between two attempts, in seconds |
| `OCTAVE_MODEL_TIMEOUT` | `1800` | Longest time for one model call, retries included, in seconds |
| `OCTAVE_MODEL_IDLE_TIMEOUT` | `900` | Longest silence from the provider during a call, in seconds |

### Limits

| Variable | Default | Effect |
| --- | --- | --- |
| `OCTAVE_MAX_CHILDREN` | `8` | Agents that one request can start, in total |
| `OCTAVE_MAX_CONCURRENT_CHILDREN` | `10` | Agents that can run at the same time |
| `HARNESS_TEAM_REMINDER_EVERY` | `5` | Model calls between two reminders of unread team messages. `0` turns them off |

Every agent uses your quota or your bill. Raise these limits with that in mind.

### Context

| Variable | Default | Effect |
| --- | --- | --- |
| `OCTAVE_COMPACTION_INVITE` | `60` | How full the context is, in percent, when the agent is invited to compact it |
| `OCTAVE_COMPACTION_NET` | `85` | How full it is when Octave compacts by itself, unless you chose another value in **Auto-compact at**. Must be above the first |

### Sandbox

| Variable | Default | Effect |
| --- | --- | --- |
| `OCTAVE_CHILD_SANDBOX` | None | `gondolin` runs workers in a [micro-VM](sandbox.md), `local` runs them without one |

### Ollama

| Variable | Default | Effect |
| --- | --- | --- |
| `OLLAMA_HOST` | `127.0.0.1:11434` | Where Ollama listens. Setting it also connects Ollama |
| `OCTAVE_OLLAMA_CONTEXT` | `65536` | Context to load, in tokens. At least 8192 |

### Folders

| Variable | Default | Effect |
| --- | --- | --- |
| `HARNESS_AUTH_DIR` | `~/.harness` | Where keys, sign-ins and settings are saved. An absolute path |
| `HARNESS_SESSION_LOG_DIR` | `.harness-state/sessions` | Where sessions are saved, from the project folder |
| `OCTAVE_BIN_DIR` | `~/.local/bin` | Where the installer puts the `octave` command |
| `OCTAVE_GIT_BASH` | Found automatically | Windows only: the full path of Git's `bin\bash.exe` |

Set the first three in your shell, not in `.env.local`. The background service and the installer do not look for them in that file.

### Display

| Variable | Default | Effect |
| --- | --- | --- |
| `OCTAVE_THEME` | Detected | `dark` or `light`, for the terminal |
| `OCTAVE_ASCII` | Detected | `1` replaces symbols with plain characters in the terminal |
| `NO_COLOR` | None | `1` removes colors in the terminal |
| `OCTAVE_WIDGETS` | On in the app | `off` stops the agent from showing [pages](../use-cases/live-page.md) |

The terminal reads the first three from your shell, not from `.env.local`.

See also the [command line](../reference/cli.md) for launch options and [Limits and data on disk](../reference/limits-and-data.md) for what Octave stores.
