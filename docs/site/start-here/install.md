---
title: Install
description: Install Octave on macOS, Linux or Windows, check that it is ready, then keep it up to date or remove it.
---

Octave runs from a folder on your machine: a clone of its Git repository. The installer prepares that folder and adds one command, `octave`, to your account. Keep the folder, because Octave runs from it.

## What you need

| | macOS and Linux | Windows (64-bit) |
| --- | --- | --- |
| Git | Yes | Installed for you if missing |
| [Node.js](https://nodejs.org/) 24 or later, with npm | Yes | Installed for you if missing |
| [uv](https://docs.astral.sh/uv/), which installs Python | Yes | Installed for you if missing |
| QEMU | Only for the micro-VM, and not on Apple Silicon | Not used |

You do not need to install Python. Octave gets its own copy.

## macOS and Linux

1. Clone the repository where you want to keep it.

   ```sh
   git clone https://github.com/DabiK/octave.git
   cd octave
   ```

2. Run the installer. It downloads the dependencies, Python, the app window, a Chromium browser and a small Linux image for the micro-VM. It does not install QEMU: on Linux and Intel Macs, the report gives you the command, or you can [leave the micro-VM out](#install-less).

   ```sh
   scripts/install.sh
   ```

   It may ask `Enable Discover? [y/N]`. You can answer no and decide later: see [Discover](../configuration/discover.md).

3. Check the result.

   ```sh
   octave doctor
   ```

If your shell does not find `octave`, the installer has printed a line that adds `~/.local/bin` to your `PATH`. Add it to your shell's configuration file and open a new terminal.

### Install less

Add an option to leave out a part you do not want:

| Option | What you go without |
| --- | --- |
| `--skip-gondolin` | The micro-VM that can isolate workers. No QEMU needed. |
| `--skip-chromium` | The browser the agent uses to check web pages. |
| `--skip-desktop` | The app window. You keep the terminal. |

Octave remembers these choices when it updates. To get a part back, run `scripts/install.sh` again without the option.

On a remote machine without a screen, `--skip-desktop` is the one you want. See [Servers](../configuration/servers.md).

## Windows

Use a PowerShell window that is **not** running as administrator.

1. Open [`install.ps1`](https://github.com/DabiK/octave/blob/main/scripts/install.ps1) on GitHub, read it, and save the raw file in a folder. Open PowerShell in that folder.
2. Run it. It installs the missing tools with WinGet, then Octave in `%LOCALAPPDATA%\Octave\app`.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   ```

3. Open a new terminal and check the result.

   ```powershell
   octave doctor
   ```

If the installer asks you to reopen PowerShell, do it and run the same command again.

If you have already cloned the repository, run `.\scripts\install.ps1` from that folder in the same way. Octave then stays there.

You can also open **Octave** from the Start menu. To choose another folder, add `-InstallDir` with its path. `-SkipChromium` and `-SkipDesktop` leave out the same parts as on macOS and Linux.

> [!IMPORTANT]
> The micro-VM does not exist on Windows. Workers run there with your account's permissions, like the main agent.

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
OCTAVE_BIN_DIR="$HOME/octave-bin" scripts/install.sh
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

The update refuses to run if you changed files in Octave's folder or left its `main` branch. It tells you what to do and changes nothing.

> [!TIP]
> If you move Octave's folder or install another version of Node.js, run the installer again. The command remembers both paths.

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
| The Octave folder | The program, its Python, its browser, and `.env.local` if you wrote keys there |
| `~/.local/bin/octave` | The command |
| `~/.harness` | Logins, keys, settings, and your bots with their memory |
| `~/.octave` | Caches, temporary files, and your settings for choosing worker models |
| `Octave` in your system's application data folder | The browser data of the app window, such as `~/Library/Application Support/Octave` on macOS |
| `~/.cache/gondolin` | The images of the micro-VM |
| `.harness-state` in each project | The sessions of that project |

On Windows, also remove the **Octave** shortcut from the Start menu and its `.harness-state\bin` folder from your user `Path`.

Deleting `~/.harness` or a `.harness-state` folder cannot be undone. Git, Node.js and uv stay, with their own caches.

## Next

[Connect a model](connect-a-model.md), then follow [your first session](first-session.md).
