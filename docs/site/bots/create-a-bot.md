---
title: Create your first bot
description: Create a bot that remembers, wakes up on its own and writes to you, then learn what it needs to keep running.
---

A bot is a session that stays. An ordinary session ends with its task. A bot keeps one conversation, a memory and goals, and it wakes up when a date arrives, when something calls it or when you write.

On this page you create a bot called Nova that looks after a shop project in `~/shop`.

## Bot or session?

- **Use a session** for one task with an end: fix the login, review a change.
- **Use a bot** for something that lasts: read the logs every morning, follow a migration for a month, answer you from your phone.

A bot can also [open sessions](schedules-and-hooks.md#hand-long-work-to-a-session) for long work, so you do not have to choose forever.

## Create Nova in the app

You need a connected model first. See [Connect a model](../start-here/connect-a-model.md).

1. In the sidebar, next to **Bots**, click **+**. With no bot yet, you can also click **Create an agent that remembers**.
2. **Identity.** Type a name, `Nova`. You can also say what it is for, in your own words. Click **Continue**.
3. **Work.** Choose the model in **Runs on** and the project in **Works in**, here `~/shop`. Without a project, Nova works in its own folder. Keep **Ask me first** under **Before a message leaves**. Click **Create bot**.
4. **Channel.** Click **Skip for now**. You can [connect Telegram or another messenger](talk-to-a-bot.md) later.

![The second step of creating Nova: the model it runs on, the folder it works in and who agrees before a message leaves.](../images/bot-create-dark.webp "The second step, Work. Everything here already has a value.")

Nova's conversation opens. You can change all of this later in its **Settings** tab, and you can have up to eight bots.

## Create Nova in the terminal

```sh
octave bot create Nova --folder ~/shop
```

```output
Nova is created and ready. Talk to it with octave bot open Nova.
```

Add `--model provider/model` and `--effort level` to choose the model. Then open the conversation:

```sh
octave bot open Nova
```

It is the same bot in the app and in the terminal. In any Octave terminal session, `/bots` lists your bots: **Enter** opens one, **Tab** manages it.

## Talk to it, then give it something to watch

Start by telling it what it should know:

```prompt
You look after the shop in ~/shop. Login has been failing since 17:00 and the errors are in server.log. Remember where the log is.
```

Then ask for something regular:

```prompt
Every weekday at 9, read server.log. Write to me only if logins failed during the night.
```

Nova writes the Python that creates the wake-up. You find it in the **Automations** tab, where you can change it, switch it off or delete it. See [Schedules and hooks](schedules-and-hooks.md).

## See what waits for you

Nobody watches a bot work at 9 in the morning, so Octave keeps track for you:

- **In the sidebar**, the words next to its name give its state, such as **Working** or the time it wakes next. An amber number counts the decisions that wait for you. A plain number counts unread notifications.
- **In its panel**, the same numbers appear on the tabs **Activity**, **Memory** and **Goals**. A number on **Settings** counts Gmail drafts, which the sidebar leaves out.
- **In the terminal**, `octave bot` lists your bots, their state and what waits for you. It starts nothing.

## Stop, start or delete it

In the app, open **Settings** in the bot's panel and use **Stop** or **Start**. In the terminal:

```sh
octave bot stop Nova
octave bot start Nova
octave bot remove Nova
```

A stopped bot keeps its memory and wakes up for nothing. When you start it again, each automation that missed its dates wakes it once.

Deleting a bot erases its conversation, memory, goals and automations, and its own folder with every file in it. This cannot be undone. Your project stays as it is, and so do the sessions the bot opened there.

## What must stay on

> [!IMPORTANT]
> A bot runs on your computer, in Octave's background service. You can close the window. If the computer sleeps or the service stops, the bot does nothing until they are back.

To start the service on its own, at login on a Mac or Windows and at boot on Linux:

```sh
octave service enable
```

For a bot that must answer day and night, install Octave on a machine that is always on. See [Servers](../configuration/servers.md).

Nova runs with your permissions: it can read and change what you can. [What Octave can access](../start-here/what-octave-can-access.md) explains the limits.

## What it costs

Each time a bot wakes up, it calls a model, and that uses your API credit or your subscription's quota. So do its memory passes and the sessions it opens.

Choose the rhythm with that in mind. An automation every five minutes is 288 wake-ups a day, even when there is nothing to report.
