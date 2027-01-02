---
title: Schedules and hooks
description: Wake your bot at a date, on a rhythm or from a script with curl, and let it hand long work to sessions.
---

You can wake a bot on a rhythm, at a date or with a call from another program. You find all three in its **Automations** tab. It also wakes up for its [goals](memory-and-goals.md#give-it-a-goal), for the sessions it opened and, if you allow it, for [new mail](gmail-and-approvals.md#connect-gmail). Each wake-up calls a model, so it costs money or quota.

![The Automations tab of the bot Nova: a report every day at 08:30, with its next and last dates, and a hook that another program calls.](../images/bot-automations-dark.webp "What wakes Nova, and when it comes next.")

## Wake it at a date or on a rhythm

The short way is to ask:

```prompt
Every weekday at 9, read server.log and tell me how many logins failed since the day before.
```

The bot writes the schedule:

```python
await schedule.cron("0 9 * * 1-5", tz="Europe/Paris",
                    message="Count the failed logins in server.log since yesterday 9:00. Write to the person if there are any.")
```

To do it yourself:

1. In **Automations**, click **New automation**.
2. Choose **Repeats** or **Once**.
3. Set the rhythm or the date. Octave shows the next dates. **Write a cron expression** accepts the five usual fields.
4. Give it a **Name** and fill in **What should Nova do?**.
5. Click **Create**.

Each automation has a switch, **Run now**, **Edit** and **Delete**. The ones the bot made say **Created by Nova**. It cannot delete yours.

Times follow the time zone in the bot's settings. If the computer was off, each automation wakes Nova once for all the dates it missed.

Nobody reads these turns live. Say in the instruction when Nova should write to you. If a turn fails, you get a notification and Octave does not retry it, unless the model gave no answer at all. A repeating automation still wakes Nova at its next date.

## Wake it from a script

A hook is an address that wakes the bot. Use it at the end of a deployment, a backup or a test run on the same computer.

1. In **Automations**, click **New automation**, then **When called**.
2. Give it a name and say what Nova should do with the text it receives.
3. Click **Create**. Octave shows the **Address**, the **Secret** and a ready **Command**.
4. Copy the secret, which is shown only once, then click **I’ve saved the secret**.

If you lose the secret, **New secret** makes another and the old one stops working.

Copy the real address from the app, since the port differs on each computer. If that port is taken one day, Octave picks another and notifies you: copy the new address and make a new secret. The call looks like this, with the secret in `NOVA_HOOK_SECRET`:

```sh
curl http://127.0.0.1:PORT/hooks/a_0123456789 \
  -H "Authorization: Bearer $NOVA_HOOK_SECRET" \
  -H "Idempotency-Key: deploy-412" \
  -d "Deploy 412 finished. 3 logins refused during the restart."
```

The body is plain text of your choice. `Idempotency-Key` is optional: a second call with the same key does not wake the bot twice.

```json title="Answer, with status 202"
{"status":"accepted"}
```

The answer means the call is recorded, not that Nova has finished. A repeated key gives `duplicate`.

| Status | Why | What to do |
| --- | --- | --- |
| `401` | Wrong secret, unknown hook or hook switched off | Check the secret and the switch |
| `403` | The call comes from a web page | Call it from a script |
| `405` | Not a `POST` | Send a `POST` |
| `413` | Body above 256 KiB | Send a summary |
| `429` | More than 60 calls in a minute, or 50 already waiting | Wait, then call again |
| `503` | Nothing was recorded | Call again after five seconds |

The bot reads about the first 8,000 characters. For a long log, send its path.

> [!NOTE]
> The address answers only on the computer where Octave runs. GitHub or another online service cannot reach it directly.

Only you can create a hook, in the app. The bot can create dates and rhythms, not hooks.

## What it does with outside text

Your instruction says what to do. The text of the call is handed over as data, with a note that it comes from outside.

What the bot notes from it is marked **From outside**. Messages and goals that follow carry a warning, so you can check them before you agree. This prevents mistakes. It does not guarantee that a hostile text has no effect, so give the secret only to programs you trust.

## Hand long work to a session

A bot that spends an hour on a fix is slow to answer you. Ask it to open a session instead:

```prompt
Open a session in ~/shop to fix the login. Tell me when the tests pass.
```

```python
s = await sessions.start("""Fix the login in login.js. Refused logins never give
their database connection back. Done when the tests pass.""",
                         folder="~/shop", title="Fix the login")
```

The session is an ordinary one. It appears in your sidebar with **Started by Nova**, and you can open it, write in it or stop it. It does not see the bot's conversation or its memory, so the bot must put everything in the mission.

Nova wakes up when the session finishes, asks something or fails. The **Sessions** tab lists them all.

Each session is paid like any other. By default a bot has up to three at work at once. Change **Sessions at once** in **Settings**, or set it to 0 to forbid them.
