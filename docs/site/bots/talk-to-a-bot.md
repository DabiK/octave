---
title: Talk to your bot
description: Write to your bot from the app, the terminal, Telegram, Slack, Discord or WhatsApp, and know who can reach it.
---

Your bot has one conversation, wherever you write from. What you ask on your phone also shows in the app.

In the app, click the bot in the sidebar. In the terminal, run `octave bot open Nova`. For a messenger, create an account for the bot on that service, then link yours to it.

![The Channels list of the bot Nova, with Telegram linked to its owner and the other services ready to connect.](../images/bot-channels-dark.webp "Each messenger is connected once, then linked to your own account.")

## How linking works

Every messenger follows the same path:

1. In the bot's panel, open **Settings → Open channels**.
2. Next to the service, click **Connect** and give what it asks for.
3. Octave shows a code. Send it to the bot, in a private message, from your own account.

The code works once, for ten minutes. From then on the bot answers that account and no other. Give each bot its own account on the service: two bots cannot share one.

## Telegram

Octave fetches the messages itself, so you have no port to open.

1. In Telegram, open **@BotFather** and send `/newbot`.
2. Choose a name, then a username that ends in `bot`. BotFather answers with a token.
3. In **Channels**, click **Connect** next to Telegram and paste the **Bot token**.
4. Open the link Octave shows and press **Start** in Telegram. Your code is already in the link.

Nova answers "You are connected to Nova." You can do the same from the terminal, which asks for the token without showing it:

```sh
octave bot connect Nova telegram
```

## Slack

At [api.slack.com/apps](https://api.slack.com/apps), create an app that only this bot uses.

1. Turn on **Socket Mode**.
2. In **Basic Information → App-Level Tokens**, generate a token with `connections:write`. It starts with `xapp-`.
3. In **OAuth & Permissions**, add the bot scopes `im:history` and `chat:write`. Add `files:write` too if you want the bot to [send you files](#ask-for-a-file). If you add it later, reinstall the app.
4. In **App Home**, allow people to send messages to the app.
5. In **Event Subscriptions**, subscribe to the bot event `message.im`.
6. Install the app in the workspace. Copy the bot token, which starts with `xoxb-`.
7. In Octave, paste the **Bot token** and the **App-level token**, then send the code to the app in a direct message.

To mention the bot in a channel, also add the scope `app_mentions:read` and the event `app_mention`, reinstall the app and invite it to the channel. Then click **Turn on mentions** in Octave.

## Discord

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application with a bot. Leave the privileged intents off.
2. In **Bot**, click **Reset Token** and copy the token.
3. Install the bot with the `bot` scope and the **View Channels** permission, in a server you share with it.
4. Allow direct messages from members of that server.
5. In Octave, paste the **Bot token**, then send the code to the bot in a direct message.

**Turn on mentions** also works here.

In a Slack or Discord channel, start your message with the bot's mention. The bot reads only yours, as outside text and not as an order, and answers in your private conversation, never in the channel.

From the terminal, use `octave bot connect Nova slack` or `octave bot connect Nova discord`.

## WhatsApp

> [!WARNING]
> This connection is experimental. It uses an unofficial client, and WhatsApp may suspend the account. Use a number dedicated to the bot, never your own.

1. In **Channels**, click **Connect** next to WhatsApp and accept the risk.
2. On the phone with the dedicated number, open **Linked devices → Link a device** and scan the QR code. Never share that code.
3. From your personal account, send the private code to the dedicated number.

WhatsApp connects from the app only.

## Ask for a file

The bot can send files from its project to a messenger linked to you. Ask from wherever you are:

```prompt
Put last night's refused logins in a CSV file and send it to me on Telegram.
```

Once the file is written, the bot sends it with a caption:

```python
await outbox.send("Refused logins, last night", to="Telegram", files=["refused-logins.csv"])
```

It leaves without asking you. Files never go to a webhook, to Gmail or to the app.

- **Size.** Up to 5 files at once, 5 MiB in total, and a caption of 1,024 characters. WhatsApp gets one message for each file.
- **Place.** Only files in the folder the bot works in. Hidden files and links are refused.
- **Secrets.** Octave refuses names such as `credentials.json` or `server.key`, and text that looks like a password, a key or a token. It cannot read inside archives, Office documents, most PDFs or pictures, so check what you ask for.
- **Text from outside.** The bot cannot send a file in a turn opened by a hook, a new mail, a mention or a forwarded message, nor after it has searched or read your mail, or used a plugin, in the same turn. Ask for the file in your next message.

## Commands you can send

Start with `/` on Telegram and WhatsApp, and with `!` on Slack and Discord.

| Command | What it does |
| --- | --- |
| `/help` | Lists the commands |
| `/status` | Says what the bot is doing |
| `/stop` | Stops the answer and drops the messages it has not read |
| `/pending` | Shows what waits for your decision |
| `/model`, `/effort` | Shows or changes the model and its effort |
| `/compact` | Shortens the conversation the model reads, with a paid model call |
| `/new` | Starts a new conversation. Memory, goals and automations stay |
| `/start` | Starts the bot if it is stopped |

Choices appear as buttons on Telegram. Elsewhere, each choice ends with a command and its code, such as `!choose` or `/choice`. Send back only that part, without the words before it.

## What does not work there

- **Groups.** The bot ignores them, apart from your mentions on Slack and Discord.
- **Pictures, voice and files you send.** The bot reads text only. On Telegram it tells you so. On Slack and WhatsApp, a message with a file is ignored, text included. On Discord, the bot reads your text and does not see the file.
- **Forwarded messages.** On Telegram they are read as someone else's text, not as an order from you. Elsewhere they are ignored.

A messenger sees what you write to the bot, what it answers, the files it sends, and its notifications with the full text of messages to approve. Do not send passwords or keys there.

## Cut the access

In **Channels**, **Disable** pauses the link and keeps it. **Disconnect** removes it from Octave. You can also disconnect a messenger by its name in the terminal:

```sh
octave bot disconnect Nova telegram
```

The account still exists on the other side. Cancel its token there too: `/revoke` in BotFather, **Reset Token** on Discord, uninstall the app on Slack. For WhatsApp, check **Linked devices** on the phone.
