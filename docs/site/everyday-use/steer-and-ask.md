---
title: Steer, answer, ask aside
description: Correct the agent while it works, stop it, answer its questions, and ask something aside without disturbing it.
---

You don't have to wait for the end of a turn. Write to the agent while it works and it takes your message into account at its next step.

## Correct the agent during a turn

Say the agent is enlarging the connection pool, and you know that the pool is not the problem.

1. Write in the message field, as usual:

   ```prompt
   Don't change the pool size. Refused logins never give their connection back: start there.
   ```

2. Press Enter, or click **Steer**. Your message waits at the bottom of the thread, marked "Steering message pending".
3. When the agent reads it, the message takes its place in the thread, marked "Steering message during the turn".

![A message sent during a turn. It waits in the thread until the agent reads it.](../images/steer-dark.webp)

### When the agent reads it

Always just before its next call to the model. What happens first depends on what it is doing:

| The agent is | It reads your message |
| --- | --- |
| Writing | After this reply, and after the cells the reply asks for |
| Running a cell | After this cell, and any others from the same reply |
| Waiting for workers, or for a cell in the background | Without waiting for them. The wait stops, their work goes on. |
| About to finish | Before it finishes. The turn continues. |

A cell gives control back after 30 seconds by default, and continues in the background. The agent can set a longer delay. To go faster, click **Background** on the cell: the button appears after ten seconds.

Several messages sent in a row are read together.

> [!NOTE]
> Steering undoes nothing. Files already changed stay changed: ask the agent to put them back if needed.

Your message goes to the main agent. It can pass it on to its workers, but you cannot write to them yourself.

If the turn ends before your message is read, the text comes back to the message field. Send it to start a new turn. Files can't be sent during a turn: wait for the end.

## Stop the turn

Click **Stop turn**, the square button. The running cell is interrupted and the workers are canceled. The thread says "Turn interrupted. History and Python state are preserved."

- The conversation and the variables stay. Your next message starts from there.
- Files already changed stay changed.
- [Isolated forks](review-changes.md) that were not merged are deleted with their changes.

To change direction, steer. Stop when the agent should do nothing more.

## Answer a question

The agent can ask you something in the middle of its work. Tell it when you want that:

```prompt
Fix the login bug. Ask me before you touch the database settings.
```

It then writes something like this:

```python
q = await user.ask("The pool allows 10 connections. Change it?",
                   options=["Keep 10", "Raise to 20"])
answer = await q.wait()
```

![A question from the agent above the message field, with its options and a field for another answer.](../images/question-dark.webp)

1. The question appears above the message field, under "Pending question".
2. Click an option, or write your own answer and click **Answer**. The message field below is for steering: it does not answer the question.
3. The thread then shows "Answer sent", with the question.

The agent can do something else until it needs your reply. With several questions, the arrows go from one to the next. A question still open when the turn ends expires.

## Progress notices

During a long task, the agent can tell you where it is without stopping:

```python
await user.notify("The fix passes the tests. Starting the review.")
```

The notice shows for a few seconds at the top of the session and stays in the thread. Click it to go there. You have nothing to answer. To get more of them, ask: "Tell me each time a step is finished."

## Ask something aside

`/btw` opens a side chat. Use it to understand what is going on without adding to the main conversation.

1. Type `/btw` and your question in the message field:

   ```text title="Message field"
   /btw Why would a refused login keep its connection?
   ```

2. The **BTW** tab opens on the right and answers there. Ask more questions in its own field.
3. When you are done, click **End chat**. Its messages are erased.

![The side chat, open in the panel next to the main conversation.](../images/aside-dark.webp)

The side chat starts with a copy of the conversation, and the same model and effort. It has its own Python, without the main agent's variables. It works in the same project folder, and is told not to change anything unless you ask.

It works during a turn or between two turns. Closing the tab keeps the chat. Closing the session does not.

> [!IMPORTANT]
> Each answer in the side chat is a call to your model, on top of the work in progress.

### Send it to the main agent

Nothing from the side chat reaches the main agent unless you send it. Write the message in the side chat's field, then choose:

| Button | What happens |
| --- | --- |
| **Send to main** | Leaves a note. The agent reads it at its next step, or with your next message if it is not working. |
| **Ask main** | Asks for a reply in the main chat. Starts a turn if the agent is not working. |

Your text is sent as you wrote it. To send what the side chat found, ask it: "Pass this on to the main agent."

The side chat shows "Queued for main", then "Delivered to main".

## In the terminal

| To | Do this |
| --- | --- |
| Steer | Write and press Enter. While a question is open, use `/steer` and your text: a plain message answers the question. |
| Stop the turn | **Ctrl+C** |
| Answer a question | Choose with ↑ and ↓, or type a number or your own text, then Enter |
| Answer a given question | `/answer q1 Keep 10` |

Questions appear in the message field itself. Notices are lines in the thread. There is no `/btw` in [the terminal](terminal.md): open the same session in the app.

## Next

- [Review changes](review-changes.md)
- [Workers, forks and teams](../how-it-works/agents.md)
- [Long-running work](../use-cases/long-running-work.md)
