---
title: The app
description: A tour of the window. Where your sessions are, how to start one, how to read what the agent does, and what each panel shows.
---

The app has three parts: your sessions on the left, the conversation in the middle, and a panel on the right that you open when you want the details.

Open it from your project:

```sh
cd ~/shop
octave --gui
```

![The Octave app with its panel closed: the sessions on the left, then a finished turn with its cells, its forks, a review and the answer.](../images/app-dark.webp)

You write in plain words. The agent writes and runs Python, and the app shows you each program.

On a Mac, the window has no title bar. To move it, drag the top of the page.

## Start a session

1. Click **New session** in the sidebar.
2. Check the folder in the question "What would you like to create in shop?". To change it, click the folder button and pick a recent one, **Choose a folder…** or **Enter a path…**.
3. Keep the default model and effort, or choose others.
4. Write your first message and press Enter. You can also start without one.

![The new session screen, with the folder, the message field, the model and the effort.](../images/home-dark.webp)

A session always works in a folder. If you open the app from the Finder or the Dock, it may not have one yet: the page then asks you to **Choose a folder** first.

## Find a session

Sessions are grouped by folder, the one you wrote to last on top. Each one shows its state, such as `running` or `ready`, or its age once closed. Sessions opened in a terminal are there too.

- **Search:** the magnifier next to **Sessions** looks in titles and folder names.
- **Sort and filter:** the button beside it sorts, groups, and shows the **Archived** sessions or the **Trash**.
- **Act on one:** open its **…** menu, or right-click it, to **Rename**, **Close session**, **Archive** or **Delete** it. Delete moves it to the Trash, where you can restore it.

Click a past session to read it. Nothing starts until you choose **Resume this session** or send a message.

Your [bots](../bots/create-a-bot.md) are listed above the sessions.

## Write a message

Enter sends, Shift+Enter starts a new line. Around the field you find:

| Control | What it does |
| --- | --- |
| **Attach files** | Adds up to 8 files, 12 MiB in total. You can also drop files or paste an image. |
| Model and effort | Change them between two turns. They apply from your next message. |
| **Local** | Shows where the session runs. It can [continue on a server](../configuration/servers.md). |
| Context gauge | Opens the [context](../how-it-works/context.md): what the model receives, and the room left. |
| **Stop turn** | Stops the agent. It is grayed out between two turns. |

The model sees the first four PNG or JPEG images you attach, if it accepts images. The agent opens the other files from Python.

Type `/` for the commands. Arrow keys choose and Tab completes. Enter runs the command, or completes it if it takes an argument.

![The list of commands, open above the message field after typing a slash.](../images/commands-dark.webp)

| Command | What it does |
| --- | --- |
| `/compact` | Summarizes the conversation to make room. This calls the model. |
| `/context` | Shows what the main agent sends to the model |
| `/advisor` | Shows or changes the model that agents consult for advice |
| `/btw` | Opens [a side chat](steer-and-ask.md) |
| `/help` | Lists the commands |

While the agent works, **Send** becomes **Steer**: your message [corrects the turn](steer-and-ask.md).

## Read the thread

A turn reads from top to bottom:

- **Cells.** Each program the agent runs takes one line. Click it to read the code and its output.
- **Steps.** Older cells fold into one line, for example "12 earlier cells · 2 min". So does finished work. Click to unfold.
- **Delegations.** "Delegated to reviewer" means that another agent started. The line names its model. **Open chat** shows its conversation, which you can read but not write in.
- **Results.** When that agent is done, a card says whether its handoff is complete, partial or blocked, and how many checks it reports.
- **The reply.** The agent's answer to you comes last, with **Copy response**.

"Reported checks" are what the agent says it ran. To see the proof, open the cells.

## Open the panel

Click **Open session panel** at the top right, then choose a card. The **+** button adds a tab, **Expand panel** makes it larger and Esc closes it.

| Tab | What you find there |
| --- | --- |
| **Cells** | [Every program](../how-it-works/python-session.md) with its code and output |
| **Agents** | The [workers and forks](../how-it-works/agents.md), running or finished |
| **Files** | The project's files and [your uncommitted changes](review-changes.md) |
| **Workflows** | The [steps of a long run](../use-cases/ticket-to-merge.md), live |
| **Variables** | [What the agent keeps in Python](../how-it-works/python-session.md) |
| **Lots** | The tasks and messages shared by [a team of agents](../use-cases/team-of-agents.md) |
| **Branches** | The [changes of isolated forks](review-changes.md), to merge or discard |
| **BTW** | Your [side chat](steer-and-ask.md), once you have opened one |

Only **BTW** calls the model. Reading the others costs nothing. **Agents** and **Workflows** open when there is something to follow. Once you close one, it stays closed for that work.

## Close the window

Close it whenever you want. Sessions live in a background service, so the current turn goes on and the variables stay. The next time you open the app, it takes you back to a session that is still open, if there is one.

> [!IMPORTANT]
> The machine must stay on and awake. To stop everything, use **Stop Background Service…** in the **Octave** menu (**File** on Linux and Windows). [Sessions and the background service](../how-it-works/sessions.md) explains what is saved.

## Change the appearance

Open **Settings → Appearance** and choose **System**, **Dark** or **Light**. **System** follows your computer.

## Next

- [Steer, answer, ask aside](steer-and-ask.md)
- [Review changes](review-changes.md)
- [The terminal](terminal.md), if you prefer it to the app
- [Commands and shortcuts](../reference/commands-and-shortcuts.md)
