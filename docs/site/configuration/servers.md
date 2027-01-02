---
title: Servers
description: Run Octave on a Linux server over SSH, from the app or by hand, and move a session there and back.
---

Octave can run on a Linux server while you drive it from your computer. The agent, its Python and its commands all run on the server, so a long task continues when you close your laptop.

Octave uses your existing SSH access. It opens no port to the outside.

## Before you start

- **A Linux server.** With systemd, as on Ubuntu or Debian, Octave can also start with the machine.
- **SSH that works without a question.** `ssh studio` must connect directly, with your key. Here `studio` is an alias from `~/.ssh/config`.
- **An account only for Octave, without `sudo`.** The main agent can do everything its account can do. Do not use root. Your alias should sign in with this account.

## Set up a server from the app

![The Servers section. The server studio is ready. The page shows its service, its resources and the setup steps, with buttons to restart or update Octave.](../images/settings-servers-dark.webp)

1. Open **Settings → Servers**. Type an alias or `user@address` and click **Check server**. This only reads the state of the server.
2. Follow the steps marked **To do**. **Install missing tools** and **Install Octave** work without `sudo`, and each one asks you to confirm. If a step needs an administrator, Octave shows the command to run.
3. When the server is **Ready**, click **Enable automatic connections** and confirm. Its sessions then appear in the sidebar.
4. Click **Connect provider on studio** and sign in, or add a key. Model connections are not copied from your computer.
5. If you want Octave to start with the server, click **Enable startup** and confirm.

To work there, click **New session**, choose the server instead of **Local**, and give an existing folder on that server.

**Check** refreshes the state. To update, click **Update Octave**, then **Restart service**.

## Set up a server by hand

1. From an administrator account, install Git and [Node.js 24 or later](https://nodejs.org/en/download) for the whole server. A version manager such as nvm serves only one account. Then install [uv](https://docs.astral.sh/uv/getting-started/installation/), create the account and let its programs run while nobody is signed in.

   ```sh
   curl -LsSf https://astral.sh/uv/install.sh | sudo env UV_INSTALL_DIR=/usr/local/bin sh
   sudo useradd --create-home --shell /bin/bash octave
   sudo loginctl enable-linger octave
   ```

2. Copy your public SSH key to the server, here as `my-key.pub` in the administrator's folder. Give it to the new account, then sign in as `octave`.

   ```sh
   sudo install -d -m 700 -o octave -g octave ~octave/.ssh
   sudo install -m 600 -o octave -g octave my-key.pub ~octave/.ssh/authorized_keys
   ```

3. Install Octave without the parts a server rarely needs: the app window, the browser and the micro-VM.

   ```sh
   git clone https://github.com/DabiK/octave.git
   octave/scripts/install.sh --skip-desktop --skip-chromium --skip-gondolin
   ```

   If the script warns that `~/.local/bin` is not on `PATH`, add the line it gives to `~/.bashrc` and sign in again.

4. Start it with the machine.

   ```sh
   octave service enable
   ```

5. Open Octave in a project and type `/login` to connect a model. To use a key from a file, write it in `~/octave/.env.local`. A key that is only in your shell is lost when the server restarts.

### Day to day

```sh
ssh studio
cd shop && octave
```

`octave` opens the session of that folder again. **Ctrl+D**, with an empty message, leaves the screen and lets the agent work. `/sessions` lists the others.

To update, wait until no session is working:

```sh
octave update
octave service restart
```

### After the server restarts

With startup enabled, open sessions come back with their conversation and Python variables. A turn that was running is marked as interrupted and is not replayed. Commands that ran in the background do not start again.

> [!IMPORTANT]
> [Bots](../bots/create-a-bot.md) and [scheduled wake-ups](../use-cases/long-running-work.md) resume too. They call your model, and use your quota or your bill, without waiting for you.

## Move a session

You can start on your computer and continue on a server, with the same conversation, variables and code. Wait for the turn to finish first. You need macOS or Linux on your side. From Windows, you can use sessions on a server but not move them.

### From the app

![The menu under the chat, opened from the Local button. It offers to continue on studio, manage servers or open a new session.](../images/place-menu-dark.webp)

1. Under the message field, click **Local**, then **Continue on studio**.
2. Click **Close and review**. Octave saves the session and closes it here.
3. Read what goes there. Tick the files you also want to send. Nothing has been sent yet.
4. Click **Move session**. The chat opens on the server, and the copy here becomes read-only. Without automatic connections, you get a command to open it instead.

### From the terminal

```sh
cd ~/shop
octave move studio
```

Octave shows the same review and asks before it sends anything. At the end, it prints the command that opens the session on the server.

- `--to FOLDER` chooses the folder there. By default, it is the project name in the home folder.
- `--with PATH` also sends a file that would stay, such as `.env`.
- `--yes` moves without asking.

Here the local copy is not locked. Continue only one of the two, or they will differ.

### What travels

| | |
| --- | --- |
| **Goes there** | The conversation, the Python variables that can be saved, the schedules, the current branch with its unpushed commits, your modified and new files |
| **Stays, unless you add it** | Files ignored by Git, and new files with the name of a secret, such as `.env` |
| **Stays** | Other branches, stashes, installed packages, browser tabs and sign-ins, model connections |
| **Stops** | Servers and commands the agent had started. Ask it to start them again |

> [!WARNING]
> Octave recognizes common names of secret files. It does not look for secrets in your code, your Git history, the conversation or the variables. Move sessions only between machines you trust.

### Bring it back

In the same menu, choose **Bring back to Local**. The server needs automatic connections.

Octave compares the files with your original folder and shows the changes before applying them. Only the session and the content of the files come back. Commits made on the server stay there: push them from the server if you want to keep them.

If you changed the same file on both sides, choose **Use separate worktree** to keep both versions. **Overwrite conflicts** replaces your local edits and cannot be undone.

## If something goes wrong

On the server, `octave service` shows whether Octave runs, which sessions are open, and whether it starts with the machine. The log is in `~/.harness/service/service.log`. See also [Sessions and the background service](../how-it-works/sessions.md) and [Troubleshooting](../help/troubleshooting.md).
