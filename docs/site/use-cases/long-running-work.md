---
title: Long-running work
description: Run slow commands in the background, keep working while they run, and have the agent come back at a date you choose.
---

Use this when something takes longer than you want to wait: a load test, an import, a deployment to watch, a check every morning.

There are three cases, and they do not survive the same things.

| You want | The agent uses | It lasts until |
| --- | --- | --- |
| A command that runs while the agent does something else | A background process | The session closes |
| A note to itself during this task | A reminder | The end of the turn |
| To be back at a date, with nobody there | A schedule | You cancel it |

## Ask for it

```prompt
Start the load test. While it runs, find out why login is slow. Ask me before you deploy.
```

```prompt
Every weekday at 9:00, Paris time, read the errors of the night in server.log and tell me what is new. On Monday, also check that the login fix is still holding.
```

Name the time zone, and say what the agent must not do while you are away.

## What the agent runs

You do not type any of this code. The agent writes it.

### A command in the background

`process.start` gives the command a handle and returns at once.

```python
load = await process.start("npm run load-test")
print(await load.status())
```

Later, it can read the last lines, stop the command with `load.stop()`, or wait for the first of several things to happen. Here it waits for the test or for your answer.

```python
question = await user.ask("Deploy when the load test passes?", options=["Yes", "No"])

event = await wait_any(load, question)
if event.source is question:
    print("You said", event.result)
else:
    print("The load test ended with code", event.result.exit_code)
```

Waiting in Python does not call the model.

### A cell that takes too long

Sometimes the agent waits for a command directly, and it is slow.

```python
tests = await bash("npm run test:all", timeout=1800)
print(tests.output[-1000:])
```

After about 30 seconds, the cell moves to the background and the agent gets its hand back. In the app, **Background** does it sooner. The command is not interrupted. When the agent needs the result, it asks for the cell by its number.

```python
await repl.wait("cell-3")
```

### A note for later in the task

On a long task, an agent can forget what it started. A reminder puts a sentence back in front of it, between two steps.

```python
await reminder.after(minutes=20, message="Look at the load test, even if it is still running.")
await reminder.before("finish", message="Stop what you started in the background.")
```

Reminders end with the turn and never wake the agent.

### A date to come back

```python
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris",
                    message="Read last night's errors in server.log. Say what is new.")
await schedule.at("2027-01-04T09:30", tz="Europe/Paris",
                  message="Check that the login fix is still holding.")

for item in await schedule.list():
    print(item.next, item.message)
```

At each date, the agent starts a turn with the text in `message`. Nobody has to be there.

## What you see

- A cell that is still running shows its time, and the **Background** button after ten seconds.
- A question from the agent waits above the message box. Answer it when you can.
- A scheduled turn starts with the line **Turn started by a schedule, without a message from you**.

## What must stay on

- **Your computer**, awake. If it sleeps at 9:00, the turn starts when it wakes up.
- **The session.** You can close the window: Octave keeps the session running in the background. If you close the session itself, nothing happens until you open it again. What was missed then arrives as one event.
- **Octave's service.** After a restart of the computer, it only comes back by itself if you ran `octave service enable`. On Linux and Windows, it also reopens your sessions. On macOS, open the session again yourself.

To run this without your own computer, use [a server](../configuration/servers.md).

## When to use a bot instead

A scheduled session is right for one project and a few weeks. Prefer a [bot](../bots/create-a-bot.md) when the work has no end: it has a memory, goals, a list of its schedules that you can edit, and it can write to you first. Once it is enabled, the service brings bots back after a restart, on every system.

## Make it yours

```prompt
Watch the deployment until it is done or 30 minutes have passed. Tell me as soon as an error shows up in the log.
```

```prompt
List everything that is scheduled in this session, and cancel the 9:00 check.
```

```prompt
Tomorrow at 8:00, read the result of tonight's import. If it failed, find out why, but change nothing before I am back.
```

## Limits

- **Every wake-up is a turn.** It calls the model and counts toward your quota or your bill, even when there is nothing new. An hourly check is 24 turns a day.
- **Nobody is there to say stop.** A scheduled turn runs with your permissions, like any other. Say what it must not do.
- **Commands do not come back.** If you close the session or restart the computer, a background command is stopped and not started again.
- **The app does not list a session's schedules.** Ask the agent, or type `/lots` in the terminal.

## Next

- [Schedules and hooks](../bots/schedules-and-hooks.md): the same for a bot, with events from outside
- [Sessions](../how-it-works/sessions.md): what is saved, and what closing means
- [Limits and data](../reference/limits-and-data.md)
