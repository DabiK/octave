---
title: Your first session
description: Ask a question about your project, ask a second one that reuses the answer, then make a small change and review it.
---

This tutorial takes three messages. The thing to watch is the agent's Python session: what it holds after one message is still there for the next.

You need [Octave installed](install.md) and [a model connected](connect-a-model.md). Use a project that is in a Git repository. The examples use a small shop in `~/shop`, whose login fails. Your files and your agent's code will differ.

Each message calls your model, so it counts toward your plan or your bill.

## 1. Open the app in your project

```sh
cd ~/shop
octave --gui
```

The app opens on an empty session of this project, or on the last one you left open there. You can write in it right away. **New session**, in the sidebar, shows the screen below. You also see it just after you connect a model from the welcome screen.

![The new session screen: the project's name, the message box, the model and the effort.](../images/home-dark.webp)

If you open the app from the Dock or the Start menu and no session is open, it asks you to choose a folder first.

In the terminal, type `octave` in the same folder.

## 2. Ask a question

Type this message and press **Enter**. Nothing in your project changes.

```prompt
List the files of this project by size, and keep the list in a variable called files. Show me the three largest. Don't change anything.
```

The agent writes a Python program and runs it. In Octave, one such program is a **cell**. It may look like this:

```python
from pathlib import Path
from subprocess import check_output

paths = check_output(["git", "ls-files", "-z"]).decode().split("\0")
files = sorted(
    ((Path(p).stat().st_size, p) for p in paths if p and Path(p).is_file()),
    reverse=True,
)
print(files[:3])
```

**What you see.** The cell appears in the conversation with a short title, then the answer in plain words. If you have just connected a model from the welcome screen, three short tips appear: read them with **Next**, or choose **Skip tips**. Click the cell to read its code and its output. In the terminal, **Ctrl+T** shows or hides the code, and **Ctrl+O** opens the last cell.

The model reads only the output of a cell: here, the three largest files. The full list stays in Python.

## 3. Look at what Python kept

1. Choose **Open session panel** at the top right.
2. Open the **Variables** tab. If you do not see it, choose **New tab** (the plus sign) first.
3. Click `files`.

You can go through the whole list, page by page. Looking at it does not call the model. In the terminal, type `/vars files`.

## 4. Ask a second question

```prompt
Using files, what share of the total size do those three files account for? Show me the calculation. Don't read the project again.
```

The agent can answer with a much shorter cell:

```python
top = sum(size for size, _ in files[:3])
total = sum(size for size, _ in files)
print(f"{top} / {total} = {top / total:.1%}" if total else "No data")
```

It has no file to open: `files` is still there from your first message. The same goes for anything the agent keeps, such as parsed logs, test results or a function it wrote.

The list is a picture of the project at the time of the first message. If files have changed since, ask the agent to read them again.

## 5. Ask for a small change

Choose something you can check at a glance. In the shop, refused logins never give their database connection back:

```prompt
In login.js, a refused login never gives its database connection back. Fix that and nothing else. Run the tests, then tell me what you changed.
```

In your own project, a typo, a clearer error message or a missing test works well.

**What you see.** The agent reads the file, edits it and runs the tests, in one cell or several. When it finishes, the steps fold into one line that says how long it worked.

While it works, you can:

- write another message: the agent reads it before its next step;
- choose **Stop turn** to stop it. In the terminal, press **Ctrl+C**.

> [!IMPORTANT]
> The agent edits your files directly. When it answers, the change is already in your project. It is not committed, unless you or your project's instructions ask for commits.

## 6. Review the change

1. Choose **Open files** at the top right.
2. Choose **Changes**. Files are grouped under **Staged**, **Unstaged** and **Untracked**.
3. Click `login.js` to read the diff.

In a terminal, Git shows the same thing:

```sh
git diff
```

Check that only the file you named has changed, and that the agent ran the tests: open the cell and read its output.

If something is wrong, say what in the same session. The agent still has its context and its variables.

```prompt
Keep the fix, but undo the change to the log message.
```

If you don't want the change at all, undo it with Git as you would your own. [Review changes](../everyday-use/review-changes.md) goes further.

## 7. Leave, and come back

Close the window, or press **Ctrl+D** in the terminal. The session stays open in the background, and a running task continues as long as your computer is on.

Find it again in the sidebar of the app, or with this command in the same folder:

```sh
octave
```

If it opens an empty session, yours is already open in another window, or was closed. `octave --resume` brings back a closed one.

> [!TIP]
> Octave keeps the sessions of a project in a folder called `.harness-state`, inside the project. Add it to your `.gitignore`: it holds your conversations.

## Next

- [What Octave can access](what-octave-can-access.md), before you use it on real work.
- [One tool: the Python session](../how-it-works/python-session.md), to understand what you just saw.
- [Compare two fixes](../use-cases/two-fixes.md), to let the agent try both ideas.
