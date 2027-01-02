---
title: Install
description: Install Octave on macOS, Linux or Windows, check that it is ready, then keep it up to date or remove it.
---

One command downloads Octave ready to use, checks the download and adds the command `octave` to your account. There is nothing to install first: Octave brings its own Node.js and Python.

## macOS and Linux

1. Run the installer. Octave goes to `~/.local/share/octave-app`.

   ```sh
   curl -fsSL https://github.com/DabiK/octave/releases/latest/download/install.sh | sh
   ```

2. Check the result.

   ```sh
   octave doctor
   ```

If your shell does not find `octave`, the installer has printed a line that adds `~/.local/bin` to your `PATH`. Add it to your shell's configuration file and open a new terminal.

On Ubuntu, the installer also prints a `sudo` command that lets the app window open. Run it once. If the window stops opening after an update, `octave doctor` shows the command again. There, the window also needs an installation folder without spaces in its path. The terminal works without it.

On Linux, only 64-bit Intel and AMD machines have a ready-made version. On ARM, [install from the source](#install-from-the-source).

The micro-VM that can isolate workers is ready on Apple Silicon. On Linux and Intel Macs it needs QEMU: install QEMU, then run the installer again to add it.

### Install less

Add an option to leave out a part you do not want:

```sh
curl -fsSL https://github.com/DabiK/octave/releases/latest/download/install.sh | sh -s -- --skip-chromium
```

| Option | What you go without |
| --- | --- |
| `--skip-gondolin` | The micro-VM that can isolate workers. No QEMU needed. |
| `--skip-chromium` | The browser the agent uses to check web pages. |
| `--skip-desktop` | The app window. You keep the terminal. |

Octave remembers these choices when it updates. To get a part back, run the installer again without the option.

On a remote machine without a screen, `--skip-desktop` is the one you want. See [Servers](../configuration/servers.md).

## Windows

Use a PowerShell window that is **not** running as administrator, on 64-bit Windows.

1. Run the installer. Octave goes to `%LOCALAPPDATA%\Octave`. If Git for Windows is missing, WinGet installs it: the agent runs its commands with Git Bash.

   ```powershell
   irm https://github.com/DabiK/octave/releases/latest/download/install.ps1 | iex
   ```

2. Open **Octave** from the Start menu. Or open a new terminal and check the result:

   ```powershell
   octave doctor
   ```

To leave out a part, pass `-SkipChromium` or `-SkipDesktop`:

```powershell
& ([scriptblock]::Create((irm https://github.com/DabiK/octave/releases/latest/download/install.ps1))) -SkipChromium
```

> [!IMPORTANT]
> The micro-VM does not exist on Windows. Workers run there with your account's permissions, like the main agent.

## Install from the source

Use a clone to change Octave's code, or to follow every commit of `main` instead of the published versions. On macOS and Linux, you need Git, [Node.js](https://nodejs.org/) 24 or later with npm, and [uv](https://docs.astral.sh/uv/).

```sh
git clone https://github.com/DabiK/octave.git
cd octave
scripts/install.sh
```

It takes the same options. It may ask `Enable Discover? [y/N]`: you can decide later, see [Discover](../configuration/discover.md). Keep the folder, because Octave runs from it.

On Windows, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1` from the clone.

## Read the report

`octave doctor` installs nothing. It lists each part with its state:

- **Ready**: nothing to do.
- **Missing**: the line gives the command to run.
- **Skipped**: you left it out, or your system does not have it.
- **Warning**: Octave works, and the line says what to look at.

The last line should be `Everything is ready.` or `All required components are ready.` Then [connect a model](connect-a-model.md).

## If you already have GNU Octave

GNU Octave uses the same command name. The installer never replaces a command it did not write. It stops and says so.

On macOS and Linux, put Octave's command in another folder:

```sh
curl -fsSL https://github.com/DabiK/octave/releases/latest/download/install.sh | OCTAVE_BIN_DIR="$HOME/octave-bin" sh
```

Then run it by its full path, or put that folder first in your `PATH`. If you get a warning that another `octave` comes first on `PATH`, the two are installed and the other one wins.

On Windows, call Octave by its path:

```powershell
& "$env:LOCALAPPDATA\Octave\app\.harness-state\bin\octave.cmd" doctor
```

## Update

Let running work finish, then use either one:

- In the app, open **Settings → Updates**, then **Check for updates** and **Update and restart**.
- In a terminal:

  ```sh
  octave update
  ```

  If it says that the background service still runs the previous version, run `octave service restart`. Your sessions are saved first.

On Windows, close Octave's windows and run `octave service stop` before `octave update`.

On a Windows clone installed before version 0.1.0, **Update and restart** closes the app without updating it. Run `octave update` once instead. If it says that an update is already in progress, delete `.harness-state\octave-update.lock` in the clone first.

Octave downloads the latest published version, checks it, then replaces its own files. Your keys, settings and sessions stay. In the app, the download happens before the window closes, so a failed download changes nothing. If a part is missing, `octave update` adds it, even without a new version. If something goes wrong, run the installer again: it repairs the same folder.

A clone follows `main` instead. Its update refuses to run if you changed files in the folder or left the `main` branch. It tells you what to do and changes nothing. If you move the clone or install another version of Node.js, run `scripts/install.sh` again: the command remembers both paths.

## Uninstall

There is no uninstall command. Octave keeps its files in a few places, and you delete them yourself.

1. Stop the background service, and its automatic start if you turned it on.

   ```sh
   octave service disable
   octave service stop
   ```

2. Delete what you no longer want:

| Where | What it holds |
| --- | --- |
| `~/.local/share/octave-app`, `%LOCALAPPDATA%\Octave` on Windows, or your clone | The program, its Python, its browser, and `.env.local` if you wrote keys there |
| `~/.local/bin/octave` | The command |
| `~/.harness` | Logins, keys, settings, and your bots with their memory |
| `~/.octave` | Caches, temporary files, and your settings for choosing worker models |
| `Octave` in your system's application data folder | The browser data of the app window, such as `~/Library/Application Support/Octave` on macOS |
| `~/.cache/gondolin` | The images of the micro-VM |
| `.harness-state` in each project | The sessions of that project |

On Windows, also remove the **Octave** shortcut from the Start menu and its `.harness-state\bin` folder from your user `Path`.

Deleting `~/.harness` or a `.harness-state` folder cannot be undone. Git stays, and so do Node.js and uv if you installed them yourself.

## Next

[Connect a model](connect-a-model.md), then follow [your first session](first-session.md).
