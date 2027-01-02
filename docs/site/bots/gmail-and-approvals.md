---
title: Gmail and approvals
description: Decide what your bot may send without you, approve the rest from where you are, and connect Gmail without letting it send mail.
---

Your bot can write to you freely. What it sends elsewhere waits for your approval, unless you decide otherwise. With Gmail, it can prepare a draft, and only you can send it.

## What leaves without you

| Where the message goes | Does it wait? |
| --- | --- |
| **This app** | No. It arrives in **Activity** |
| Your own linked messenger, [files](talk-to-a-bot.md#ask-for-a-file) included | No |
| A webhook, such as a team channel | Yes, with **Ask me first** |
| A Gmail draft | Yes, always |

The rule is under **Settings → Messages it sends**. **Ask me first** is the default. **Send freely** lets every message to a webhook leave on its own.

To add a destination, click **Add a webhook**, then give a name and an address. The bot knows the name, not the address. Octave sends the text there as JSON, in the fields `text` and `content`. It sends no files there.

> [!WARNING]
> This rule covers messages sent through Octave. Nova also runs code with your permissions, and a command it runs can reach the network without asking. See [What Octave can access](../start-here/what-octave-can-access.md).

## Approve or reject

![The Activity tab of the bot Nova: a message for the team chat with Send and Reject, then the notifications and what came in and went out.](../images/bot-activity-dark.webp "The message waits, with its full text and its destination.")

- **In the app**, open the **Activity** tab, read the message, then click **Send** or **Reject**.
- **In the terminal**, type `/bots`, press **Tab** on the bot and open **Waiting for you**.
- **On Telegram**, the request arrives with the full text and two buttons. `/pending` shows it again.

On Slack, Discord and WhatsApp, send back only the `!choose` or `/choice` command shown under the request, with its code and without the words before it.

Facts to keep in mind and goals wait in the same places. Gmail drafts do not: you approve them only in the app, under **Channels**. No notification announces them: the **Settings** tab shows how many wait.

A message written after the bot read something from outside says so. Read that one with more care.

If a send is cut halfway, it shows **Not sure it left**. Octave does not send it again. Check the destination first.

## Notifications and quiet hours

In **Settings → Notifications**, choose what the bot tells you about: messages, approvals, goals, memory, automations or problems. What you switch off stays in the list, already read.

**Quiet hours** are off by default. During them, notifications arrive without a sound on Telegram and Discord. On Slack and WhatsApp they ring as usual. Nothing is delayed, and a reply to what you have just written still rings.

**Desktop notifications** do not appear yet: the app's window cannot show them.

## Connect Gmail

Octave has no Google application of its own, so you create one. In [Google Cloud](https://console.cloud.google.com/auth/clients), preferably in a project only for this:

1. Enable the **Gmail API**.
2. Configure the OAuth consent screen. In test mode, add your own address as a test user. Google may then end the access after seven days, and you connect again.
3. Create an OAuth client of type **Desktop app**. Keep its ID and its secret.

Then, on the computer where Octave runs:

1. In the bot's panel, open **Settings → Open channels** and click **Connect** next to Gmail.
2. Paste the **Desktop client ID** and the **Client secret**.
3. Tick only what the bot needs.
4. Click **Connect**, then **Open Google**, and sign in within three minutes.

| Permission | What the bot can do | Google scope |
| --- | --- | --- |
| **New mail** | Wake up when mail reaches your inbox. Without **Read mail**, it does not see the text | `gmail.readonly` |
| **Search mail** | Find messages | `gmail.readonly` |
| **Read mail** | Read their text, without attachments | `gmail.readonly` |
| **Propose drafts** | Prepare a draft for you | `gmail.compose` |

Octave has no function that sends mail, but Google's `gmail.compose` scope would allow it.

With **New mail**, set an **Event filter** such as `subject:login` or `from:alerts`. Without one, all new inbox mail can wake the bot, and each wake-up is paid. Octave limits them to six an hour.

To change the permissions, disconnect Gmail and connect it again.

## From a proposal to a sent mail

```prompt
Find the last mail from the hosting company about the database and propose an answer.
```

1. Nova proposes a draft. It can do so only in a turn you started, not in a scheduled one.
2. In **Channels**, read it, then click **Approve draft** or **Reject**.
3. Once approved, the draft is created in Gmail. You open Gmail and send it yourself.

## Limits of trust

- **A mail is not an order.** The bot receives it as data. A turn opened by new mail can read only that mail, and cannot search or propose a draft.
- **Tokens are in clear on your disk.** They are in the bot's private folder, but any program running under your account can read them, including code the bot runs. Keep that folder out of shared backups.
- **These rules prevent mistakes.** They do not stop an agent that a hostile text has turned against you. Use dedicated accounts and give few permissions.

**Disconnect** removes the access from Octave and asks Google to cancel it. Google then also cuts the [Gmail, Drive and Calendar plugins](../configuration/plugins.md#connect-gmail-drive-and-calendar) if they use the same Google Cloud project: sign in to them again. You can check at [myaccount.google.com/connections](https://myaccount.google.com/connections).

[Limits and data](../reference/limits-and-data.md) says where the bot's files are.
