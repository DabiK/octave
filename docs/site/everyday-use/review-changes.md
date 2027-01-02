---
title: Review changes
description: See what the agent changed, edit a file yourself, merge or discard the work of a fork, and go back.
---

The agent works in your real folder, with your account's permissions. What it writes is on your disk at once, next to your own edits. Look at it in the app, in your editor or with Git.

## See what changed

1. Click **Open files** at the top right of the session.
2. Click **Changes**. The number is how many files changed since your last commit, new ones included.
3. Click a file to see its diff. **Open file** shows it whole.

![The Files panel on Changes, with the list of changed files and the diff of one of them.](../images/files-dark.webp)

Files are grouped under **Staged**, **Unstaged** and **Untracked**, as Git sees them. The list covers the session's folder and includes your own changes: Git does not know who wrote a line.

It is read again at the end of each turn. During a turn, click **Refresh files**.

If the folder is not in a Git repository, **Changes** says "No Git repository available." You can still browse the files.

## Edit a file yourself

1. In **Files**, open the file and click **Edit**.
2. Make your change.
3. Click **Save**, or press Cmd+S or Ctrl+S. Esc drops your change.

If the agent changed the file in the meantime, nothing is overwritten: "File changed on disk. Copy your edits and reopen the file."

The editor is for small corrections. It opens UTF-8 text up to 1 MiB, and previews images up to 4 MiB. The agent is not told about your edit, so mention it in your next message.

## What Octave does with Git

On its own, Octave does not commit, stage or stash anything in your project. The panel has no button for it either. Bringing a session back from [a server](../configuration/servers.md) is a case apart: it copies the changed files into your project, or into a separate Git worktree.

The agent can run any Git command when your request calls for it. It then uses your Git configuration and your credentials, as you would in a terminal.

```prompt
Commit the login fix on a new branch. Don't push.
```

> [!TIP]
> Commit your own work before a big task. **Changes** then shows only what came after.

## Merge or discard a fork

To try an idea without touching your files, the agent can start an **isolated** [fork](../how-it-works/agents.md). The fork works in its own copy of the project.

Ask for it, and ask to decide yourself:

```prompt
Try two fixes for the login bug in two isolated forks. Don't merge: I will choose in the Branches panel. Wait until I tell you it is done.
```

```python
fixes = {"bigger": "Make the pool bigger.",
         "give_back": "Always give the connection back."}
forks = [await task.fork(fix, name=name, workspace="isolated")
         for name, fix in fixes.items()]
await task.wait(forks)
q = await user.ask("Both are ready. Tell me when you have chosen.", options=["Done"])
await q.wait()
```

1. Open the panel and choose **Branches**.
2. Pick a fork. You see its changed files, the checks it reports and what it left undone.
3. Read the diff. While the fork still runs, **View provisional diff** shows where it is.
4. Once it is finished, click **Merge into project**, then **Merge**. Or click **Discard** twice.
5. Answer the agent's question, so that it continues with the version you kept.

![The Branches panel, with two forks, their changed files and the diff of the selected one.](../images/branches-dark.webp)

A merge writes the changes in your folder without staging or committing them. You find them in **Changes**. You can also leave the merge to the agent: tell it which fork to keep.

> [!WARNING]
> A fork's copy lasts as long as the turn. When the turn ends or you stop it, whatever was not merged is deleted. This is why the prompt asks the agent to wait. If you may be away for a while, also ask it to save each diff to a file.

Good to know:

- The project must be a Git repository, without submodules.
- The copy includes your uncommitted edits, but not the files Git ignores. A fork may have to install `node_modules` again.
- If a file the fork changed has also changed in your project since the copy, the merge is refused and the fork stays available. Two forks that touch the same file can't both be merged this way. Ask the agent to combine them.
- The copy separates the files, not the permissions. A fork that runs on your machine can still reach your project by its full path. To limit what agents can touch, see [the sandbox](../configuration/sandbox.md).

In the terminal, type `/branches`. Enter shows the changes, Enter again offers **Merge**, **Decide later** or **Discard**.

## Ask another model for a review

A second model has not followed the same reasoning. Ask for a **fresh worker**: it starts without the conversation, so it judges the code and not the explanations. A fork would keep the conversation and the same model.

```prompt
Ask Astra to review the diff in a fresh worker. It must not change any file. Then fix what it finds.
```

```python
review = await task.run(
    "Review the uncommitted changes: git diff HEAD, and the untracked files. "
    "Look for bugs and missing tests.",
    name="reviewer", model="openai/gpt-6.3-astra",
    constraints="Read only. Do not change any file.",
)
print(review.artifact or review.answer_text or review.error)
```

The reviewer has its own conversation, which you can read under **Agents**. It uses your quota or your API credit, like any other agent.

"Read only" is an instruction here, not a lock. To enforce it, ask for a read-only filter in [the sandbox](../configuration/sandbox.md).

## Go back

Octave has no undo for files. Stopping a turn or resuming an old session does not restore them either. You can:

- **Ask the agent:** "Undo your change in `login.js`, keep mine."
- **Use Git:** `git restore login.js` drops the unstaged edits in that file, yours included.
- **Discard the fork** instead of merging it, if the work was done in an isolated one.

## Next

- [Compare two fixes](../use-cases/two-fixes.md)
- [From ticket to merge](../use-cases/ticket-to-merge.md)
- [What Octave can access](../start-here/what-octave-can-access.md)
