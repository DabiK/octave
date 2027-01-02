---
title: Project instructions and skills
description: Tell the agent how your project works, once, with AGENTS.md, skills and modules kept in Git.
---

There are three ways to teach the agent your project, all kept in the repository:

| Put it in | When | The agent reads it |
| --- | --- | --- |
| `AGENTS.md` | It applies to every task: commands, rules | At the start of each session |
| A skill | It applies to one kind of task: a release, a migration | When the task matches |
| A Python module | It is a workflow you want to run again | When it imports it |

## Write an AGENTS.md

Put the file at the root of the project. Here is one for the shop:

```md title="AGENTS.md"
# Shop

- Install with `npm ci`. Run `npm test` before you say a change is done.
- `npm run dev` needs the database: start it with `docker compose up -d db`.
- Get a database connection with `withConnection()` in `db/pool.js`.
  Never call `pool.connect()` directly: a forgotten release blocks the login.
- Logs are in `server.log`. Never print customer emails.
- Ask before you change anything in `migrations/`.
```

Write what the agent can't guess from the code: the command that works, the trap, the rule. Leave out what it can read for itself. The whole file is in the [context](../how-it-works/context.md) of every call, so keep it short.

These are instructions, not barriers. To limit what a worker can do, use the [subagent sandbox](../configuration/sandbox.md).

### Which files are read

Octave reads every folder from the Git root down to the one where the session starts. If you start in `~/shop/admin`, it reads `~/shop/AGENTS.md`, then `~/shop/admin/AGENTS.md`. In a conflict, the closest one wins.

`AGENTS.override.md` takes the place of `AGENTS.md` in the same folder. Use it for your own version, and add it to `.gitignore`.

Outside a Git repository, only the current folder is read.

> [!NOTE]
> The files are read when a session starts or resumes. After a change, start a new session, or ask the agent to read the file again.

## Add a skill

A skill is a folder with a `SKILL.md`. The agent first sees only its name and description. It opens the file when a task matches.

```md title=".agents/skills/release/SKILL.md"
---
name: release
description: Prepare a release of the shop. Use it when asked to publish or tag a version.
---

1. Check that `npm test` passes on `main`.
2. Update `CHANGELOG.md` from the commits since the last tag.
3. Change the version in `package.json`.
4. Show the diff and ask before you tag.
```

The description is required, and it decides when the skill is used. Say what the skill does and when to use it, in 240 characters or less: the list given to the agent stops there.

Octave looks in `.agents/skills`, `.pi/skills` and `.codex/skills`, in the same folders as `AGENTS.md`. If two skills have the same name, the one closest to the session's folder wins.

You can also name it in your request:

```prompt
Use the release skill to prepare version 2.4.0.
```

To see what was found, ask the agent: "Which skills can you load?" The `/skills` command gives the list only in `octave --chat`.

## What is not read

- Nothing from your home folder: no personal `AGENTS.md`, no personal skills.
- Nothing above the Git root, and no link that leads out of it.
- `CLAUDE.md` and other tools' instruction files. To reuse one, copy its content into `AGENTS.md`.
- Plugins and MCP servers set up for other tools. Octave has [its own](../configuration/plugins.md): you can paste the same `mcp.json` there.

## Keep a good workflow

Sometimes the agent writes a workflow that you will want again, such as the one that tried two fixes for the login. Ask for it as a module:

```prompt
Save this as workflows/two_fixes.py, with the fixes as a parameter. Commit it.
```

The file is ordinary Python. You can read it, change it and review it like the rest of your code.

```python title="workflows/two_fixes.py"
async def compare(task, fixes):
    forks = [await task.fork(fix, name=name, workspace="isolated")
             for name, fix in fixes.items()]
    reports = await task.wait(forks)
    return [(fork, report, await task.diff(fork))
            for fork, report in zip(forks, reports)]
```

`task` belongs to the session, so the function receives it as a parameter. In another session, started from the root of the project, the agent imports it:

```python
from workflows.two_fixes import compare

results = await compare(task, {
    "retry": "Retry the payment once.",
    "timeout": "Raise the payment timeout.",
})
```

Mention it in `AGENTS.md`, otherwise the next session won't know it exists:

```md title="AGENTS.md"
- To compare fixes, import `compare` from `workflows/two_fixes.py`.
```

> [!IMPORTANT]
> A workflow that starts agents uses your quota each time it runs. Read it before you share it, as you would any script.

## Next

- [Compare two fixes](../use-cases/two-fixes.md)
- [Workers, forks and teams](../how-it-works/agents.md)
- [Python API](../reference/python-api.md)
