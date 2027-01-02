---
title: Subagent sandbox
description: Run workers in a small virtual machine that only sees your project folder and the public web, and narrow what one worker can do.
status: experimental
---

Without a sandbox, [workers](../how-it-works/agents.md) run on your machine with your permissions, like any program you start. The sandbox runs them in a small virtual machine instead, called **Gondolin VM**. A worker in it can use your project folder and the public web, and nothing else on your machine.

> [!WARNING]
> The main agent is never in the sandbox. It always runs with your permissions. See [What Octave can access](../start-here/what-octave-can-access.md).

## What a worker can reach

| | In the VM |
| --- | --- |
| The project folder | Read and write. Changes reach your real files at once |
| Your other files | No |
| The public web | Yes, over HTTP and HTTPS |
| Your local network and local servers | No |
| The programs installed on your machine | No. The VM has Alpine Linux and Python |

The sandbox limits damage outside the project. Inside the project, a worker can still change any file, read a secret such as `.env`, and send it to the web. It can also edit a script, a test or a Git hook that you or the main agent run later, outside the VM. If the session runs in your home folder, the worker sees everything in it. To prevent this, [narrow the worker](#narrow-one-worker-with-authorize).

## Where it works

| System | What you need |
| --- | --- |
| Mac with Apple Silicon | Nothing more |
| Mac with Intel | QEMU: `brew install qemu` |
| Linux, ARM64 or x86-64 | QEMU, from your package manager |
| Windows | Not available. Workers run without isolation |

## Turn it on

The installer prepares the VM, unless you used `--skip-gondolin`. On a Mac where Octave was never set up, it also tests the VM and selects it if the test passes. Check the current state in **Settings → Subagent sandbox**.

![The Subagent sandbox section. The session and the default both use Gondolin VM, the six prerequisites are ready, and a button tests the sandbox.](../images/settings-sandbox-dark.webp)

1. Open **Settings → Subagent sandbox** and click **Verify**. Each prerequisite shows **Ready** or **Missing**.
2. If the Linux Python or the Alpine image is missing, click **Prepare**. Octave downloads them.
3. Under **Default sandbox**, choose **Gondolin VM**.
4. Click **Test sandbox**. You should see `VM ready in`, followed by a number of seconds.
5. Open a new session. Sessions already open keep the sandbox they started with.

The choice is saved for this machine and applies to all your projects. To go back, choose **None (local)**.

Without the app, [run the installer again](../start-here/install.md) without `--skip-gondolin` to prepare the VM. In a clone, you can also run:

```sh
npm run setup:gondolin
```

Then set `OCTAVE_CHILD_SANDBOX=gondolin` in [`.env.local`](settings.md#the-envlocal-file). While this variable is set, it wins over the choice made in the app. `octave doctor` tells you what is missing.

If the VM cannot start, the worker fails with an error. Octave does not run it outside the VM instead.

## Narrow one worker with authorize=

In a VM, the main agent can give a worker a filter: a small function that accepts or refuses each access. Ask for it in plain words:

```prompt
Have a worker find why login fails since 17:00. It must only read files, never the .env ones, and have no network.
```

```python
def read_only(action):
    if action.type == "http":
        return False
    if action.path.name.startswith(".env"):
        return False
    return action.operation in {"read", "stat", "list"}

r = await task.run("Find why login fails since 17:00 in server.log",
                   name="dev", authorize=read_only)
```

The rules:

- **Only `True` allows.** Any other answer refuses, and so does an error in the function.
- **It must answer within 2 seconds.** After that, every access is refused until the worker ends.
- **A file action** has an `operation`, which is `read`, `stat`, `list` or `write`, and a `path`. Everything that changes something counts as `write`, including deleting and renaming.
- **A web action** has a `method`, an `origin` and a `pathname`. The filter does not see the query string, the headers or the body, which can all carry data out.
- **The path is the one in the VM.** Your project is in `/tmp/workspace` there.
- **The function is copied** when the worker starts, and runs on your machine, outside the VM. Changing it later has no effect on that worker.

A filter needs the VM. Without it, `authorize=` is an error.

> [!NOTE]
> A filter controls access to files, not what the worker already knows. What the worker reads still goes to its model provider. The names of refused files still appear in folder listings. A [fork](../how-it-works/agents.md) also starts with a copy of the conversation and the Python variables.

## What does not work inside

- **Your tools.** A worker cannot run the Node.js, Docker or database installed on your machine. Keep work that needs them, such as your test suite, for the main agent.
- **Other protocols.** SSH, WebSocket and direct database connections are refused. So is a server on your own machine or network.
- **Images.** A worker in the VM cannot look at an image file.
- **Some delegation.** A worker in the VM can start its own workers, in the same folder. A fork, a filtered worker and a worker started by another worker cannot.
