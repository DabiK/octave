---
title: Memory and goals
description: See what your bot remembers, correct or erase it, undo a memory pass, and give it goals that end with a proof.
---

A bot keeps short facts between conversations, and you can read, correct or erase every one of them. It can also follow a goal for weeks. You decide when that goal starts and when it is done.

## What it remembers

A memory is one fact, with a subject and an origin. For example: "Login errors end up in server.log", about `shop/login`.

Ask for it in plain words:

```prompt
Remember that we deploy the shop on Tuesdays, never on Fridays.
```

The bot writes the Python that keeps it:

```python
await memory.note("The shop is deployed on Tuesdays, never on Fridays.",
                  about="shop/delivery", kind="decision")
```

Before each answer, Octave gives the bot up to five memories close to your message. The search compares words, not meaning, so name things the way you usually do. Name the project too: when no memory is close, Octave may still recall a decision that forbids something there. You can change the number in **Settings → Memories recalled**.

![The bot Nova: its conversation on the left, and on the right its 30 memories drawn as an octopus, one arm per subject, above a goal it proposes.](../images/bot-dark.webp "Each arm is a subject. What waits for your decision comes right below.")

## Where a memory comes from

Octave records the origin itself. The model cannot choose it.

| Origin | What it means |
| --- | --- |
| **From you** | You wrote or corrected it in the **Memory** tab, or chose to keep it always in mind. The bot cannot change it |
| **Noted by Nova** | The bot wrote it, even when you asked for it in the conversation. The bot can change it |
| **From outside** | It comes from a hook, an email or a forwarded message. It cannot change the other memories |

> [!NOTE]
> This has a limit. If the bot reads a web page while it works for you, what it notes is marked **Noted by Nova**. Check the memories that matter to you.

## Correct or erase a memory

In the **Memory** tab, open a memory:

- **Correct** gives it a new value. The old one stays in its history.
- **Forget** removes it from what the bot recalls. You can bring it back.
- **Erase permanently** deletes the memory, the page about its subject and the excerpt of conversation it came from. This cannot be undone. The conversation itself stays, and so do the older values of a memory you corrected: choose **Replaced** in the filters to erase them too.

**Add a memory** writes one yourself. Octave refuses text that looks like a password, a key or a token.

## Keep a few facts always in mind

Some facts should be there before every answer, such as "never restart production". Open the memory and click **Keep always in mind**.

The bot can propose one too. It appears under **To keep always in mind**, and you answer **Keep** or **No**. This list is limited to 2,000 tokens, because the bot rereads it every time.

## Memory passes

At night, the bot tidies what it learned. Open the **Consolidation** tab to see each pass, what it changed and what it cost.

- **Every night**, it rereads the day, adds what is missing and merges duplicates.
- **Every week**, it reviews the facts by subject and rewrites the subject pages.
- **Every month**, it retires the facts and lessons nothing has used for 90 days.

A pass never changes a memory marked **From you**. It calls a model, so it costs money or quota. With nothing new to read, the nightly pass does not call it.

Under **Settings → Consolidation**, you can change the hour, 03:00 by default, choose another model or switch off a pass. In the **Consolidation** tab, **Run a pass now** starts one at once.

If a pass got something wrong, click **Undo this pass**. Only the most recent one can be undone, so look at it before the next night.

## Give it a goal

A goal is for work with an end you can check. In the **Goals** tab, click **New goal** and fill in:

1. **Goal**: "No login fails because the pool is full".
2. **It is done when**: what you will be able to see. "Seven days of server.log without a refused login for lack of a connection".
3. The review: every day, week or month, and how many turns the bot may take between two reviews.
4. **What it must not do**, under **Deadline and limits**: "Do not restart production".

Click **Create goal**. Nova starts at once.

![The Goals tab of the bot Nova: a proposed goal to accept or decline, a goal that waits, and a goal opened on its next step, its turns and its evidence.](../images/bot-goals-dark.webp "A goal shows its criterion, what was obtained and what comes next.")

It wakes up for each step, records what it obtained and where to check it, then plans the next one. Each of these turns is paid.

The bot can also propose a goal during a conversation. Nothing starts until you click **Accept**.

## Accept the result

The bot cannot close a goal. It says the criterion is met and gives its proof. You read the proof, then choose **Confirm it’s done** or **Not yet**.

After three reviews without new evidence, it stops and waits for you. Click **Keep going**, edit the goal, or drop it. You can pause a goal at any time.

From a messenger, `/pending` shows the proposed goals, the finished ones and the facts to keep in mind.
