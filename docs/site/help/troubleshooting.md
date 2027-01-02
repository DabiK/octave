---
title: Troubleshooting
description: Find the message or the behavior you see, and what to do about it.
---

Each heading below is something you can see. Search this page for a few words of your message. Parts that change, such as names and numbers, are written `…`.

Two commands answer many questions, and change nothing:

```sh
octave doctor
octave service
```

The first lists what is installed or missing. The second shows the background service and its open sessions.

## Install and update

### The shell does not find `octave`

Open a new terminal first. If it still fails, `~/.local/bin` is not in your `PATH`. Run [the installer](../start-here/install.md) again: it prints the line to add. On Windows, close and reopen PowerShell.

### Another program starts when you type `octave`

You have GNU Octave, which uses the same name. The installer says `… exists and was not written by this script (GNU Octave also uses this name).` or `Warning: another octave command comes first on PATH: …`. See [If you already have GNU Octave](../start-here/install.md#if-you-already-have-gnu-octave).

### `Node.js … is too old. Octave requires version 24 or later.`

Install Node.js 24 or later, then run the installer again. Do the same after you move or remove the Node.js that Octave was installed with. The command remembers its path.

### `uv not found.`

Install [uv](https://docs.astral.sh/uv/), open a new terminal, and run the installer again.

### `octave doctor` says **Missing**

Run the command written on that line, then `octave doctor` again. If you do not want that part, run the installer with the matching `--skip-…` option: see [Install less](../start-here/install.md#install-less).

### `Open a non-administrator PowerShell window and try again.`

On Windows, Octave's files must belong to your account. Close PowerShell and open it the normal way, without **Run as administrator**.

### `octave update` refuses to run

It changed nothing, and its message names the reason:

- `octave update requires main.` Octave's folder is on another branch. Run the `git` command it gives you.
- `Modified tracked files in …` You changed Octave's own files. Commit or stash them.
- `main has diverged from …` You have commits of your own on `main`. Reconcile the branches first.
- `An Octave update is already in progress.` Wait for it. If it was interrupted, remove the file named in the message.

### `The background service still runs the previous version of Octave.`

The update worked, but the old version is still running. Save the sessions and switch to the new one:

```sh
octave service restart
```

## Connection to a model

### `Access not configured for …`

The model of this session belongs to a provider you have not connected. [Connect it](../start-here/connect-a-model.md), or choose another model with the picker or `/model`. If nothing is connected, the app says **Connect a provider to send a message.**

### `Access denied for …`

The provider refused your login or your key. Connect again in **Settings → Providers** or with `/login`. If it still refuses, your account may not include that model: choose another one.

### `Ready (access unverified)`

This is not an error. You see it with `octave --chat`, or in the terminal you opened the app from. Octave has a login, but could not check in advance that the model accepts it. Send a message to find out.

### `Sign-in failed.` or `Login failed.`

- For ChatGPT, the sign-in page comes back to port 1455 of your machine. Close what uses that port and try again. If your browser is on another machine, paste the final address of the page into Octave.
- For GitHub Copilot, check that your GitHub account has Copilot.

### `The provider rejected the key. It was not saved.`

Copy the whole key again. For Claude, it must come from the Claude Console and be limited to one workspace. A subscription token does not work.

### A key in `.env.local` is ignored

Check four things:

- The file is in Octave's folder, not in your project.
- No login or key for that provider is saved in Octave: a saved one wins.
- The shell you started Octave from does not export a variable of the same name: it wins too.
- You opened a new session after the change.

### `Provider error …`

The words after it say what happened:

| Message | What to do |
| --- | --- |
| `rate limit` | Wait. If the message gives a time, try again after it. |
| `server error`, `timeout`, `network or stream interrupted` | The provider or your network failed. If the message says `Output started`, Octave did not try again: check what the agent already did, then ask it to continue. Otherwise, send your message again. |
| `access denied` | Connect again, or choose another model. |
| `quota or subscription exhausted` | Wait for your plan to renew, add credit, or use another provider. |
| `request rejected` | The model refused the request. Try another model. |
| `context too long` | Type `/compact`, then send a message. |
| `unclassified error` | Octave did not recognize the error and did not try again. Check the provider's status and what the agent already did, then send a message. |

Octave never moves to another provider by itself.

### `Ollama does not answer at …`

Start Ollama, then connect again. If it listens on another address, set `OLLAMA_HOST` in `.env.local`.

### `Ollama has no installed model that can call tools, which Octave needs.`

Download one from [Ollama's list of models with tools](https://ollama.com/search?c=tools).

## Sessions

### `Octave already has 8 sessions open.`

Close one from the sidebar, or stop it from a terminal. It is saved, and you can open it again.

```sh
octave service
octave service stop SESSION
```

Replace `SESSION` with an identifier from the first command.

### The agent seems stuck

Look at the running cell. It may be waiting for a test suite, a server or a worker. To stop, choose **Stop turn** in the app, or press **Ctrl+C** in the terminal. The session and its variables stay.

### `The turn ended before the agent read your steering message.`

Your message is back in the message box. Send it: it starts a new turn.

### `Output unavailable.`

You are reading a past session. Its log keeps the code of the cells, not what they printed. Resume the session and ask the agent to run the cell again.

### `This session is running a turn. Open it and …`

You tried to close a session that is working. Open it, stop it or let it finish, then try again.

### A session is not in the list

`octave` and `octave --resume` look at the sessions of the current folder. Go to the folder you used. In the app, check the archived sessions too. A session where you sent no message cannot be resumed.

### The terminal shows odd characters when you press a key

Octave's input or output goes through a pipe or a file. It then reads whole lines, not keys. Start it directly in a terminal window.

## The app

### `Electron requires a graphical display (DISPLAY or WAYLAND_DISPLAY).`

The machine has no screen, as on a server. Use `octave` in the terminal, or open it from the app on your own computer: see [Servers](../configuration/servers.md).

### `Electron window missing.` or `Electron window disabled.`

Run [the installer](../start-here/install.md) again without `--skip-desktop`.

### `Lost connection to the engine.`

The agent is still working. The app tries again by itself, and **Retry now** does it at once. The conversation then catches up.

### `The engine stopped: …`

Read the reason in the banner. The message suggests `npm run gui`: if you installed Octave with its installer, run `octave --gui` instead, then open the session from the sidebar.

### `The launcher stopped. Run octave --gui in a terminal to see why.`

Do that. The terminal shows the error that the window could not.

### A command works in your terminal, but not for the agent

There are three common causes:

- On a Mac, an app opened from the Dock or Finder does not get the `PATH` of your shell. Start it with `octave --gui` from the terminal, in your project.
- The command needs a variable from your shell. The agent's Python gets your `PATH`, not your other variables. Put the value in a file the command reads, or tell the agent where to find it. Do not paste a secret in the message.
- The command keeps its settings in `~/.config`. The agent's Python sets `XDG_CONFIG_HOME` to a temporary folder, so the command does not find them. Ask the agent to run it with `XDG_CONFIG_HOME` set to your `~/.config`.

### `No folder picker found (zenity or kdialog). Enter the path.`

On Linux, the folder window needs one of these two programs. Install one, or type the path.

### **Changes** says `No Git repository available.`

The folder is not in a Git repository. Run `git init` in it if you want to see diffs.

## Bots

### A bot does not wake up

Check, in this order:

1. Your computer is on, and `octave service` shows the service running.
2. The bot is started: `octave bot` lists its state. Start it with `octave bot start NAME`.
3. Its model is connected. A bot uses only the logins saved in Octave and `.env.local`, never the variables of your shell.

After a restart of the computer, bots come back when Octave opens. To bring them back without you, run `octave service enable`.

### `Telegram refused the bot token.`

Create a new token with BotFather, then run `octave bot connect NAME`.

### A message from a bot did not leave

Open the bot's activity: it may be waiting for your yes. The bot also refuses to send anything that looks like a secret: `Outgoing messages refuse passwords, keys and tokens.`

For a file on Slack, the app also needs the bot scope `files:write`: add it, then reinstall the app. [Ask for a file](../bots/talk-to-a-bot.md#ask-for-a-file) lists what the bot can send.

### `Octave can keep up to 8 bots. Remove one first.`

A stopped bot counts too. Removing a bot deletes its memory and its conversations.

## Servers and background service

### `This account is not allowed to keep programs running after it logs out.`

On Linux, run the `sudo loginctl enable-linger …` command from the message with an administrator account, then `octave service enable` again.

### `Starting with the machine requires systemd, which was not found here.`

This Linux has no systemd for your account. Start Octave yourself, with `octave service start`.

### `The service running now was started another way`

Run `octave service restart` once. Sessions then come back when the machine restarts.

### `on, as set up before Octave or Node.js changed`

Octave's folder or Node.js moved after you turned on the automatic start. Run `octave service enable` again.

### Nothing runs after a restart of the server

Read these two:

```sh
systemctl --user status octave
cat ~/.harness/service/service.log
```

### `The background service (pid …) is still saving its sessions.`

Wait, then run `octave service` to see where it is. As a last resort, `octave service kill` ends it **without saving**.

### `octave move` refuses to move a session

- `… is working. Wait until it finishes, then move it again.` Stop it or let it finish.
- `… run versions of Octave that cannot move sessions to each other.` Run `octave update` on both machines.

## Report a problem

Open an issue on [github.com/DabiK/octave](https://github.com/DabiK/octave/issues). Include:

- your system, and how you started Octave: app or terminal;
- the version, from **Settings → Updates** or `git log -1` in Octave's folder;
- the result of `octave doctor`;
- the exact message, and the steps that lead to it.

> [!CAUTION]
> Issues are public. Leave out keys and tokens, `.env.local`, everything in `~/.harness`, and the `.harness-state` folder of your project. It holds your conversations and parts of your code. Check your screenshots and paths for names too.
